import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'

const contexts: BrowserContext[] = []
test.afterEach(async () => { await Promise.all(contexts.splice(0).map(context => context.close())) })

async function guest(browser: Browser, name: string, url: string, preview = false, screenSize = { width: 1280, height: 720 }) {
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] })
  contexts.push(context)
  const page = await context.newPage()
  await page.addInitScript(({ width, height }) => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')!
      let frame = 0
      const draw = () => {
        ctx.fillStyle = '#203749'
        ctx.fillRect(0, 0, width, height)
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
  }, screenSize)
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

test('in-call settings keep focus while connection stats update', async ({ browser, baseURL }) => {
  const first = await guest(browser, 'Alex', baseURL!, true)
  await connect(first, 'Create room')
  const second = await guest(browser, 'Bryn', first.url(), true)
  await connect(second)
  await hasFrames(first, 'Bryn camera')

  await first.getByRole('button', { name: 'Settings' }).click()
  const dialog = first.getByRole('dialog', { name: 'Call & media settings' })
  await expect(dialog.getByLabel('Content priority')).toHaveCount(0)
  const fps = dialog.getByRole('group', { name: 'Screen sharing' }).getByLabel('Frame rate')
  await fps.focus()
  // Peer stats refresh every two seconds while the call is active.
  await first.waitForTimeout(3200)
  await expect(fps).toBeFocused()
  await fps.selectOption('60')
  await expect(dialog).toBeVisible()
  await expect(fps).toHaveValue('60')
  await dialog.getByRole('button', { name: 'Done' }).click()
  await first.getByRole('button', { name: 'Settings' }).click()
  await expect(fps).toHaveValue('60')
})

test('fixed screen size scales a larger source without switching to motion mode', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!, false, { width: 2560, height: 1440 })
  await presenter.evaluate(() => {
    const peers = new Set<RTCPeerConnection>()
    Object.assign(window, { screenSizePeers: peers })
    const getStats = RTCPeerConnection.prototype.getStats
    RTCPeerConnection.prototype.getStats = function (selector) {
      peers.add(this)
      return getStats.call(this, selector)
    }
  })
  await connect(presenter, 'Create room')
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await connect(viewer)
  await presenter.getByRole('button', { name: 'Settings' }).click()
  const dialog = presenter.getByRole('dialog', { name: 'Call & media settings' })
  const screen = dialog.getByRole('group', { name: 'Screen sharing' })
  await screen.getByLabel('Resolution').selectOption('1080p')
  await dialog.getByRole('button', { name: 'Done' }).click()
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(viewer, 'Shared screen video')
  await expect.poll(() => presenter.evaluate(() => {
    const peers = (window as Window & { screenSizePeers?: Set<RTCPeerConnection> }).screenSizePeers
    const sender = [...peers ?? []].filter(peer => peer.connectionState !== 'closed')
      .flatMap(peer => peer.getSenders()).find(item => item.track?.contentHint === 'text')
    const params = sender?.getParameters()
    return { scale: params?.encodings[0]?.scaleResolutionDownBy, preference: params?.degradationPreference }
  }), { timeout: 15_000 }).toEqual({ scale: expect.closeTo(4 / 3, 2), preference: 'maintain-resolution' })
})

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
  await expect(late.getByRole('navigation', { name: 'Call controls' })).toBeInViewport({ ratio: 1 })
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

