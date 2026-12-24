import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'

const contexts: BrowserContext[] = []
test.afterEach(async () => { await Promise.all(contexts.splice(0).map(context => context.close())) })

async function guest(browser: Browser, name: string, url: string, preview = false) {
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] })
  contexts.push(context)
  const page = await context.newPage()
  await page.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 1280
      canvas.height = 720
      const ctx = canvas.getContext('2d')!
      let frame = 0
      const draw = () => {
        ctx.fillStyle = '#203749'
        ctx.fillRect(0, 0, 1280, 720)
        ctx.fillStyle = '#fff'
        ctx.font = '36px monospace'
        ctx.fillText('Shared code sample ' + frame++, 48, 80)
      }
      draw()
      const stream = canvas.captureStream(15)
      const timer = setInterval(() => {
        if (stream.getVideoTracks()[0].readyState === 'ended') clearInterval(timer)
        else draw()
      }, 65)
      Object.assign(window, { testShare: stream.getVideoTracks()[0] })
      return stream
    }
  })
  await page.goto(url)
  await page.getByLabel('Display name').fill(name)
  if (preview) {
    await page.getByRole('button', { name: 'Enable camera and mic' }).click()
    await expect(page.getByText('Camera on', { exact: true })).toBeVisible()
  }
  return page
}

async function connect(page: Page, action = 'Join room') {
  await page.getByRole('button', { name: action }).click()
  await expect(page.getByText('Live room', { exact: true })).toBeVisible()
}

function hasFrames(page: Page, label: string) {
  return expect.poll(() => page.locator(`video[aria-label="${label}"]`).evaluateAll(
    elements => elements.some(element => (element as HTMLVideoElement).videoWidth > 0),
  ), { timeout: 12_000 }).toBe(true)
}

test('device menus support keyboard and pointer selection', async ({ browser, baseURL }) => {
  const page = await guest(browser, 'Alex', baseURL!, true)
  await expect(page.getByRole('button', { name: 'Appearance' })).toHaveCount(0)
  const camera = page.getByRole('combobox', { name: 'Camera' })
  await camera.focus()
  await page.keyboard.press('ArrowDown')
  const cameraOption = page.getByRole('listbox', { name: 'Camera' }).getByRole('option').last()
  const cameraName = await cameraOption.innerText()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(camera).toBeEnabled()
  await expect(camera).toContainText(cameraName)

  const microphone = page.getByRole('combobox', { name: 'Microphone' })
  await microphone.click()
  const micOption = page.getByRole('listbox', { name: 'Microphone' }).getByRole('option').last()
  const micName = await micOption.innerText()
  await micOption.click()
  await expect(microphone).toBeEnabled()
  await expect(microphone).toContainText(micName)
  await microphone.click()
  await expect(page.getByRole('listbox', { name: 'Microphone' }).getByRole('option', { selected: true })).toContainText(micName)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox', { name: 'Microphone' })).toHaveCount(0)
})

