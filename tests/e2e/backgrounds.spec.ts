import { expect, test } from '@playwright/test'

test('settings camera background switches live and composites upright', async ({ page }) => {
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', err => pageErrors.push(err.message))

  // Provide a deterministic synthetic portrait camera stream (person upper-body silhouette on bright magenta).
  await page.addInitScript(() => {
    let stream: MediaStream | undefined
    const getSyntheticStream = () => {
      if (stream) return stream
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 360
      const ctx = canvas.getContext('2d')!
      const drawFrame = () => {
        // Bright magenta studio wall background (should be replaced by virtual background)
        ctx.fillStyle = '#ff00ff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        // Person torso & head in lower-center (head at y=80..180, shoulders at y=185..360)
        ctx.fillStyle = '#d9a484'
        ctx.beginPath()
        ctx.ellipse(320, 125, 42, 52, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = '#1f2937'
        ctx.beginPath()
        ctx.ellipse(320, 310, 130, 130, 0, Math.PI, Math.PI * 2)
        ctx.fillRect(190, 300, 260, 60)
        ctx.fill()
        ctx.fillStyle = '#1b1b1b'
        ctx.beginPath()
        ctx.arc(305, 118, 4, 0, Math.PI * 2)
        ctx.arc(335, 118, 4, 0, Math.PI * 2)
        ctx.fill()
        ctx.beginPath()
        ctx.arc(320, 140, 10, 0, Math.PI)
        ctx.strokeStyle = '#6b2c2c'
        ctx.lineWidth = 3
        ctx.stroke()
      }
      drawFrame()
      setInterval(drawFrame, 33)
      stream = canvas.captureStream(30)
      return stream
    }
    const origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (constraints?.video) {
        return new MediaStream([getSyntheticStream().getVideoTracks()[0].clone()])
      }
      return origGetUserMedia(constraints)
    }
  })

  await page.goto('/')
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Call & media settings' })
  await expect(dialog).toBeVisible()

  const bgGroup = dialog.getByRole('radiogroup', { name: 'Background' })
  await expect(bgGroup.getByRole('radio')).toHaveCount(18)
  await expect(bgGroup.getByRole('radio', { name: 'None' })).toBeChecked()

  // Select Emerald Desk
  await bgGroup.getByRole('radio', { name: 'Emerald Desk' }).click()
  await expect(bgGroup.getByRole('radio', { name: 'Emerald Desk' })).toBeChecked()
  await page.getByRole('button', { name: 'Close settings' }).click()

  // Turn camera preview on in Lobby
  await page.getByRole('switch', { name: 'Camera' }).click()
  const previewVideo = page.getByLabel('Your camera preview')
  await expect(previewVideo).toHaveAttribute('data-playing', 'true', { timeout: 15_000 })

  // Sample pixels from the live preview video element to verify virtual background compositing & upright orientation
  const pixels = await page.evaluate(async () => {
    const video = document.querySelector('video[aria-label="Your camera preview"]') as HTMLVideoElement
    await new Promise(r => setTimeout(r, 400))
    const c = document.createElement('canvas')
    c.width = video.videoWidth
    c.height = video.videoHeight
    const ctx = c.getContext('2d')!
    ctx.drawImage(video, 0, 0)
    const sample = (nx: number, ny: number) => {
      const [r, g, b] = ctx.getImageData(Math.floor(c.width * nx), Math.floor(c.height * ny), 1, 1).data
      return { r, g, b }
    }
    return {
      width: c.width,
      height: c.height,
      topLeft: sample(0.08, 0.08),
      topRight: sample(0.92, 0.08),
      centerTorso: sample(0.5, 0.85),
    }
  })

  expect(pixels.width).toBeGreaterThan(0)
  // Top corners must NOT be raw magenta (#ff00ff); they should show Emerald Desk's dark green wall
  expect(pixels.topLeft.r).toBeLessThan(80)
  expect(pixels.topRight.r).toBeLessThan(80)
  expect(pixels.topLeft.b).toBeLessThan(80)
  // Center torso should preserve the dark foreground shirt (#1f2937), proving mask is upright and not inverted
  expect(pixels.centerTorso.r).toBeLessThan(70)
  expect(pixels.centerTorso.g).toBeLessThan(80)

  // Switch live to Bright Minimalist while camera is on and verify the bright wall appears
  await page.getByRole('button', { name: 'Settings' }).click()
  await bgGroup.getByRole('radio', { name: 'Bright Minimalist' }).click()
  await expect(bgGroup.getByRole('radio', { name: 'Bright Minimalist' })).toBeChecked()
  await page.getByRole('button', { name: 'Close settings' }).click()

  const brightPixels = await page.evaluate(async () => {
    const video = document.querySelector('video[aria-label="Your camera preview"]') as HTMLVideoElement
    await new Promise(r => setTimeout(r, 350))
    const c = document.createElement('canvas')
    c.width = video.videoWidth
    c.height = video.videoHeight
    const ctx = c.getContext('2d')!
    ctx.drawImage(video, 0, 0)
    const sample = (nx: number, ny: number) => {
      const [r, g, b] = ctx.getImageData(Math.floor(c.width * nx), Math.floor(c.height * ny), 1, 1).data
      return { r, g, b }
    }
    return {
      topCenter: sample(0.5, 0.08),
      centerTorso: sample(0.5, 0.85),
    }
  })
  // Top-center should now be Bright Minimalist's bright wall (> 180) while torso remains dark (< 80)
  expect(brightPixels.topCenter.r).toBeGreaterThan(180)
  expect(brightPixels.topCenter.g).toBeGreaterThan(180)
  expect(brightPixels.topCenter.b).toBeGreaterThan(180)
  expect(brightPixels.centerTorso.r).toBeLessThan(80)

  // Reset to defaults in settings and confirm raw camera returns
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Reset to defaults' }).click()
  await expect(bgGroup.getByRole('radio', { name: 'None' })).toBeChecked()
  await page.getByRole('button', { name: 'Close settings' }).click()

  const rawPixels = await page.evaluate(async () => {
    const video = document.querySelector('video[aria-label="Your camera preview"]') as HTMLVideoElement
    await new Promise(r => setTimeout(r, 200))
    const c = document.createElement('canvas')
    c.width = video.videoWidth
    c.height = video.videoHeight
    const ctx = c.getContext('2d')!
    ctx.drawImage(video, 0, 0)
    const [r, g, b] = ctx.getImageData(Math.floor(c.width * 0.08), Math.floor(c.height * 0.08), 1, 1).data
    return { r, g, b }
  })
  // Raw camera top-left should be magenta (high R and B, low G)
  expect(rawPixels.r).toBeGreaterThan(180)
  expect(rawPixels.b).toBeGreaterThan(180)
  expect(rawPixels.g).toBeLessThan(60)

  expect(pageErrors).toEqual([])
  expect(consoleErrors.filter(e => e.toLowerCase().includes('content security policy'))).toEqual([])
})