test('a 1440p share uses the desktop viewport while leaving the controls fully visible', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!, false, { width: 2560, height: 1440 })
  await connect(presenter, 'Create room')
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await viewer.setViewportSize({ width: 1440, height: 800 })
  await connect(viewer)
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  const video = viewer.locator('video[aria-label="Shared screen video"]')
  await expect(video).toHaveJSProperty('videoWidth', 2560, { timeout: 12_000 })
  await expect(video).toHaveJSProperty('videoHeight', 1440)
  const displayed = await video.evaluate(element => {
    const { width, height } = element.getBoundingClientRect()
    const video = element as HTMLVideoElement
    const scale = Math.min(width / video.videoWidth, height / video.videoHeight)
    return { width: video.videoWidth * scale, height: video.videoHeight * scale, fit: getComputedStyle(video).objectFit }
  })
  expect(displayed.fit).toBe('contain')
  expect(displayed.width).toBeGreaterThanOrEqual(1000)
  expect(displayed.height).toBeGreaterThanOrEqual(562.5)
  await viewer.getByRole('button', { name: 'Change shared screen zoom (currently 1×)' }).click()
  await expect(viewer.getByRole('button', { name: 'Change shared screen zoom (currently 2×)' })).toBeVisible()
  expect(await viewer.locator('.screen-frame').evaluate(frame => frame.scrollWidth > frame.clientWidth)).toBe(true)
  await viewer.getByRole('button', { name: 'Change shared screen zoom (currently 2×)' }).click()
  await viewer.getByRole('button', { name: 'Change shared screen zoom (currently 3×)' }).click()
  await expect(viewer.getByRole('navigation', { name: 'Call controls' })).toBeInViewport({ ratio: 1 })
  expect(await viewer.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(800)

  await viewer.setViewportSize({ width: 700, height: 360 })
  await expect(viewer.getByRole('navigation', { name: 'Call controls' })).toBeInViewport({ ratio: 1 })
  await expect(video).toBeInViewport({ ratio: 1 })
  expect((await video.boundingBox())!.height).toBeGreaterThan(100)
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

type VideoPressure = { peers: Set<RTCPeerConnection>; samples: number }

test('changing the codec during screen sharing changes the negotiated video codec', async ({ browser, baseURL }) => {
  test.setTimeout(75_000)
  const presenter = await guest(browser, 'Alex', baseURL!)
  const supported = await presenter.evaluate(() =>
    RTCRtpSender.getCapabilities('video')?.codecs.map(codec => codec.mimeType.toLowerCase()) ?? [])
  const codecs = (['H264', 'VP9', 'AV1'] as const).filter(codec => supported.includes(`video/${codec.toLowerCase()}`))
  test.skip(codecs.length < 2, 'At least two screen codecs must be available in this browser.')
  await presenter.evaluate(() => {
    const peers = new Set<RTCPeerConnection>()
    Object.assign(window, { codecTestPeers: peers })
    const getStats = RTCPeerConnection.prototype.getStats
    RTCPeerConnection.prototype.getStats = function (selector) {
      peers.add(this)
      return getStats.call(this, selector)
    }
  })
  await connect(presenter, 'Create room')
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await connect(viewer)
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(viewer, 'Shared screen video')
  for (const codec of codecs) {
    await presenter.getByRole('button', { name: 'Settings' }).click()
    await presenter.getByLabel('Video codec').selectOption(codec)
    await presenter.getByRole('button', { name: 'Done' }).click()
    await expect.poll(() => presenter.evaluate(async () => {
      const peers = (window as Window & { codecTestPeers?: Set<RTCPeerConnection> }).codecTestPeers
      for (const peer of peers ?? []) {
        if (peer.connectionState === 'closed') continue
        const stats = await peer.getStats()
        for (const stat of stats.values()) {
          if (stat.type === 'outbound-rtp' && stat.kind === 'video' && stat.framesEncoded > 0) {
            return stats.get(stat.codecId)?.mimeType?.toLowerCase()
          }
        }
      }
      return undefined
    }), { timeout: 15_000 }).toBe(`video/${codec.toLowerCase()}`)
  }
})

test('text sharing adapts under bandwidth pressure and recovers when bandwidth returns', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!)
  await presenter.evaluate(() => {
    const pressure = { bandwidth: 100_000, samples: 0, peers: new Set<RTCPeerConnection>() }
    Object.assign(window, { screenPressure: pressure })
    const getStats = RTCPeerConnection.prototype.getStats
    RTCPeerConnection.prototype.getStats = async function (selector) {
      const report = await getStats.call(this, selector)
      const constrained = new Map(report)
      for (const stat of report.values()) {
        if (stat.type === 'candidate-pair') {
          constrained.set(stat.id, { ...stat, availableOutgoingBitrate: pressure.bandwidth })
        }
        if (stat.type === 'outbound-rtp' && stat.kind === 'video') {
          constrained.set(stat.id, { ...stat, qualityLimitationReason: 'bandwidth' })
        }
      }
      pressure.peers.add(this)
      pressure.samples += 1
      return constrained as RTCStatsReport
    }
  })
  await connect(presenter, 'Create room')
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await connect(viewer)
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(viewer, 'Shared screen video')
  const screenParameters = () => presenter.evaluate(() => {
    const { screenPressure } = window as Window & {
      screenPressure?: { bandwidth: number; peers: Set<RTCPeerConnection> }
    }
    const sender = [...screenPressure?.peers ?? []].filter(peer => peer.connectionState !== 'closed')
      .flatMap(peer => peer.getSenders()).find(item => item.track?.kind === 'video')
    const params = sender?.getParameters()
    return { fps: params?.encodings[0]?.maxFramerate, preference: params?.degradationPreference }
  })
  await expect.poll(() => presenter.evaluate(() => (window as Window & {
    screenPressure?: { samples: number }
  }).screenPressure?.samples ?? 0), { timeout: 15_000 }).toBeGreaterThanOrEqual(4)
  await expect.poll(screenParameters).toEqual({ fps: 15, preference: 'maintain-resolution' })
  await presenter.evaluate(() => {
    const { screenPressure } = window as Window & { screenPressure?: { bandwidth: number } }
    screenPressure!.bandwidth = 8_000_000
  })
  await expect.poll(screenParameters, { timeout: 20_000 }).toEqual({ fps: 30, preference: 'maintain-resolution' })
})