test('cameras and screen coexist through a late join, competing shares, and native stop', async ({ browser, baseURL }) => {
  const alex = await guest(browser, 'Alex', baseURL!, true)
  await alex.emulateMedia({ colorScheme: 'dark' })
  expect(await alex.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('light')
  await connect(alex, 'Create room')
  const bryn = await guest(browser, 'Bryn', alex.url(), true)
  await connect(bryn)
  await hasFrames(alex, 'Bryn camera')
  await hasFrames(bryn, 'Alex camera')
  await alex.getByRole('button', { name: 'Mute microphone' }).click()
  await expect(bryn.getByRole('article', { name: 'Alex' }).getByLabel('Microphone muted')).toBeVisible()
  await alex.getByRole('button', { name: 'Unmute microphone' }).click()
  await expect(bryn.getByRole('article', { name: 'Alex' }).getByLabel('Microphone muted')).toHaveCount(0)
  await expect(alex.getByRole('button', { name: 'Stats', exact: true })).toHaveCount(0)
  const shareButtons = [alex, bryn].map(page => page.getByRole('button', { name: 'Share screen', exact: true }))
  const shareAttempts = await Promise.allSettled(shareButtons.map(button => button.click({ timeout: 2000 })))
  expect(shareAttempts.some(attempt => attempt.status === 'fulfilled')).toBe(true)
  await expect(alex.getByRole('region', { name: 'Shared screen' })).toBeVisible()
  await expect(bryn.getByRole('region', { name: 'Shared screen' })).toBeVisible()
  const presenters = await Promise.all([alex, bryn].map(page => page.getByRole('button', { name: 'Stop sharing' }).count()))
  expect(presenters[0] + presenters[1]).toBe(1)
  const presenter = presenters[0] ? alex : bryn
  const viewer = presenters[0] ? bryn : alex
  // The winner may claim the room before the other click is delivered.
  await expect(viewer.getByRole('button', { name: 'Share screen', exact: true })).toBeDisabled()
  const presenterName = presenters[0] ? 'Alex' : 'Bryn'
  await hasFrames(viewer, 'Shared screen video')
  await hasFrames(viewer, `${presenterName} camera`)
  const late = await guest(browser, 'Casey', alex.url())
  await late.setViewportSize({ width: 320, height: 750 })
  expect(await late.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await connect(late)
  await hasFrames(late, 'Shared screen video')
  await hasFrames(late, `${presenterName} camera`)
  expect(await late.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  const sharedScreen = late.getByRole('region', { name: 'Shared screen' })
  const participantGrid = late.getByRole('region', { name: 'Participants' })
  expect((await sharedScreen.boundingBox())!.y).toBeLessThan((await participantGrid.boundingBox())!.y)
  const sharedVideo = sharedScreen.locator('video[aria-label="Shared screen video"]')
  const fullscreenButton = sharedScreen.getByRole('button', { name: 'Fullscreen shared screen' })
  const inlineHeight = (await sharedVideo.boundingBox())!.height
  await fullscreenButton.click()
  await expect.poll(() => sharedVideo.evaluate(video => {
    const { width, height } = video.getBoundingClientRect()
    return {
      fullscreen: document.fullscreenElement === video,
      fillsViewport: width >= innerWidth - 1 && height >= innerHeight - 1,
      fit: getComputedStyle(video).objectFit,
    }
  })).toEqual({ fullscreen: true, fillsViewport: true, fit: 'contain' })
  await expect(sharedVideo).toHaveJSProperty('controls', true)
  await late.evaluate(() => document.exitFullscreen())
  await expect(sharedVideo).toHaveJSProperty('controls', false)
  await expect(fullscreenButton).toBeFocused()
  expect((await sharedVideo.boundingBox())!.height).toBeCloseTo(inlineHeight)
  await presenter.getByRole('button', { name: 'Turn camera off' }).click()
  await expect(viewer.locator(`video[aria-label="${presenterName} camera"]`)).toHaveCount(0)
  await hasFrames(viewer, 'Shared screen video')
  await fullscreenButton.click()
  await expect(late.locator('video:fullscreen')).toHaveCount(1)
  await presenter.evaluate(() => {
    const track = (window as Window & { testShare?: MediaStreamTrack }).testShare!
    track.stop()
    track.dispatchEvent(new Event('ended'))
  })
  await expect(late.getByRole('region', { name: 'Shared screen' })).toHaveCount(0)
  await expect.poll(() => late.evaluate(() => document.fullscreenElement === null)).toBe(true)
  await expect(viewer.getByRole('button', { name: 'Share screen' })).toBeEnabled()
  await viewer.getByRole('button', { name: 'Share screen' }).click()
  await hasFrames(late, 'Shared screen video')
  await viewer.getByRole('button', { name: 'Stop sharing' }).click()
  await expect(late.getByRole('region', { name: 'Shared screen' })).toHaveCount(0)
})

test('the opt-in overlay updates with live camera and screen stats', async ({ browser, baseURL }) => {
  const statsUrl = new URL(baseURL!)
  statsUrl.searchParams.set('stats', '1')
  const alex = await guest(browser, 'Alex', statsUrl.href, true)
  await connect(alex, 'Create room')
  await expect(alex).toHaveURL(/stats=1/)
  await expect(alex.getByText('Waiting for a peer.')).toBeVisible()

  await alex.context().grantPermissions(['camera', 'microphone', 'clipboard-read', 'clipboard-write'])
  await alex.getByRole('button', { name: 'Copy invite' }).click()
  await expect(alex.getByRole('button', { name: 'Link copied' })).toBeVisible()
  const invite = new URL(await alex.evaluate(() => navigator.clipboard.readText()))
  expect(invite.searchParams.has('stats')).toBe(false)
  const bryn = await guest(browser, 'Bryn', invite.href, true)
  await connect(bryn)
  await expect(bryn.getByText('Connection stats', { exact: true })).toHaveCount(0)
  const peer = alex.getByRole('region', { name: 'Connection to Bryn' })
  await expect(peer.getByText('Direct', { exact: true })).toBeVisible()
  await expect(peer.getByText(/^\d+ ms$/)).toBeVisible()
  await expect(peer.getByRole('heading', { name: 'Received camera' })).toBeVisible()
  await expect(peer.getByRole('heading', { name: 'Sent camera' })).toBeVisible()
  await expect(peer.getByText(/^\d+ × \d+$/).first()).toBeVisible()
  await expect(peer.getByText(/^\d+\.\d+ Mbps$/).first()).toBeVisible()
  await expect(peer.getByText('Encoder', { exact: true })).toBeVisible()
  await expect(peer.getByText(/^(VP8|VP9|H264|AV1)$/i).first()).toBeVisible()

  await bryn.getByRole('button', { name: 'Share screen', exact: true }).click()
  await expect(peer.getByRole('heading', { name: 'Received screen' })).toBeVisible()
  await alex.getByText('Connection stats', { exact: true }).click()
  await expect(peer).toBeHidden()
})

type VideoPressure = { peer?: RTCPeerConnection; samples: number }

test('sustained bandwidth pressure leaves the presenting camera and screen settings in place', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!, true)
  await presenter.evaluate(() => {
    const pressure: VideoPressure = { samples: 0 }
    Object.assign(window, { videoPressure: pressure })
    const getStats = RTCPeerConnection.prototype.getStats
    RTCPeerConnection.prototype.getStats = async function (selector) {
      const report = await getStats.call(this, selector)
      const sendingVideo = [...report.values()].filter(stat =>
        stat.type === 'outbound-rtp' && stat.kind === 'video' && stat.framesEncoded > 0)
      if (sendingVideo.length < 2) return report
      const constrained = new Map(report)
      for (const stat of sendingVideo) constrained.set(stat.id, { ...stat, qualityLimitationReason: 'bandwidth' })
      pressure.peer = this
      pressure.samples += 1
      return constrained as RTCStatsReport
    }
  })
  await connect(presenter, 'Create room')
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await connect(viewer)
  await hasFrames(viewer, 'Alex camera')
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(viewer, 'Shared screen video')

  await expect.poll(() => presenter.evaluate(() => {
    const { videoPressure } = window as Window & { videoPressure?: VideoPressure }
    return videoPressure?.samples ?? 0
  }), { timeout: 15_000 }).toBeGreaterThanOrEqual(4)
  const configurations = await presenter.evaluate(() => {
    const { videoPressure } = window as Window & { videoPressure?: VideoPressure }
    const senders = videoPressure?.peer?.getSenders() ?? []
    return Object.fromEntries(senders.filter(sender => sender.track?.kind === 'video').map(sender => {
      const { degradationPreference, encodings } = sender.getParameters()
      const { width, height } = sender.track!.getSettings()
      return [sender.track!.contentHint, {
        degradationPreference,
        maxFramerate: encodings[0].maxFramerate ?? null,
        scale: encodings[0].scaleResolutionDownBy ?? 1,
        ...(width && height ? { shortSide: Math.min(width, height) } : {}),
      }]
    }))
  })
  expect(configurations).toMatchObject({
    motion: { degradationPreference: 'maintain-resolution', maxFramerate: 30 },
    detail: { degradationPreference: 'maintain-resolution', maxFramerate: null, scale: 1 },
  })
  expect(configurations.motion.scale).toBeCloseTo(Math.max(1, (configurations.motion.shortSide ?? 0) / 480))
})

test('screen audio requests unprocessed stereo and negotiates 128 kbps Opus', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!, true)
  await presenter.evaluate(() => {
    const capture = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getDisplayMedia = async options => {
      const stream = await capture(options)
      const audio = new AudioContext()
      const stereo = audio.createMediaStreamDestination()
      stream.addTrack(stereo.stream.getAudioTracks()[0])
      Object.assign(window, { screenAudioOptions: options?.audio })
      return stream
    }
    const setParameters = RTCRtpSender.prototype.setParameters
    RTCRtpSender.prototype.setParameters = async function (...args) {
      await setParameters.apply(this, args)
      if (this.track?.contentHint === 'music') Object.assign(window, { screenAudioSender: this })
    }
  })
  await connect(presenter, 'Create room')
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await connect(viewer)
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(viewer, 'Shared screen video')
  await expect.poll(() => presenter.evaluate(() => {
    const { screenAudioOptions, screenAudioSender } = window as Window & {
      screenAudioOptions?: MediaTrackConstraints; screenAudioSender?: RTCRtpSender
    }
    const parameters = screenAudioSender?.getParameters()
    return {
      options: screenAudioOptions,
      bitrate: parameters?.encodings[0]?.maxBitrate,
      opus: parameters?.codecs.find(codec => codec.mimeType === 'audio/opus')?.sdpFmtpLine?.split(';'),
    }
  })).toMatchObject({
    options: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } },
    bitrate: 128_000,
    opus: expect.arrayContaining(['stereo=1', 'maxaveragebitrate=128000']),
  })
})

