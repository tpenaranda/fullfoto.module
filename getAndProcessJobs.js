const os = require('os');
const ms = require('ms');
const { createReadStream, statSync, readdirSync } = require('fs');
const { notify: bugsnagNotify } = require('./utils/bugsnag');
const { baseHeaders, sleep, storeData, localApiUrl, moduleData, getConnectedPrinters } = require('./utils/generic');
const crypto = require('crypto');
const sharp = require('sharp');
const { execSync } = require('child_process');

const getAndProcessJobs = async () => {
  const response = await fetch(`${localApiUrl}/jobs`, { signal: AbortSignal.timeout(ms('10s')), method: 'GET', headers: baseHeaders })
  const jsonData = await response.json()

  if (!jsonData || !jsonData.data || !jsonData.data.length) {
    return false
  }

  const connectedPrinters = await getConnectedPrinters()

  for (const { id, data, type, status } of jsonData.data) {
    if (status !== 'created') {
      continue
    }

    if (type === 'print') {
      const { method, size, items, output, position } = data

      if (!['10x15', '15x20'].includes(size) || !items || !items.length || !connectedPrinters.map(i => i.name).includes(output)) {
        bugsnagNotify(new Error('Data issue at getAndProcessJobs()'), event => { event.addMetadata('metadata', { size, method, items, connectedPrinters }) })
        continue
      }

      execSync(`cupsaccept ${output}`)
      execSync(`cupsenable ${output}`)

      const patchResponse = await fetch(`${localApiUrl}/jobs/${id}`, { signal: AbortSignal.timeout(ms('15s')), body: JSON.stringify({ status: 'in_progress' }), method: 'PATCH', headers: baseHeaders })

      if (patchResponse.status !== 200) {
        continue
      }

      if (method === 'polaroid_x6') {
        const composite = []
        const baseImage = await sharp({
          create: {
            width: 2032,
            height: 1524,
            channels: 3,
            background: { r: 255, g: 255, b: 255 }
          }
        }).png()

        for (const i of items.slice(0, 6).entries()) {
          const [index, { url }] = i

          if (!url) {
            continue
          }

          try {
            const urlResponse = await fetch(url, { signal: AbortSignal.timeout(ms('12s')), method: 'GET', headers: baseHeaders })

            const sharpImage = await sharp(await urlResponse.arrayBuffer())
            const { width, height, orientation } = await sharpImage.metadata()

            const isVertical = height > width ? true : [5, 6, 7, 8].includes(orientation)

            image.autoOrient()

            if (!isVertical) {
              image.rotate(-90)
            }

            const imageBuffer = await image.resize({
              width: 677 - 40,
              height: 762 - 120,
              fit: sharp.fit.cover,
              position: sharp.strategy.entropy,
            }).extend({ top: 20, bottom: 100, left: 20, right: 20, background: { r: 255, g: 255, b: 255 } }).toBuffer()

            const itemImage = await sharp(imageBuffer).extend({ top: 1, bottom: 1, left: 1, right: 1, background: { r: 0, g: 0, b: 0 } })

            composite.push({ input: await itemImage.toBuffer(), top: Math.floor(index / 3) * 762, left: (index % 3) * 677 })
          } catch (e) {
            bugsnagNotify(e)
          }
        }

        const fullFileName = `/tmp/${crypto.randomUUID()}.png`
        await baseImage.composite(composite).toFile(fullFileName)

        execSync(`lp -d ${output} -o print-quality=5 -o media=w288h432 ${fullFileName}`)
      }

      if (method === 'frame_x4') {
        const composite = []
        const baseImage = await sharp({ create: {
          width: 1016,
          height: 1524,
          channels: 4,
          background: { r: 255, g: 255, b: 255, alpha: 1 }
        }}).png()

        for (const i of items.slice(0, 4).entries()) {
          const [index, { url }] = i

          if (!url) {
            continue
          }

          try {
            const urlResponse = await fetch(url, { signal: AbortSignal.timeout(ms('12s')), method: 'GET', headers: baseHeaders })

            const sharpImage = await sharp(await urlResponse.arrayBuffer())
            const { width, height, orientation } = await sharpImage.metadata()

            const isVertical = height > width ? true : [5, 6, 7, 8].includes(orientation)

            image.autoOrient()

            if (!isVertical) {
              image.rotate(-90)
            }

            const imageBuffer = await image.resize({
              width: 506,
              height: 700,
              fit: sharp.fit.cover,
              position: sharp.strategy.entropy
            }).extend({ bottom: 60, background: { r: 255, g: 255, b: 255 } }).toBuffer()

            const textImage = await sharp({
              text: {
                text: format(new Date(), 'yyyy-MM-dd'),
                font: 'Arial',
                width: 200,
                height: 100,
                align: 'center',
                rgba: true
              }
            }).png().toBuffer()

            const itemImage = await sharp(imageBuffer).extend({ top: 2, bottom: 2, left: 2, right: 2, background: { r: 0, g: 0, b: 0 } })

            composite.push({ input: await itemImage.toBuffer(), top: Math.floor(index / 2) * 760, left: (index % 2) * 506 })
            composite.push({ input: textImage, top: index > 1 ? 1485 : 722, left: (index % 2) * 506 + 152 })
          } catch (e) {
            bugsnagNotify(e)
          }
        }

        const fullFileName = `/tmp/${crypto.randomUUID()}.png`
        await baseImage.composite(composite).toFile(fullFileName)

        execSync(`lp -d ${output} -o print-quality=5 -o media=w288h432 ${fullFileName}`)
      }

      if (method === 'single') {
        for (const { url } of items) {
          if (!url) {
            continue
          }

          try {
            const urlResponse = await fetch(url, { signal: AbortSignal.timeout(ms('12s')), method: 'GET', headers: baseHeaders })

            const sharpImage = await sharp(await urlResponse.arrayBuffer())
            const { width, height, orientation } = await sharpImage.metadata()

            const isVertical = height > width || [5, 6, 7, 8].includes(orientation)

            const sizeParts = size.split('x').map(Number)

            if (isVertical) {
              sizeParts.reverse()
            }

            const aspectRatio = sizeParts.reduce((acc, i) => i / acc, 1)

            const outputImage = sharpImage.rotate().resize({
              width: Math.round(height * aspectRatio),
              height: Math.round(height),
              fit: sharp.fit.cover,
              position: position || sharp.strategy.entropy,
            }).png({ compressionLevel: 3 })

            const fullFileName = `/tmp/${crypto.randomUUID()}.png`
            await outputImage.toFile(fullFileName)

            if (size === '10x15') {
              execSync(`lp -d ${output} -o print-quality=5 -o media=w288h432 ${fullFileName}`)
            }

            if (size === '15x20') {
              execSync(`lp -d ${output} -o print-quality=5 -o media=w432h576 ${fullFileName}`)
            }
          } catch (e) {
            bugsnagNotify(e)
          }
        }
      }

      await fetch(`${localApiUrl}/jobs/${id}`, { signal: AbortSignal.timeout(ms('15s')), body: JSON.stringify({ status: 'completed' }), method: 'PATCH', headers: baseHeaders })
    }
  }

  return true
}

const run = async () => {
  try {
    await getAndProcessJobs()
  } catch (e) {
    bugsnagNotify(e)
    await sleep('30s')
  } finally {
    const now = new Date()
    console.info(`${now.toGMTString()} | getAndProcessJobs() Done.`)
    await sleep('10s')
  }
}

run()