test('in-call stats can be opened and copied during screen sharing', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!)
  await presenter.context().grantPermissions(['camera', 'microphone', 'clipboard-read', 'clipboard-write'])
  await connect(presenter, 'Create room')
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await connect(viewer)
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(viewer, 'Shared screen video')
  await presenter.getByRole('button', { name: 'Show stats' }).click()
  await expect(presenter.getByRole('heading', { name: 'Sent screen' })).toBeVisible()
  await expect(presenter.getByText('ICE connection details', { exact: true })).toBeVisible()
  await presenter.getByRole('button', { name: 'Copy diagnostics' }).click()
  await expect(presenter.getByText('Copied. Paste it into chat.')).toBeVisible()
  const report = await presenter.evaluate(() => navigator.clipboard.readText())
  expect(report).toContain('WebRTC path estimate:')
  expect(report).toContain('ICE states:')
  expect(report).toContain('ICE candidates gathered:')
  expect(report).toContain('ICE failed direct types')
  expect(report).toContain('Sent screen')
  expect(report).not.toContain('Bryn')
  expect(report).not.toContain(new URL(presenter.url()).searchParams.get('room'))
  await presenter.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error('Clipboard denied') }
  })
  await presenter.getByRole('button', { name: 'Copy diagnostics' }).click()
  await expect(presenter.getByRole('textbox', { name: 'Diagnostics report' })).toHaveValue(/Sent screen/)
  await presenter.getByRole('button', { name: 'Hide stats' }).click()
  await expect(presenter.getByText('Connection stats', { exact: true })).toHaveCount(0)
})

test('sustained bandwidth pressure leaves the presenting camera and screen settings in place', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!, true)
  await presenter.evaluate(() => {
    const pressure: VideoPressure = { samples: 0, peers: new Set() }
    Object.assign(window, { videoPressure: pressure })
    const getStats = RTCPeerConnection.prototype.getStats
    RTCPeerConnection.prototype.getStats = async function (selector) {
      const report = await getStats.call(this, selector)
      const senders = this.getSenders().filter(sender => sender.track?.kind === 'video')
      if (senders.length < 2) return report
      const sendingVideo = [...report.values()].filter(stat => stat.type === 'outbound-rtp' && stat.kind === 'video')
      const constrained = new Map(report)
      for (const stat of sendingVideo) constrained.set(stat.id, { ...stat, qualityLimitationReason: 'bandwidth' })
      pressure.peers.add(this)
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
    const senders = [...videoPressure?.peers ?? []].filter(peer => peer.connectionState !== 'closed')
      .flatMap(peer => peer.getSenders())
    return Object.fromEntries(senders.filter(sender => sender.track?.kind === 'video').map(sender => {
      const { degradationPreference, encodings } = sender.getParameters()
      const { width, height } = sender.track!.getSettings()
      const key = sender.track!.contentHint === 'motion' ? 'camera' : 'screen'
      return [key, {
        degradationPreference,
        maxFramerate: encodings[0].maxFramerate ?? null,
        scale: encodings[0].scaleResolutionDownBy ?? 1,
        ...(width && height ? { shortSide: Math.min(width, height) } : {}),
      }]
    }))
  })
  expect(configurations).toMatchObject({
    camera: { degradationPreference: 'maintain-resolution', maxFramerate: 30 },
    screen: { degradationPreference: 'maintain-resolution', scale: 1 },
  })
  expect(configurations.camera.scale).toBeCloseTo(Math.max(1, (configurations.camera.shortSide ?? 0) / 480))
})