test('four seats survive concurrent joins and a tab closure opens a seat', async ({ browser, baseURL }) => {
  const alex = await guest(browser, 'Alex', baseURL!)
  await connect(alex, 'Create room')
  const ownTile = alex.getByRole('article', { name: 'Alex' })
  const frame = await ownTile.locator('.tile-frame').boundingBox()
  const tile = await ownTile.boundingBox()
  expect(frame!.width).toBeGreaterThanOrEqual(tile!.width - 2)
  const bryn = await guest(browser, 'Bryn', alex.url())
  await connect(bryn)
  const casey = await guest(browser, 'Casey', alex.url())
  await connect(casey)
  const dev = await guest(browser, 'Dev', alex.url())
  const em = await guest(browser, 'Em', alex.url())
  await Promise.all([dev, em].map(page => page.getByRole('button', { name: 'Join room' }).click()))
  await expect(alex.getByText('4 / 4 participants')).toBeVisible()
  await expect.poll(async () => {
    const full = await Promise.all([dev, em].map(page => page.getByText('This room has four participants.', { exact: false }).count()))
    return full[0] + full[1]
  }).toBe(1)
  const rejected = await dev.getByRole('button', { name: 'Retry join' }).count() ? dev : em
  const joined = rejected === dev ? em : dev
  await expect(joined.getByText('Live room', { exact: true })).toBeVisible()
  for (const page of [alex, bryn, casey, joined]) {
    await expect(page.getByText('4 / 4 participants')).toBeVisible()
    await expect(page.getByText('Connecting', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Retry connection' })).toHaveCount(0)
  }
  await bryn.close()
  await expect(alex.getByText('3 / 4 participants')).toBeVisible({ timeout: 15_000 })
  await rejected.getByRole('button', { name: 'Retry join' }).click()
  await expect(alex.getByText('4 / 4 participants')).toBeVisible()
})