test('screen audio negotiates 128 kbps Opus and preserves distinct playback channels', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!)
  await presenter.evaluate(() => {
    const capture = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getDisplayMedia = async options => {
      const stream = await capture(options)
      const audio = new AudioContext()
      const input = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      })
      const source = audio.createMediaStreamSource(input)
      const merger = audio.createChannelMerger(2)
      const gains = [audio.createGain(), audio.createGain()]
      gains.forEach((gain, channel) => {
        gain.gain.value = channel === 0 ? 1 : 0
        source.connect(gain).connect(merger, 0, channel)
      })
      const stereo = audio.createMediaStreamDestination()
      merger.connect(stereo)
      await audio.resume()
      stream.addTrack(stereo.stream.getAudioTracks()[0])
      Object.assign(window, { screenAudioOptions: options?.audio, screenAudioGains: gains })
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

  const playback = viewer.getByRole('region', { name: 'Shared screen' }).locator('audio')
  await expect.poll(() => playback.evaluate(element => (element as HTMLAudioElement).srcObject instanceof MediaStream)).toBe(true)
  await playback.evaluate(async element => {
    const audio = new AudioContext()
    const source = audio.createMediaStreamSource((element as HTMLAudioElement).srcObject as MediaStream)
    const splitter = source.connect(audio.createChannelSplitter(2))
    const analyzers = [audio.createAnalyser(), audio.createAnalyser()]
    analyzers.forEach((analyzer, channel) => splitter.connect(analyzer, channel))
    Object.assign(window, { screenAudioAnalyzers: analyzers })
    await audio.resume()
  })
  const activeScreenAudioChannel = () => viewer.evaluate(() => {
    const { screenAudioAnalyzers = [] } = window as Window & { screenAudioAnalyzers?: AnalyserNode[] }
    const [left, right] = screenAudioAnalyzers.map(analyzer => {
      const samples = new Float32Array(analyzer.fftSize)
      analyzer.getFloatTimeDomainData(samples)
      return samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0)
    })
    if (left > 0.005 && left > right * 4) return 'left'
    if (right > 0.005 && right > left * 4) return 'right'
    return 'neither channel is isolated'
  })
  const audioPoll = { timeout: 8_000, intervals: [100, 150, 200] }
  await expect.poll(activeScreenAudioChannel, audioPoll).toBe('left')
  await presenter.evaluate(() => {
    const { screenAudioGains } = window as Window & { screenAudioGains?: GainNode[] }
    screenAudioGains![0].gain.value = 0
    screenAudioGains![1].gain.value = 1
  })
  await expect.poll(activeScreenAudioChannel, audioPoll).toBe('right')
})

test('a muted shared screen retries with backoff and wakes on browser online', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!)
  await connect(presenter, 'Create room')
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await viewer.evaluate(() => {
    const recovery = { restarts: 0, delays: [] as number[], muted: false }
    Object.assign(window, { recovery })
    const restart = RTCPeerConnection.prototype.restartIce
    RTCPeerConnection.prototype.restartIce = function () {
      recovery.restarts += 1
      if (recovery.restarts >= 4) restart.call(this)
    }
    const setTimeout = window.setTimeout.bind(window)
    Object.assign(window, {
      setTimeout(handler: TimerHandler, delay?: number, ...args: unknown[]) {
        if (recovery.muted && (delay === 8000 || delay === 16000 || delay === 30000)) {
          recovery.delays.push(delay)
          return setTimeout(handler, delay === 30000 ? delay : delay / 20, ...args)
        }
        return setTimeout(handler, delay, ...args)
      },
    })
  })
  await connect(viewer)
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(viewer, 'Shared screen video')
  const screen = viewer.getByRole('region', { name: 'Shared screen' })
  await screen.locator('video').evaluate(element => {
    const { recovery } = window as Window & { recovery?: { muted: boolean } }
    const stream = (element as HTMLVideoElement).srcObject as MediaStream
    Object.defineProperty(stream.getVideoTracks()[0], 'muted', { get: () => recovery?.muted })
    recovery!.muted = true
  })
  const reconnecting = screen.getByRole('status').filter({ hasText: 'Reconnecting to the shared screen' })
  await expect(reconnecting).toBeVisible({ timeout: 12_000 })
  const readRecovery = () => viewer.evaluate(() => (window as Window & {
    recovery?: { restarts: number; delays: number[] }
  }).recovery)
  await expect.poll(readRecovery).toMatchObject({ restarts: 3, delays: [8000, 16000, 30000] })
  await viewer.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(readRecovery).toMatchObject({ restarts: 4 })
  await viewer.evaluate(() => {
    const { recovery } = window as Window & { recovery?: { muted: boolean } }
    recovery!.muted = false
  })
  await expect(reconnecting).toHaveCount(0)
  const playbackFrames = () => screen.locator('video').evaluate(element =>
    (element as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames)
  const frames = await playbackFrames()
  await expect.poll(playbackFrames).toBeGreaterThan(frames)
})

test('replaces a connection when ICE gathering produces no candidates', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!)
  const stallFirstConnection = (page: Page) => page.evaluate(() => {
    const Native = RTCPeerConnection
    const peers: RTCPeerConnection[] = []
    Object.assign(window, { stalledPeers: peers })
    window.RTCPeerConnection = class extends Native {
      constructor(config?: RTCConfiguration) {
        super(config)
        if (peers.push(this) === 1) {
          const localDescription = Object.getOwnPropertyDescriptor(Native.prototype, 'localDescription')!.get!
          Object.defineProperties(this, {
            onicecandidate: { get: () => null, set: () => {} },
            iceGatheringState: { get: () => 'gathering' },
            iceConnectionState: { get: () => 'new' },
            localDescription: { get: () => {
              const description = localDescription.call(this) as RTCSessionDescription | null
              if (!description) return null
              return new RTCSessionDescription({
                type: description.type,
                sdp: description.sdp.replace(/^a=(?:candidate:.*|end-of-candidates)\r?\n/gm, ''),
              })
            } },
          })
        }
      }
    }
  })
  await stallFirstConnection(presenter)
  await connect(presenter, 'Create room')
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await stallFirstConnection(viewer)
  await connect(viewer)
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(viewer, 'Shared screen video')
  const counts = await Promise.all([presenter, viewer].map(page =>
    page.evaluate(() => (window as Window & { stalledPeers?: RTCPeerConnection[] }).stalledPeers?.length ?? 0)))
  expect(Math.max(...counts)).toBeGreaterThan(1)
})

test('prefers direct ICE and installs TURN when direct checks cannot connect', async ({ browser, baseURL }) => {
  const enableTestRelay = (page: Page, blockDirect: boolean) => page.evaluate(async block => {
    // Use a local, non-serving TURN address to observe fallback without an external service.
    const modulePath = '/src/webrtc/ice.ts'
    const { RelayCredentials } = await import(/* @vite-ignore */ modulePath)
    Object.defineProperty(RelayCredentials.prototype, 'available', { get: () => true })
    RelayCredentials.prototype.get = async () => [{
      urls: 'turn:127.0.0.1:3478?transport=udp', username: 'test', credential: 'test',
    }]
    const events: string[] = []
    Object.assign(window, { iceTestEvents: events })
    const Native = RTCPeerConnection
    window.RTCPeerConnection = class extends Native {
      setConfiguration(config: RTCConfiguration) {
        if (config.iceServers?.some(server => (Array.isArray(server.urls) ? server.urls : [server.urls])
          .some(url => /^turns?:/i.test(url)))) events.push('TURN installed')
        super.setConfiguration(config)
      }
      addIceCandidate(candidate?: RTCIceCandidateInit | null) {
        return block ? Promise.resolve() : super.addIceCandidate(candidate)
      }
    }
  }, blockDirect)
  const events = (page: Page) => page.evaluate(() =>
    (window as Window & { iceTestEvents?: string[] }).iceTestEvents ?? [])
  for (const blockDirect of [false, true]) {
    const first = await guest(browser, 'Alex', baseURL!)
    await enableTestRelay(first, blockDirect)
    await connect(first, 'Create room')
    const second = await guest(browser, 'Bryn', first.url())
    await enableTestRelay(second, blockDirect)
    await connect(second)
    if (blockDirect) {
      await expect.poll(async () => [...await events(first), ...await events(second)],
        { timeout: 20_000 }).toContain('TURN installed')
    } else {
      await first.getByRole('button', { name: 'Show stats' }).click()
      await expect(first.getByText('Direct', { exact: true })).toBeVisible({ timeout: 12_000 })
      await first.waitForTimeout(6000)
      expect([...await events(first), ...await events(second)]).not.toContain('TURN installed')
    }
    await Promise.all([first, second].map(page => page.getByRole('button', { name: 'Leave', exact: true }).click()))
  }
})

test('a presenter rejoins on browser online and resumes the original screen capture', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!)
  const watchPeers = (page: Page) => page.evaluate(() => {
    const Native = RTCPeerConnection
    const peers: RTCPeerConnection[] = []
    const events: object[] = []
    Object.assign(window, { debugPeers: peers, debugEvents: events })
    window.RTCPeerConnection = class extends Native {
      constructor(config?: RTCConfiguration) {
        super(config)
        const index = peers.push(this) - 1
        this.addEventListener('icecandidate', event => events.push({ index, event: 'candidate', present: Boolean(event.candidate) }))
        this.addEventListener('icegatheringstatechange', () => events.push({ index, event: 'gathering', state: this.iceGatheringState }))
        this.addEventListener('negotiationneeded', () => events.push({ index, event: 'negotiation' }))
      }
      override restartIce() { events.push({ index: peers.indexOf(this), event: 'restart' }); super.restartIce() }
      override async addIceCandidate(candidate?: RTCIceCandidateInit | null) {
        try {
          await super.addIceCandidate(candidate)
          events.push({ index: peers.indexOf(this), event: 'added' })
        } catch (error) {
          events.push({ index: peers.indexOf(this), event: 'add failed', error: (error as Error).name })
          throw error
        }
      }
    }
  })
  await watchPeers(presenter)
  await presenter.evaluate(() => {
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function (data) {
      if (new URL(this.url).port === '9000') Object.assign(window, { signalingSocket: this })
      send.call(this, data)
    }
  })
  await connect(presenter, 'Create room')
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await watchPeers(viewer)
  await connect(viewer)
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(viewer, 'Shared screen video')
  const trackId = await presenter.evaluate(() => (window as Window & { testShare?: MediaStreamTrack }).testShare?.id)
  await presenter.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    const { signalingSocket } = window as Window & { signalingSocket?: WebSocket }
    signalingSocket!.close()
  })
  await expect(presenter.getByText('Reconnecting', { exact: true })).toBeVisible()
  await expect(presenter.getByRole('button', { name: 'Stop sharing' })).toBeEnabled()
  await expect(viewer.getByRole('region', { name: 'Shared screen' })).toHaveCount(0)
  await presenter.evaluate(() => {
    Reflect.deleteProperty(navigator, 'onLine')
    window.dispatchEvent(new Event('online'))
  })
  await expect(presenter.getByText('Live room', { exact: true })).toBeVisible()
  try { await hasFrames(viewer, 'Shared screen video') } catch (error) {
    const inspect = (page: Page) => page.evaluate(async () => {
      const { debugPeers = [], debugEvents = [] } = window as Window & { debugPeers?: RTCPeerConnection[]; debugEvents?: object[] }
      return { events: debugEvents, peers: await Promise.all(debugPeers.map(async peer => ({
        state: peer.connectionState, signaling: peer.signalingState, ice: peer.iceConnectionState, gathering: peer.iceGatheringState,
        local: peer.localDescription?.type, remote: peer.remoteDescription?.type,
        localCandidates: (peer.localDescription?.sdp.match(/^a=candidate:/gm) ?? []).length,
        remoteCandidates: (peer.remoteDescription?.sdp.match(/^a=candidate:/gm) ?? []).length,
        transceivers: peer.getTransceivers().map(t => ({
          mid: t.mid, direction: t.currentDirection, send: t.sender.track?.readyState,
          hint: t.sender.track?.contentHint, receive: t.receiver.track.readyState, muted: t.receiver.track.muted,
        })),
        video: [...(await peer.getStats()).values()].filter(s =>
          ['outbound-rtp', 'inbound-rtp'].includes(s.type) && s.kind === 'video'
        ).map(s => ({ type: s.type, frames: s.framesEncoded ?? s.framesDecoded, width: s.frameWidth, limit: s.qualityLimitationReason })),
      }))) }
    })
    console.log('Reconnect diagnostic', JSON.stringify(await Promise.all([inspect(presenter), inspect(viewer)])))
    throw error
  }
  const resumedTrack = await presenter.locator('video[aria-label="Shared screen video"]').evaluate(element => {
    const [track] = ((element as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()
    return { id: track.id, readyState: track.readyState }
  })
  expect(resumedTrack).toEqual({ id: trackId, readyState: 'live' })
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
