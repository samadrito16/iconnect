import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'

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
    const mic = page.getByRole('switch', { name: 'Mic' })
    const camera = page.getByRole('switch', { name: 'Camera' })
    await mic.click()
    await camera.click()
    await expect(camera).toBeChecked()
  }
  return page
}

async function connect(page: Page, action = 'Join room') {
  await page.getByRole('button', { name: action }).click()
  await expect(micControl(page)).toBeEnabled()
}

function micControl(page: Page) {
  return page.getByRole('button', { name: /^(Mute|Unmute) microphone$/ })
}

function hasFrames(page: Page, label: string) {
  return expect.poll(() => page.locator(`video[aria-label="${label}"]`).evaluateAll(
    elements => elements.some(element => (element as HTMLVideoElement).videoWidth > 0),
  ), { timeout: 12_000 }).toBe(true)
}

async function expectInlineTimestamp(bubble: Locator) {
  const { lastLine, timestamp } = await bubble.evaluate(el => {
    const range = document.createRange()
    range.selectNodeContents(el.querySelector('.chat-text')!)
    const line = Array.from(range.getClientRects()).at(-1)!
    const time = el.querySelector('time')!.getBoundingClientRect()
    return { lastLine: { top: line.top, right: line.right, bottom: line.bottom }, timestamp: { top: time.top, left: time.left } }
  })
  expect(timestamp.top).toBeGreaterThanOrEqual(lastLine.top)
  expect(timestamp.top).toBeLessThan(lastLine.bottom)
  expect(timestamp.left).toBeGreaterThan(lastLine.right)
}

test('in-call chat delivers live messages, shows unread counts and discards history on leave', async ({ browser, baseURL }) => {
  test.setTimeout(60_000)
  const alex = await guest(browser, 'Alex', baseURL!)
  await alex.setViewportSize({ width: 860, height: 800 })
  await expect(alex.locator('.app-window')).toBeVisible()
  await connect(alex, 'Create room')
  const callLayout = alex.locator('.in-call')
  await expect(alex.locator('.app-window')).toHaveCount(0)
  await expect(callLayout).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(callLayout).toHaveCSS('box-shadow', 'none')
  const stage = alex.locator('.call-stage')
  const dock = alex.getByRole('navigation', { name: 'Call controls' })
  const alexChat = dock.getByRole('button', { name: 'Chat', exact: true })
  const leave = dock.getByRole('button', { name: 'Leave', exact: true })
  const panel = alex.getByRole('dialog', { name: 'Chat' })
  const log = panel.getByRole('log', { name: 'Chat messages' })
  const input = panel.getByRole('textbox', { name: 'Chat message' })
  const stageWidth = (await stage.boundingBox())!.width
  const dockWidth = (await dock.boundingBox())!.width
  await expect(dock.getByRole('button')).toHaveCount(5)
  await expect(dock.getByRole('button').nth(2)).toHaveAccessibleName('Chat')
  await expect(leave).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await leave.hover()
  await expect(leave).toHaveCSS('background-color', 'rgb(196, 47, 61)')
  await alexChat.click()
  await expect(panel).toBeVisible()
  await alex.mouse.move(0, 0)
  await expect(alexChat).toHaveCSS('background-color', 'rgb(214, 236, 255)')
  const headerIcon = panel.getByRole('heading', { name: 'Chat' }).locator('svg')
  await expect(headerIcon).toBeVisible()
  const paths = (elements: SVGPathElement[]) => elements.map(path => path.getAttribute('d'))
  expect(await headerIcon.locator('path').evaluateAll(paths)).toEqual(await alexChat.locator('svg path').evaluateAll(paths))
  const send = panel.getByRole('button', { name: 'Send message' })
  await expect(send).toHaveCSS('border-radius', '50%')
  const sendBox = (await send.boundingBox())!
  expect(sendBox.width).toBe(sendBox.height)
  await expect(panel.getByRole('button', { name: 'Close chat' })).toHaveCSS('border-top-width', '0px')
  const chatHeader = panel.locator('.chat-header')
  const composer = panel.locator('.chat-composer')
  await expect(chatHeader).toHaveCSS('border-bottom-width', '0px')
  await expect(composer).toHaveCSS('border-top-width', '0px')
  await expect(chatHeader).toHaveCSS('backdrop-filter', 'blur(8px)')
  await expect(composer).toHaveCSS('backdrop-filter', 'blur(8px)')
  expect((await stage.boundingBox())!.width).toBeLessThan(stageWidth)
  expect((await dock.boundingBox())!.width).toBeLessThan(dockWidth)
  const squeezedStage = (await stage.boundingBox())!
  const panelBox = (await panel.boundingBox())!
  const dockBox = (await dock.boundingBox())!
  expect(squeezedStage.x + squeezedStage.width).toBeLessThan(panelBox.x)
  expect(panelBox.y + panelBox.height).toBeCloseTo(dockBox.y + dockBox.height)
  await input.fill('Sent while alone')
  await input.press('Enter')
  await expect(log.getByText('Sent while alone')).toBeVisible()

  const bryn = await guest(browser, 'Bryn', alex.url())
  await connect(bryn)
  const alexTile = alex.getByRole('article', { name: 'Bryn' })
  const brynTile = bryn.getByRole('article', { name: 'Alex' })
  await expect(alexTile).toBeVisible()
  await expect(alexTile.locator('.tile-status')).toHaveCount(0)
  await expect(brynTile.locator('.tile-status')).toHaveCount(0)
  const brynChat = bryn.getByRole('button', { name: /^Chat/ })
  const brynPanel = bryn.getByRole('dialog', { name: 'Chat' })
  const brynInput = brynPanel.getByRole('textbox', { name: 'Chat message' })
  await brynChat.click()
  await expect(brynPanel.getByText('No messages yet.', { exact: true })).toBeVisible()
  await brynInput.press('Escape')
  await expect(brynChat).toBeFocused()

  await input.fill('First line')
  await input.press('Shift+Enter')
  await expect(input).toHaveValue('First line\n')
  await input.fill('First line\nSee https://example.com.')
  await expect(log.getByText('First line', { exact: false })).toHaveCount(0)
  await input.press('Enter')
  await expect(brynChat).toHaveAccessibleName('Chat, 1 unread message')
  await expect(brynChat.locator('.control-badge')).toHaveText('1')
  await brynChat.click()
  await expect(brynChat).toHaveAttribute('aria-expanded', 'true')
  await expect(brynChat.locator('.control-badge')).toHaveCount(0)

  async function checkBubble(page: Page, sender: string, body: string, local: boolean) {
    const row = page.locator(local ? '.chat-row-local' : '.chat-row-remote').filter({ hasText: body })
    const bubble = row.locator('.chat-bubble')
    const tile = page.getByRole('article', { name: sender, exact: true })
    await expect(bubble.locator('.chat-sender')).toHaveText(sender)
    await expect(bubble.locator('time')).toHaveText(/^\d{2}:\d{2}$/)
    await expect(bubble.locator('.chat-body')).toHaveCSS('color', 'rgb(0, 0, 0)')
    await expect(bubble).toHaveAttribute('data-tile-color', (await tile.getAttribute('data-tile-color'))!)
    await expectInlineTimestamp(bubble)
    const rowBox = (await row.boundingBox())!
    const bubbleBox = (await bubble.boundingBox())!
    expect(local ? bubbleBox.x + bubbleBox.width : bubbleBox.x)
      .toBeCloseTo(local ? rowBox.x + rowBox.width : rowBox.x)
    return bubble
  }
  await checkBubble(alex, 'Alex', 'First line', true)
  const received = await checkBubble(bryn, 'Alex', 'First line', false)
  const link = received.getByRole('link', { name: 'https://example.com', exact: true })
  await expect(link).toHaveAttribute('href', 'https://example.com/')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  await brynInput.fill('Reply from Bryn')
  await brynPanel.getByRole('button', { name: 'Send message' }).click()
  await checkBubble(bryn, 'Bryn', 'Reply from Bryn', true)
  const reply = await checkBubble(alex, 'Bryn', 'Reply from Bryn', false)
  const brynColor = (await reply.getAttribute('data-tile-color'))!

  for (let i = 0; i < 15; i++) {
    await brynInput.fill(`Chat history line ${i}`)
    await brynInput.press('Enter')
  }
  await expect(log.getByText('Chat history line 14')).toBeVisible()
  const distanceFromBottom = () => log.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
  await expect.poll(distanceFromBottom).toBeLessThan(2)
  const headerBox = (await chatHeader.boundingBox())!
  const composerBox = (await composer.boundingBox())!
  await log.evaluate(el => { el.scrollTop -= 30 })
  const finalBubble = (await log.locator('.chat-bubble').last().boundingBox())!
  expect(finalBubble.y + finalBubble.height).toBeGreaterThan(composerBox.y)
  await log.evaluate(el => { el.scrollTop = 32 })
  const firstBubble = (await log.locator('.chat-bubble').first().boundingBox())!
  expect(firstBubble.y).toBeLessThan(headerBox.y + headerBox.height)
  expect(await chatHeader.boundingBox()).toEqual(headerBox)
  expect(await composer.boundingBox()).toEqual(composerBox)
  await log.evaluate(el => el.scrollTop = 0)
  await expect.poll(distanceFromBottom).toBeGreaterThan(64)
  await log.hover()
  await brynInput.fill('New while reading')
  await brynInput.press('Enter')
  const newMessages = panel.getByRole('button', { name: 'New messages' })
  await expect(newMessages).toBeVisible()
  expect(await log.evaluate(el => el.scrollTop)).toBe(0)
  await newMessages.click()
  await expect.poll(distanceFromBottom).toBeLessThan(2)

  const iceBackground = await panel.evaluate(el => getComputedStyle(el).backgroundColor)
  await alex.getByRole('button', { name: 'Settings' }).click()
  const settings = alex.getByRole('dialog', { name: 'Call & media settings' })
  await settings.getByRole('combobox', { name: 'Theme' }).click()
  await settings.getByRole('option', { name: /Warm peach/ }).click()
  await settings.getByRole('button', { name: 'Close settings' }).click()
  await expect(panel).not.toHaveCSS('background-color', iceBackground)
  await expect(alexChat).toHaveCSS('background-color', 'rgb(255, 223, 198)')
  await expect(leave).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await leave.hover()
  await expect(leave).toHaveCSS('background-color', 'rgb(196, 47, 61)')
  await dock.getByRole('button', { name: 'Share screen' }).click()
  await expect(alex.getByRole('region', { name: 'Shared screen' })).toBeVisible()
  await expect(panel).toBeInViewport({ ratio: 1 })
  await expect(dock).toBeInViewport({ ratio: 1 })
  const stopSharing = dock.getByRole('button', { name: 'Stop sharing' })
  await alex.mouse.move(0, 0)
  await expect(stopSharing).toHaveCSS('background-color', 'rgb(255, 223, 198)')
  await stopSharing.click()

  await bryn.getByRole('button', { name: 'Leave', exact: true }).click()
  await expect(alexTile).toHaveCount(0)
  await expect(reply).toHaveAttribute('data-tile-color', brynColor)
  await bryn.goto(alex.url())
  await bryn.getByLabel('Display name').fill('Bryn')
  await connect(bryn)
  await brynChat.click()
  await expect(brynPanel.getByRole('log')).toHaveText('No messages yet.')
})

test('chat opens as a dismissible drawer while the mobile meeting and dock fit', async ({ browser, baseURL }) => {
  const page = await guest(browser, 'Alex', baseURL!)
  await page.setViewportSize({ width: 390, height: 750 })
  await connect(page, 'Create room')
  const header = page.getByRole('banner')
  await expect(header.getByRole('button', { name: 'Copy invite link' }).locator('.lucide-mail-open')).toBeVisible()
  await expect(header.getByRole('button', { name: 'Settings' }).locator('.lucide-settings')).toBeVisible()
  const dock = page.getByRole('navigation', { name: 'Call controls' })
  const buttons = dock.getByRole('button')
  const chat = dock.getByRole('button', { name: 'Chat' })
  const panel = page.getByRole('dialog', { name: 'Chat' })
  const stage = page.locator('.call-stage')
  const stageBefore = await stage.boundingBox()
  await expect(buttons).toHaveCount(5)
  for (const button of await buttons.all()) await expect(button).toBeInViewport({ ratio: 1 })

  await chat.click()
  await expect(panel).toHaveCSS('position', 'fixed')
  await expect(panel).toBeInViewport({ ratio: 1 })
  expect(await stage.boundingBox()).toEqual(stageBefore)
  const input = panel.getByRole('textbox', { name: 'Chat message' })
  await input.fill(`A long message that wraps on mobile. ${'Wrapping text. '.repeat(8)}https://example.com/${'x'.repeat(80)}`)
  await input.press('Enter')
  await expectInlineTimestamp(panel.locator('.chat-bubble'))
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.mouse.click(20, 30)
  await expect(panel).toHaveCount(0)
  await expect(chat).toBeFocused()
  await chat.click()
  await panel.getByRole('button', { name: 'Close chat' }).click()
  await expect(chat).toBeFocused()
  await chat.click()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(chat).toBeFocused()
})

test('in-call settings keep focus while connection stats update', async ({ browser, baseURL }) => {
  const first = await guest(browser, 'Alex', baseURL!, true)
  await connect(first, 'Create room')
  const second = await guest(browser, 'Bryn', first.url(), true)
  await connect(second)
  await hasFrames(first, 'Bryn camera')

  await first.getByRole('button', { name: 'Settings' }).click()
  const dialog = first.getByRole('dialog', { name: 'Call & media settings' })
  const fps = dialog.getByRole('group', { name: 'Screen sharing' }).getByRole('combobox', { name: 'Frame rate' })
  await fps.focus()
  // Peer stats refresh every two seconds while the call is active.
  await first.waitForTimeout(3200)
  await expect(fps).toBeFocused()
  await fps.click()
  await dialog.getByRole('option', { name: '60 fps', exact: true }).click()
  await expect(dialog).toBeVisible()
  await expect(fps).toHaveText('60 fps')
  await dialog.getByRole('button', { name: 'Close settings' }).click()
  await first.getByRole('button', { name: 'Settings' }).click()
  await expect(fps).toHaveText('60 fps')
})

test('settings apply to the preview and call microphone while the dialog stays open', async ({ browser, baseURL }) => {
  const page = await guest(browser, 'Alex', baseURL!)
  await page.evaluate(() => {
    const probe = { microphones: [] as MediaStreamTrack[], senders: [] as RTCRtpSender[] }
    Object.assign(window, { microphoneProbe: probe })
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await capture(constraints)
      probe.microphones.push(...stream.getAudioTracks())
      return stream
    }
    const addTransceiver = RTCPeerConnection.prototype.addTransceiver
    RTCPeerConnection.prototype.addTransceiver = function (...args) {
      const transceiver = addTransceiver.apply(this, args)
      if (transceiver.sender.track?.kind === 'audio') probe.senders.push(transceiver.sender)
      return transceiver
    }
  })

  const readMic = (inCall: boolean) => page.evaluate(sender => {
    const { microphoneProbe } = window as Window & {
      microphoneProbe?: { microphones: MediaStreamTrack[]; senders: RTCRtpSender[] }
    }
    const track = sender ? microphoneProbe?.senders.at(-1)?.track :
      microphoneProbe?.microphones.findLast(track => track.readyState === 'live')
    if (!track) return undefined
    const { echoCancellation, noiseSuppression, autoGainControl } = track.getSettings()
    return { echoCancellation, noiseSuppression, autoGainControl, enabled: track.enabled }
  }, inCall)

  const mic = page.getByRole('switch', { name: 'Mic', exact: true })
  await mic.click()
  await expect(mic).toBeChecked()
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Call & media settings' })
  await expect(dialog.getByRole('button', { name: 'Done', exact: true })).toHaveCount(0)
  const switches = ['Echo cancellation', 'Noise suppression', 'Auto gain control'].map(name =>
    dialog.getByRole('switch', { name, exact: true }))
  for (const control of switches) await control.click()
  await expect.poll(() => readMic(false)).toEqual({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, enabled: true })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Close settings' }).click()

  await connect(page, 'Create room')
  const viewer = await guest(browser, 'Bryn', page.url())
  await connect(viewer)
  await expect.poll(() => readMic(true)).toEqual({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, enabled: true })
  await micControl(page).click()
  await page.getByRole('button', { name: 'Settings' }).click()
  await dialog.getByRole('button', { name: 'Reset to defaults' }).click()
  await expect.poll(() => readMic(true)).toEqual({ echoCancellation: true, noiseSuppression: true, autoGainControl: true, enabled: false })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Settings' })).toBeFocused()
  await expect(micControl(page)).toHaveAccessibleName('Unmute microphone')
})

test('join settings use themed dropdowns at phone widths', async ({ browser, baseURL }) => {
  const url = new URL(baseURL!)
  url.searchParams.set('room', '1'.repeat(32))
  const page = await guest(browser, 'Alex', url.href)
  await page.setViewportSize({ width: 390, height: 640 })
  await expect(page.getByRole('button', { name: 'Join room' })).toBeEnabled()
  await expect(page.getByRole('link', { name: 'Open in desktop app' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Call & media settings' })
  await expect(dialog.getByText('Changes apply immediately to active previews and calls.')).toHaveCount(0)
  const menu = dialog.getByRole('listbox')
  const header = dialog.locator('.settings-head')
  const headerBefore = (await header.boundingBox())!
  expect((await dialog.boundingBox())!.height).toBeLessThanOrEqual(640 * 0.83)
  await expect(header).toHaveCSS('backdrop-filter', 'blur(8px)')
  const controls = await dialog.getByRole('combobox').all()
  expect(controls).toHaveLength(11)
  for (const control of controls) {
    await control.click()
    await expect(menu).toBeVisible()
    await expect(menu).toHaveCSS('background-color', 'rgba(240, 248, 255, 0.96)')
    const bounds = (await menu.boundingBox())!
    expect(bounds.width).toBeLessThanOrEqual(216)
    expect(bounds.width).toBeCloseTo((await control.boundingBox())!.width)
    const body = (await dialog.locator('.settings-body').boundingBox())!
    expect(bounds.y).toBeGreaterThanOrEqual(headerBefore.y + headerBefore.height)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(body.y + body.height)
    await expect(menu.getByRole('option', { selected: true })).toHaveCount(1)
    await control.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(dialog).toBeVisible()
  }
  const groups = dialog.locator('.settings-group legend')
  await expect(groups.last()).toHaveText('Appearance')
  const screen = dialog.getByRole('group', { name: 'Screen sharing' })
  await expect(screen.getByRole('combobox', { name: 'Bitrate', exact: true })).toHaveText('15 Mbps (Default)')
  const screenResolution = screen.getByRole('combobox', { name: 'Resolution' })
  await screenResolution.click()
  await expect(menu.getByRole('option', { name: '1600p (2560 × 1600)', exact: true })).toBeVisible()
  await screenResolution.press('Escape')
  const screenFps = screen.getByRole('combobox', { name: 'Frame rate' })
  await screenFps.click()
  await expect(menu.getByRole('option')).toHaveText(['Auto (target 60 fps)', '30 fps', '60 fps'])
  await screenFps.press('Escape')
  const camera = dialog.getByRole('group', { name: 'Camera' })
  await expect(camera.getByRole('combobox', { name: 'Bitrate', exact: true })).toHaveText('5 Mbps (Default)')
  const cameraResolution = camera.getByRole('combobox', { name: 'Resolution' })
  await cameraResolution.click()
  await expect(menu.getByRole('option', { name: '480p', exact: true })).toBeVisible()
  await cameraResolution.press('Escape')
  const cameraFps = camera.getByRole('combobox', { name: 'Frame rate' })
  await cameraFps.click()
  await expect(menu.getByRole('option')).toHaveText(['30 fps', '60 fps'])
  await cameraFps.press('Escape')
  const stats = dialog.getByRole('switch', { name: 'Show connection stats' })
  await expect(stats.locator('.switch-track')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await stats.click()
  await expect(stats.locator('.switch-track')).toHaveCSS('background-color', 'rgb(186, 224, 255)')
  const theme = dialog.getByRole('combobox', { name: 'Theme' })
  await theme.click()
  await menu.getByRole('option', { name: 'Warm peach (Classic)' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'warm')
  await theme.click()
  await expect(menu).toHaveCSS('background-color', 'rgba(255, 244, 229, 0.96)')
  await theme.press('Escape')
  const codec = dialog.getByRole('combobox', { name: 'Video codec' })
  await codec.press('ArrowDown')
  await codec.press('End')
  await codec.press('Enter')
  await expect(codec).toHaveText('AV1 (Max efficiency)')
  expect(await dialog.locator('.settings-body').evaluate(body => body.scrollTop)).toBeGreaterThan(0)
  expect(await header.boundingBox()).toEqual(headerBefore)
  const reset = header.getByRole('button', { name: 'Reset to defaults', exact: true })
  const close = header.getByRole('button', { name: 'Close settings', exact: true })
  expect((await reset.boundingBox())!.x).toBeLessThan((await close.boundingBox())!.x)
  await expect(reset).toHaveText('')
  await reset.click()
  await expect(codec).toHaveText('Auto')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'ice-blue')
})

test('the lobby has matched headings and respects reduced motion', async ({ browser, baseURL }) => {
  const page = await guest(browser, 'Alex', baseURL!)
  const setup = page.getByRole('heading', { name: 'Set up your call' })
  const heading = page.getByRole('heading', { name: 'Preview', exact: true })
  const fontSize = await setup.evaluate(element => getComputedStyle(element).fontSize)
  await expect(heading).toHaveCSS('font-size', fontSize)
  const teamCode = page.getByRole('textbox', { name: 'Team code' })
  await expect(teamCode).toBeVisible()
  await expect(teamCode).toHaveCSS('padding-left', '11px')
  for (const name of ['Display name', 'Team code']) {
    const field = page.getByRole('textbox', { name })
    await field.click()
    await expect(field).toHaveCSS('outline-style', 'none')
    await expect(field).toHaveCSS('border-top-color', 'rgba(20, 108, 194, 0.45)')
  }
  const camera = page.getByRole('combobox', { name: 'Camera' })
  const cameraSwitch = page.getByRole('switch', { name: 'Camera', exact: true })
  await page.getByRole('textbox', { name: 'Display name' }).press('Tab')
  await expect(cameraSwitch).toBeFocused()
  await cameraSwitch.press('Tab')
  await expect(camera).toBeFocused()
  await expect(camera).toHaveCSS('outline-style', 'none')
  await expect(camera).toHaveCSS('border-top-color', 'rgba(20, 108, 194, 0.45)')
  for (const width of [1210, 700]) {
    await page.setViewportSize({ width, height: 828 })
    expect((await setup.boundingBox())!.y).toBeCloseTo((await heading.boundingBox())!.y, 0)
    const previewFrame = (await page.locator('.preview-frame').boundingBox())!
    const button = (await page.getByRole('button', { name: 'Create room' }).boundingBox())!
    expect(button.y + button.height).toBeCloseTo(previewFrame.y + previewFrame.height, 0)
  }
  await expect(page.getByText('Create a room or join with an invite.')).toHaveCount(0)
  await expect(page.getByText('Optional', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Camera is off', { exact: true })).toHaveCount(0)
  const idle = page.locator('.preview-idle')
  const button = page.getByRole('button', { name: 'Create room' })
  await expect.poll(() => idle.evaluate(element => getComputedStyle(element, '::before').animationName)).toBe('preview-drift')
  await button.hover()
  await expect.poll(() => button.evaluate(element => getComputedStyle(element, '::after').animationName)).toBe('join-sheen')

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(() => idle.evaluate(element => getComputedStyle(element, '::before').animationName)).toBe('none')
  await expect.poll(() => button.evaluate(element => getComputedStyle(element, '::after').animationName)).toBe('none')
})

test('leaving returns to setup with an empty team code input and can create a new room', async ({ browser, baseURL }) => {
  const landing = new URL(baseURL!)
  landing.searchParams.set('stats', '1')
  const invite = new URL(baseURL!)
  invite.searchParams.set('room', '2'.repeat(32))
  const page = await guest(browser, 'Alex', `${invite.href}&stats=1`)
  await connect(page)

  const teamCodeField = page.getByRole('textbox', { name: 'Team code' })
  await page.getByRole('button', { name: 'Leave', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Set up your call' })).toBeVisible()
  await expect(page).toHaveURL(landing.href)
  await expect(teamCodeField).toHaveValue('')
  await expect(page.getByRole('button', { name: 'Create room' })).toBeEnabled()
})

test('creator gets a 4-digit Team ID in Settings and a peer can join via Team code', async ({ browser, baseURL }) => {
  test.setTimeout(45_000)
  const alex = await guest(browser, 'Alex', baseURL!)
  await connect(alex, 'Create room')

  await alex.getByRole('button', { name: 'Settings' }).click()
  const dialog = alex.getByRole('dialog', { name: 'Call & media settings' })
  const teamIdEl = dialog.getByLabel('Team ID', { exact: true })
  await expect(teamIdEl).toHaveText(/^\d{4}$/)
  const code = (await teamIdEl.textContent())!
  await dialog.getByRole('button', { name: 'Close settings' }).click()

  const bryn = await guest(browser, 'Bryn', baseURL!)
  await bryn.getByRole('textbox', { name: 'Team code' }).fill(code)
  await connect(bryn, 'Join room')

  await expect(alex.locator('.tile-name', { hasText: 'Bryn' })).toBeVisible()
  await expect(bryn.locator('.tile-name', { hasText: 'Alex' })).toBeVisible()
})

test('the lobby device icons turn the camera and mic on and off independently', async ({ browser, baseURL }) => {
  const url = new URL(baseURL!)
  url.searchParams.set('room', '1'.repeat(32))
  const page = await guest(browser, 'Alex', url.href)
  const preview = page.getByRole('region', { name: 'Preview', exact: true })
  await expect(preview.getByRole('heading', { name: 'Preview', exact: true })).toBeVisible()
  const micSwitch = page.getByRole('switch', { name: 'Mic', exact: true })
  const cameraSwitch = page.getByRole('switch', { name: 'Camera', exact: true })
  const micSource = page.getByRole('combobox', { name: 'Microphone' })
  const cameraSource = page.getByRole('combobox', { name: 'Camera' })
  const idle = preview.locator('.preview-idle')
  await expect(preview.getByRole('switch')).toHaveCount(0)
  const settings = page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true })
  await expect(settings.locator('.lucide-settings')).toBeVisible()
  await expect(settings).toHaveText('')
  async function expectSwitchPlacement(width: number) {
    await page.setViewportSize({ width, height: 800 })
    for (const [control, source] of [[micSwitch, micSource], [cameraSwitch, cameraSource]]) {
      await expect(control).toBeVisible()
      const icon = (await control.boundingBox())!
      const field = (await source.boundingBox())!
      expect(icon.x).toBeGreaterThan(field.x)
      expect(icon.x + icon.width).toBeLessThan(field.x + field.width / 2)
      expect(icon.y + icon.height / 2).toBeCloseTo(field.y + field.height / 2)
    }
  }

  await expect(micSwitch).not.toBeChecked()
  await expect(cameraSwitch).not.toBeChecked()
  await expect(micSource).toHaveText('No source')
  await expect(cameraSource).toHaveText('No source')
  await expect(micSwitch.locator('.lucide-mic-off')).toBeVisible()
  await expect(cameraSwitch.locator('.lucide-video-off')).toBeVisible()
  await expect(idle).toHaveCSS('opacity', '1')
  await expectSwitchPlacement(1280)
  const join = page.getByRole('button', { name: 'Join room', exact: true })
  for (const width of [1280, 700]) {
    await page.setViewportSize({ width, height: 800 })
    const frame = (await preview.locator('.preview-frame').boundingBox())!
    const button = (await join.boundingBox())!
    expect(button.y + button.height).toBeCloseTo(frame.y + frame.height, 0)
    expect(button.x).toBeGreaterThan(frame.x + frame.width)
  }
  await expectSwitchPlacement(320)
  const previewBounds = (await preview.boundingBox())!
  expect((await join.boundingBox())!.y).toBeGreaterThan(previewBounds.y + previewBounds.height)

  await cameraSwitch.click()
  await expect(cameraSwitch).toBeChecked()
  await expect(cameraSwitch.locator('.lucide-video')).toBeVisible()
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await expect(micSwitch).not.toBeChecked()
  await expect(micSource).toHaveText('No source')
  await hasFrames(page, 'Your camera preview')
  const video = preview.getByLabel('Your camera preview')
  await expect(video).toHaveCSS('clip-path', 'none')
  await expect(video).toHaveCSS('transition-property', 'opacity')
  await expect(video).toHaveCSS('opacity', '1')
  await expect(idle).toHaveCSS('opacity', '0')
  await expect(micSwitch).toBeEnabled()
  await micSwitch.press('Space')
  await expect(micSwitch).toBeChecked()
  await expect(micSwitch.locator('.lucide-mic')).toBeVisible()
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await expect(micSwitch).toBeFocused()
  await expectSwitchPlacement(320)
  await expectSwitchPlacement(1280)

  await micSwitch.click()
  await expect(micSwitch).not.toBeChecked()
  await expect(micSource).toHaveText('No source')
  await expect(cameraSwitch).toBeChecked()
  await cameraSwitch.click()
  await expect(cameraSwitch).not.toBeChecked()
  await expect(cameraSource).toHaveText('No source')
  await expect(preview.getByLabel('Your camera preview')).toHaveCount(0)
  await expect(idle).toHaveCSS('opacity', '1')
  await expect(preview.locator('.preview-still')).toBeHidden()
  await micSwitch.click()
  await expect(micSwitch).toBeChecked()
  await connect(page)
  await expect(page.getByRole('button', { name: 'Mute microphone' })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Turn camera on' })).toBeEnabled()
})

test('device menus identify active inputs and support keyboard and pointer changes', async ({ browser, baseURL }) => {
  const page = await guest(browser, 'Alex', baseURL!)
  await page.addInitScript(() => {
    const media = navigator.mediaDevices
    const enumerate = media.enumerateDevices.bind(media)
    const capture = media.getUserMedia.bind(media)
    const alternatives = [
      { kind: 'videoinput', deviceId: 'extra-camera', label: 'Extra camera' },
      { kind: 'audioinput', deviceId: 'extra-mic', label: 'Extra mic' },
    ] as MediaDeviceInfo[]
    media.enumerateDevices = async () => [...await enumerate(), ...alternatives]
    media.getUserMedia = async constraints => {
      const kind = constraints?.video ? 'video' : 'audio'
      const options = constraints?.[kind]
      const id = typeof options === 'object' && typeof options.deviceId === 'object' && 'exact' in options.deviceId
        ? options.deviceId.exact : undefined
      const alternative = alternatives.find(device => device.deviceId === id)
      if (!alternative || typeof options !== 'object') return capture(constraints)
      const stream = await capture({ [kind]: { ...options, deviceId: undefined } })
      const [track] = stream.getTracks()
      const settings = track.getSettings()
      Object.defineProperties(track, {
        label: { value: alternative.label },
        getSettings: { value: () => ({ ...settings, deviceId: alternative.deviceId }) },
      })
      return stream
    }
  })
  await page.reload()
  await page.getByRole('switch', { name: 'Camera' }).click()
  await page.getByRole('switch', { name: 'Mic' }).click()
  await expect(page.getByRole('button', { name: 'Appearance' })).toHaveCount(0)
  const camera = page.getByRole('combobox', { name: 'Camera' })
  const microphone = page.getByRole('combobox', { name: 'Microphone' })
  await expect(camera).toBeEnabled()
  await expect(camera).not.toHaveText('System default')
  await expect(microphone).not.toHaveText('System default')
  const actualCameraLabel = await page.getByLabel('Your camera preview').evaluate(element => {
    const video = element as HTMLVideoElement
    return (video.srcObject as MediaStream).getVideoTracks()[0].label
  })
  await expect(camera).toHaveText(actualCameraLabel)

  await camera.focus()
  await page.keyboard.press('ArrowDown')
  const cameraOption = page.getByRole('listbox', { name: 'Camera' }).getByRole('option').last()
  const cameraName = await cameraOption.innerText()
  await expect(cameraOption).toHaveText('Extra camera')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(camera).toBeEnabled()
  await expect(camera).toContainText(cameraName)

  await microphone.click()
  const micOption = page.getByRole('listbox', { name: 'Microphone' }).getByRole('option').last()
  const micName = await micOption.innerText()
  await expect(micOption).toHaveText('Extra mic')
  await micOption.click()
  await expect(microphone).toBeEnabled()
  await expect(microphone).toContainText(micName)
  await microphone.click()
  await expect(page.getByRole('listbox', { name: 'Microphone' }).getByRole('option', { selected: true })).toContainText(micName)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox', { name: 'Microphone' })).toHaveCount(0)
  await page.getByRole('switch', { name: 'Camera' }).click()
  await page.getByRole('switch', { name: 'Mic' }).click()
  await expect(camera).toHaveText('Extra camera')
  await expect(microphone).toHaveText('Extra mic')
  await expect(page.getByRole('switch', { name: 'Camera', exact: true }).locator('.lucide-video-off')).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Mic', exact: true }).locator('.lucide-mic-off')).toBeVisible()
})

test('the solo room preserves full framing and switches layouts when someone joins or leaves', async ({ browser, baseURL }) => {
  const alex = await guest(browser, 'Alex', baseURL!)
  await alex.setViewportSize({ width: 1470, height: 828 })
  await connect(alex, 'Create room')
  const cameras = alex.getByRole('region', { name: 'Participants' })
  const ownFrame = cameras.getByRole('article', { name: 'Alex' }).locator('.tile-frame')
  const soloFrame = (await ownFrame.boundingBox())!
  expect(soloFrame.width).toBeLessThan(1000)
  expect(soloFrame.height).toBeGreaterThan(480)
  expect(soloFrame.x + soloFrame.width / 2).toBeCloseTo(735, 0)

  const cameraOff = alex.getByRole('button', { name: 'Turn camera on' })
  const cameraOn = alex.getByRole('button', { name: 'Turn camera off' })
  await expect(cameraOff).toHaveText('Camera off')
  await cameraOff.click()
  await hasFrames(alex, 'Alex camera')
  await expect(cameraOn).toHaveText('Camera on')
  await cameraOn.click()
  await expect(cameraOff).toHaveText('Camera off')
  await cameraOff.click()
  const camera = alex.getByLabel('Alex camera')
  await expect(camera).toHaveCSS('object-fit', 'contain')
  expect((await ownFrame.boundingBox())!.height).toBeCloseTo(soloFrame.height)
  const invite = alex.url()
  const bryn = await guest(browser, 'Bryn', alex.url())
  await connect(bryn)
  await expect(cameras.getByRole('article', { name: 'Bryn' })).toBeVisible()
  await expect(camera).toHaveCSS('object-fit', 'cover')
  expect((await ownFrame.boundingBox())!.width).toBeLessThan(soloFrame.width)
  await bryn.getByRole('button', { name: 'Leave' }).click()
  await expect(camera).toHaveCSS('object-fit', 'contain')

  await alex.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(alex, 'Shared screen video')
  const shared = alex.getByLabel('Shared screen video')
  const captureId = () => shared.evaluate(element => ((element as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0].id)
  const initialCapture = await captureId()
  const soloShare = (await shared.boundingBox())!
  expect(soloShare.width).toBeGreaterThan(850)
  expect(soloShare.height).toBeGreaterThan(soloFrame.height)
  await expect(shared).toHaveCSS('object-fit', 'contain')
  await expect(alex.getByRole('button', { name: 'Fullscreen shared screen' })).toBeEnabled()

  await alex.setViewportSize({ width: 390, height: 750 })
  await expect(shared).toBeInViewport({ ratio: 1 })
  await expect(alex.getByRole('navigation', { name: 'Call controls' })).toBeInViewport({ ratio: 1 })
  await alex.setViewportSize({ width: 1470, height: 828 })
  await bryn.setViewportSize({ width: 390, height: 750 })
  await bryn.goto(invite)
  await bryn.getByLabel('Display name').fill('Bryn')
  await connect(bryn)
  await hasFrames(bryn, 'Shared screen video')
  await expect.poll(async () => (await shared.boundingBox())!.width).toBeGreaterThan(soloShare.width)
  expect(await captureId()).toBe(initialCapture)
  await bryn.getByRole('button', { name: 'Leave' }).click()
  await expect.poll(async () => (await shared.boundingBox())!.width).toBeCloseTo(soloShare.width)
  expect(await captureId()).toBe(initialCapture)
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
  const alexTile = bryn.getByRole('article', { name: 'Alex' })
  const brynTile = bryn.getByRole('article', { name: 'Bryn' })
  await expect(alexTile.getByLabel('Camera off')).toHaveCount(0)
  await alexTile.getByRole('button', { name: 'Pin Alex' }).click()
  await expect(alexTile.getByRole('button', { name: 'Unpin Alex' })).toBeFocused()
  expect((await alexTile.boundingBox())!.width).toBeGreaterThan((await brynTile.boundingBox())!.width)
  await expect(alex.getByRole('button', { name: 'Pin Bryn' })).toBeVisible()
  await alex.getByRole('button', { name: 'Turn camera off' }).click()
  await expect(alexTile.getByLabel('Camera off')).toBeVisible()
  await expect(alex.getByRole('article', { name: 'Alex' }).getByLabel('Camera off')).toBeVisible()
  await expect(alexTile.getByRole('button', { name: 'Unpin Alex' })).toBeVisible()
  await alex.getByRole('button', { name: 'Turn camera on' }).click()
  await hasFrames(bryn, 'Alex camera')
  await expect(alexTile.getByLabel('Camera off')).toHaveCount(0)
  await alexTile.getByRole('button', { name: 'Unpin Alex' }).click()
  expect((await alexTile.boundingBox())!.width).toBeCloseTo((await brynTile.boundingBox())!.width)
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

test('video senders redivide the upload budget as viewers join and leave', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!, true)
  await presenter.evaluate(() => {
    const peers = new Set<RTCPeerConnection>()
    Object.assign(window, { budgetPeers: peers })
    const addTransceiver = RTCPeerConnection.prototype.addTransceiver
    RTCPeerConnection.prototype.addTransceiver = function (...args) {
      peers.add(this)
      return addTransceiver.apply(this, args)
    }
  })
  const senderSettings = () => presenter.evaluate(() => {
    const { budgetPeers, testShare } = window as Window & {
      budgetPeers?: Set<RTCPeerConnection>; testShare?: MediaStreamTrack
    }
    return [...budgetPeers ?? []].filter(peer => peer.connectionState === 'connected').map(peer =>
      Object.fromEntries(peer.getSenders().filter(sender => sender.track?.kind === 'video').map(sender => {
        const { maxBitrate, priority } = sender.getParameters().encodings[0] ?? {}
        return [sender.track === testShare ? 'screen' : 'camera', { maxBitrate, priority }]
      })),
    )
  })
  const expectBudget = (viewers: number, camera: number, screen?: number) =>
    expect.poll(senderSettings).toEqual(Array.from({ length: viewers }, () => ({
      camera: { maxBitrate: camera, priority: 'low' },
      ...(screen ? { screen: { maxBitrate: screen, priority: 'high' } } : {}),
    })))

  await connect(presenter, 'Create room')
  const first = await guest(browser, 'Bryn', presenter.url())
  await connect(first)
  await expectBudget(1, 5_000_000)
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await expectBudget(1, 1_000_000, 15_000_000)

  const second = await guest(browser, 'Casey', presenter.url())
  await connect(second)
  const third = await guest(browser, 'Drew', presenter.url())
  await connect(third)
  await expectBudget(3, 333_333, 5_000_000)
  await third.getByRole('button', { name: 'Leave' }).click()
  await expectBudget(2, 500_000, 7_500_000)
  await presenter.getByRole('button', { name: 'Settings' }).click()
  const dialog = presenter.getByRole('dialog', { name: 'Call & media settings' })
  const screen = dialog.getByRole('group', { name: 'Screen sharing' })
  const camera = dialog.getByRole('group', { name: 'Camera' })
  await screen.getByRole('combobox', { name: 'Bitrate', exact: true }).click()
  await dialog.getByRole('option', { name: '6 Mbps', exact: true }).click()
  await expectBudget(2, 500_000, 3_000_000)
  await camera.getByRole('combobox', { name: 'During screen share' }).click()
  await dialog.getByRole('option', { name: 'Full', exact: true }).click()
  await camera.getByRole('combobox', { name: 'Bitrate', exact: true }).click()
  await dialog.getByRole('option', { name: '10 Mbps', exact: true }).click()
  await expectBudget(2, 5_000_000, 3_000_000)
  await dialog.getByRole('button', { name: 'Close settings' }).click()
  await presenter.getByRole('button', { name: 'Stop sharing' }).click()
  await expectBudget(2, 5_000_000)
})

test('a 1440p share uses the desktop viewport while leaving the controls fully visible', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!, false, { width: 2560, height: 1440 })
  await presenter.getByRole('button', { name: 'Settings' }).click()
  const dialog = presenter.getByRole('dialog', { name: 'Call & media settings' })
  await dialog.getByRole('group', { name: 'Screen sharing' }).getByRole('combobox', { name: 'Resolution' }).click()
  await dialog.getByRole('option', { name: '1440p (2560 × 1440)' }).click()
  await dialog.getByRole('button', { name: 'Close settings' }).click()
  await connect(presenter, 'Create room')
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await viewer.setViewportSize({ width: 1440, height: 800 })
  await connect(viewer)
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await presenter.mouse.move(0, 0)
  await expect(presenter.getByRole('button', { name: 'Stop sharing', exact: true }))
    .toHaveCSS('background-color', 'rgb(214, 236, 255)')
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
  await expect(viewer.getByRole('button', { name: /shared screen zoom/i })).toHaveCount(0)
  await expect(viewer.getByRole('button', { name: 'Fullscreen shared screen' })).toBeEnabled()
  await expect(viewer.getByRole('navigation', { name: 'Call controls' })).toBeInViewport({ ratio: 1 })
  expect(await viewer.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(800)

  await viewer.setViewportSize({ width: 700, height: 360 })
  await expect(viewer.getByRole('navigation', { name: 'Call controls' })).toBeInViewport({ ratio: 1 })
  await expect(video).toBeInViewport({ ratio: 1 })
  expect((await video.boundingBox())!.height).toBeGreaterThan(100)
})

test('the meeting clock shows local time alongside the borderless elapsed timer', async ({ browser, baseURL }) => {
  const page = await guest(browser, 'Alex', baseURL!)
  await connect(page, 'Create room')
  const localTime = await page.evaluate(() => new Date(2026, 0, 1, 3, 15, 30).getTime())
  await page.clock.setFixedTime(localTime)
  const timer = page.locator('.meeting-timer')
  const hands = timer.locator('.meeting-clock path')
  await expect(timer).toHaveCSS('border-top-width', '0px')
  await expect(timer).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(hands.nth(0)).toHaveAttribute('transform', 'rotate(97.75 12 12)')
  await expect(hands.nth(1)).toHaveAttribute('transform', 'rotate(93 12 12)')
  await expect(hands.nth(2)).toHaveAttribute('transform', 'rotate(180 12 12)')
  const elapsed = await timer.textContent()
  await page.clock.setFixedTime(localTime + 1_000)
  await expect(hands.nth(2)).toHaveAttribute('transform', 'rotate(186 12 12)')
  await expect(timer).toHaveText(/^00:\d{2}$/)
  await expect(timer).not.toHaveText(elapsed!)
})

test('the opt-in stats overlay shows live camera and screen stats without shifting the meeting', async ({ browser, baseURL }) => {
  const statsUrl = new URL(baseURL!)
  statsUrl.searchParams.set('stats', '1')
  const alex = await guest(browser, 'Alex', statsUrl.href, true)
  await connect(alex, 'Create room')
  await expect(alex).toHaveURL(/stats=1/)
  const header = alex.getByRole('banner')
  const stats = header.getByRole('button', { name: 'Connection stats' })
  const count = header.getByRole('heading', { name: '1 participant', exact: true })
  await expect(count).toHaveText('1')
  await expect(count.locator('.lucide-users')).toBeVisible()
  await expect(header).not.toContainText(/call room|live room/i)
  await expect(stats).toHaveAttribute('aria-expanded', 'false')
  await stats.click()
  await expect(alex.getByText('Waiting for a peer.')).toBeVisible()

  await alex.context().grantPermissions(['camera', 'microphone', 'clipboard-read', 'clipboard-write'])
  const copyInvite = header.getByRole('button', { name: 'Copy invite link', exact: true })
  const settingsButton = header.getByRole('button', { name: 'Settings', exact: true })
  await expect(copyInvite.locator('.lucide-mail-open')).toBeVisible()
  await expect(settingsButton.locator('.lucide-settings')).toBeVisible()
  await expect(copyInvite).toHaveText('')
  await expect(settingsButton).toHaveText('')
  for (const icon of [copyInvite, settingsButton]) {
    await expect(icon).toHaveCSS('border-top-width', '0px')
    await expect(icon).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  }
  await copyInvite.click()
  await expect(header.getByRole('status')).toHaveText('Link copied')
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
  const settings = await settingsButton.boundingBox()
  const copyButton = await copyInvite.boundingBox()
  expect((await stats.boundingBox())!.x).toBeLessThan(copyButton!.x)
  expect(copyButton!.x + copyButton!.width).toBeLessThan(settings!.x)
  const panel = alex.getByRole('region', { name: 'Connection stats' })
  const cameras = alex.getByRole('region', { name: 'Participants' })
  const stage = alex.getByRole('region', { name: 'Shared screen' })
  const controls = alex.getByRole('navigation', { name: 'Call controls' })
  const meetingBounds = () => Promise.all([stage, cameras, controls].map(part => part.boundingBox()))
  const openBounds = await meetingBounds()
  expect((await panel.boundingBox())!.width).toBeLessThan((await alex.getByRole('main').boundingBox())!.width / 2)
  await stats.click()
  await expect(peer).toBeHidden()
  expect(await meetingBounds()).toEqual(openBounds)
})

type VideoPressure = { peers: Set<RTCPeerConnection>; samples: number }

test('text sharing reduces its frame-rate target on a constrained path and recovers', async ({ browser, baseURL }) => {
  const presenter = await guest(browser, 'Alex', baseURL!)
  await presenter.evaluate(() => {
    const pressure = { bandwidth: 100_000, peers: new Set<RTCPeerConnection>() }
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
      return constrained as RTCStatsReport
    }
  })
  await connect(presenter, 'Create room')
  await presenter.getByRole('button', { name: 'Settings' }).click()
  await presenter.getByRole('combobox', { name: 'Content priority' }).click()
  await presenter.getByRole('option', { name: /Text clarity/ }).click()
  await presenter.getByRole('button', { name: 'Close settings' }).click()
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await connect(viewer)
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(viewer, 'Shared screen video')
  const screenParameters = () => presenter.evaluate(() => {
    const { screenPressure } = window as Window & {
      screenPressure?: { bandwidth: number; peers: Set<RTCPeerConnection> }
    }
    const sender = [...screenPressure?.peers ?? []].filter(peer => peer.connectionState !== 'closed')
      .flatMap(peer => peer.getSenders()).find(item => ['text', 'detail'].includes(item.track?.contentHint ?? ''))
    const params = sender?.getParameters()
    return { fps: params?.encodings[0]?.maxFramerate, preference: params?.degradationPreference }
  })
  await expect.poll(screenParameters, { timeout: 15_000 }).toEqual({ fps: 2, preference: 'maintain-resolution' })
  await presenter.evaluate(() => {
    const { screenPressure } = window as Window & { screenPressure?: { bandwidth: number } }
    screenPressure!.bandwidth = 8_000_000
  })
  await expect.poll(screenParameters, { timeout: 18_000 }).toEqual({ fps: 30, preference: 'maintain-resolution' })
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
    '': { degradationPreference: 'balanced', scale: 1 },
  })
  expect(configurations.motion.scale).toBeCloseTo(Math.max(1, (configurations.motion.shortSide ?? 0) / 480))
})

test('speaking cues follow each microphone across camera, pin and screen share changes', async ({ browser, baseURL }) => {
  async function useTestMic(page: Page) {
    await page.evaluate(() => {
      const media = navigator.mediaDevices
      const capture = media.getUserMedia.bind(media)
      const share = media.getDisplayMedia.bind(media)
      function makeSignal(audio: AudioContext, volume: number) {
        const oscillator = audio.createOscillator()
        const gain = audio.createGain()
        gain.gain.value = volume
        const output = audio.createMediaStreamDestination()
        oscillator.connect(gain).connect(output)
        oscillator.start()
        return { gain, track: output.stream.getAudioTracks()[0] }
      }
      media.getUserMedia = async constraints => {
        if (!constraints?.audio) return capture(constraints)
        const audio = new AudioContext()
        await audio.resume()
        const mic = makeSignal(audio, 0)
        Object.assign(window, { testMicGain: mic.gain })
        return new MediaStream([mic.track])
      }
      media.getDisplayMedia = async options => {
        const audio = new AudioContext()
        await audio.resume()
        const stream = await share(options)
        stream.addTrack(makeSignal(audio, 0.4).track)
        return stream
      }
    })
  }

  const setMicLevel = (page: Page, volume: number) => page.evaluate(value => {
    const { testMicGain } = window as Window & { testMicGain?: GainNode }
    if (!testMicGain) throw new Error('Test microphone is not active')
    testMicGain.gain.value = value
  }, volume)
  const alex = await guest(browser, 'Alex', baseURL!)
  await useTestMic(alex)
  await connect(alex, 'Create room')
  const bryn = await guest(browser, 'Bryn', alex.url())
  await useTestMic(bryn)
  await connect(bryn)
  await bryn.setViewportSize({ width: 360, height: 680 })

  await expect(micControl(alex)).toHaveAccessibleName('Unmute microphone')
  await micControl(alex).click()
  await micControl(bryn).click()
  const local = alex.getByRole('article', { name: 'Alex' }).getByRole('img', { name: 'Speaking' })
  const remoteTile = bryn.getByRole('article', { name: 'Alex' })
  const remote = remoteTile.getByRole('img', { name: 'Speaking' })
  const other = bryn.getByRole('article', { name: 'Bryn' }).getByRole('img', { name: 'Speaking' })
  await expect(remote).toHaveCount(0)
  await setMicLevel(alex, 0.4)
  await expect(local).toHaveClass(/avatar-speaking/)
  await expect(remote).toHaveClass(/avatar-speaking/)
  await expect(remote).toHaveCSS('animation-name', 'none')
  expect(await remote.evaluate(element => getComputedStyle(element, '::after').animationName)).toBe('speaking-ring')
  await expect(other).toHaveCount(0)

  await setMicLevel(bryn, 0.4)
  await expect(other).toBeVisible()
  await expect(remote).toBeVisible()
  await remoteTile.getByRole('button', { name: 'Pin Alex' }).click()
  await alex.getByRole('button', { name: 'Turn camera on' }).click()
  await expect(remote).toHaveClass('speaking-bars')
  await expect(remote.locator('rect').first()).toHaveCSS('animation-name', 'speaking-bar')

  await bryn.emulateMedia({ reducedMotion: 'reduce' })
  await expect(remote.locator('rect').first()).toHaveCSS('animation-name', 'none')
  await expect(remote).toBeVisible()
  await setMicLevel(bryn, 0)
  await expect(other).toHaveCount(0)
  await alex.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(bryn, 'Shared screen video')
  await expect(remote).toBeVisible()

  await micControl(alex).click()
  await expect(local).toHaveCount(0)
  await expect(remoteTile.getByLabel('Microphone muted')).toBeVisible()
  await expect(remote).toHaveCount(0)
  const sharedAudio = bryn.getByRole('region', { name: 'Shared screen' }).locator('audio')
  await expect.poll(() => sharedAudio.evaluate(element => (element as HTMLAudioElement).paused)).toBe(false)
  await expect(remote).toHaveCount(0)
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
    const getStats = RTCPeerConnection.prototype.getStats
    let lastVideoBytes = 0
    RTCPeerConnection.prototype.getStats = async function (selector) {
      const report = await getStats.call(this, selector)
      const stalled = new Map(report)
      for (const stat of report.values()) {
        if (stat.type !== 'inbound-rtp' || stat.kind !== 'video') continue
        if (recovery.muted) stalled.set(stat.id, { ...stat, bytesReceived: lastVideoBytes })
        else lastVideoBytes = stat.bytesReceived
      }
      return stalled as RTCStatsReport
    }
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
  await expect(reconnecting).toBeVisible({ timeout: 18_000 })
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
      if (new URL(this.url).pathname === '/.ws') Object.assign(window, { signalingSocket: this })
      send.call(this, data)
    }
  })
  await connect(presenter, 'Create room')
  const viewer = await guest(browser, 'Bryn', presenter.url())
  await watchPeers(viewer)
  await connect(viewer)
  await presenter.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(viewer, 'Shared screen video')
  const chat = presenter.getByRole('button', { name: 'Chat', exact: true })
  await chat.click()
  const chatInput = presenter.getByRole('textbox', { name: 'Chat message' })
  await chatInput.fill('Before signaling disconnected')
  await chatInput.press('Enter')
  await chat.click()
  const trackId = await presenter.evaluate(() => (window as Window & { testShare?: MediaStreamTrack }).testShare?.id)
  await presenter.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    const { signalingSocket } = window as Window & { signalingSocket?: WebSocket }
    signalingSocket!.close()
  })
  await expect(micControl(presenter)).toBeDisabled()
  await expect(presenter.getByRole('button', { name: 'Stop sharing' })).toBeEnabled()
  await expect(viewer.getByRole('region', { name: 'Shared screen' })).toHaveCount(0)
  await presenter.evaluate(() => {
    Reflect.deleteProperty(navigator, 'onLine')
    window.dispatchEvent(new Event('online'))
  })
  await expect(micControl(presenter)).toBeEnabled()
  await chat.click()
  await expect(presenter.getByRole('log')).toContainText('Before signaling disconnected')
  await chat.click()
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
  const timer = alex.locator('.meeting-timer')
  await expect(timer).toHaveText(/^\d{2}:\d{2}$/)
  await expect.poll(() => timer.textContent()).not.toBe('00:00')
  await expect(alex.getByRole('navigation', { name: 'Call controls' })).toHaveCSS('backdrop-filter', /blur\(/)
  const ownTile = alex.getByRole('article', { name: 'Alex' })
  const frame = await ownTile.locator('.tile-frame').boundingBox()
  const tile = await ownTile.boundingBox()
  expect(frame!.width).toBeGreaterThanOrEqual(tile!.width - 2)
  const bryn = await guest(browser, 'Bryn', alex.url())
  await connect(bryn)
  const casey = await guest(browser, 'Casey', alex.url())
  await connect(casey)
  const cameras = alex.getByRole('region', { name: 'Participants' }).getByRole('article')
  const controls = alex.getByRole('navigation', { name: 'Call controls' })
  async function expectRoomFits(count: number) {
    await expect(cameras).toHaveCount(count)
    for (const size of [{ width: 1470, height: 828 }, { width: 320, height: 640 }, { width: 700, height: 360 }]) {
      await alex.setViewportSize(size)
      await expect(controls).toBeInViewport({ ratio: 1 })
      for (const camera of await cameras.all()) {
        await expect(camera).toBeInViewport({ ratio: 1 })
        expect((await camera.locator('.tile-frame').boundingBox())!.height).toBeGreaterThan(24)
      }
      const screen = alex.getByRole('region', { name: 'Shared screen' })
      if (await screen.count()) await expect(screen).toBeInViewport({ ratio: 1 })
      const pageSize = await alex.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      }))
      expect(pageSize.width).toBeLessThanOrEqual(size.width)
      expect(pageSize.height).toBeLessThanOrEqual(size.height)
    }
  }
  await expectRoomFits(3)
  const dev = await guest(browser, 'Dev', alex.url())
  const em = await guest(browser, 'Em', alex.url())
  await Promise.all([dev, em].map(page => page.getByRole('button', { name: 'Join room' }).click()))
  await expect(alex.getByRole('heading', { name: '4 participants', exact: true })).toHaveText('4')
  const tileVisuals = await cameras.evaluateAll(articles => articles.map(article => {
    const frame = article.querySelector('.tile-frame')!
    const avatar = article.querySelector('.avatar')!
    return {
      isOff: article.classList.contains('tile-card-off') && frame.classList.contains('tile-off'),
      color: article.getAttribute('data-tile-color'),
      backdrop: getComputedStyle(avatar).backdropFilter,
    }
  }))
  expect(tileVisuals.every(tile => tile.isOff && tile.backdrop.includes('blur('))).toBe(true)
  expect(new Set(tileVisuals.map(tile => tile.color)).size).toBe(4)
  await expectRoomFits(4)
  const pinned = cameras.filter({ has: alex.getByRole('button', { name: 'Pin Bryn' }) })
  await pinned.getByRole('button', { name: 'Pin Bryn' }).click()
  await expectRoomFits(4)
  await pinned.getByRole('button', { name: 'Unpin Bryn' }).click()
  await expect.poll(async () => {
    const full = await Promise.all([dev, em].map(page => page.getByText('This room has four participants.', { exact: false }).count()))
    return full[0] + full[1]
  }).toBe(1)
  const rejected = await dev.getByRole('button', { name: 'Retry join' }).count() ? dev : em
  const joined = rejected === dev ? em : dev
  await expect(micControl(joined)).toBeEnabled()
  for (const page of [alex, bryn, casey, joined]) {
    await expect(page.getByRole('heading', { name: '4 participants', exact: true })).toHaveText('4')
    await expect(page.getByText('Connecting', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Retry connection' })).toHaveCount(0)
  }
  await alex.getByRole('button', { name: 'Share screen', exact: true }).click()
  await hasFrames(alex, 'Shared screen video')
  await expectRoomFits(4)
  await bryn.close()
  await expect(alex.getByRole('heading', { name: '3 participants', exact: true })).toHaveText('3', { timeout: 15_000 })
  await expectRoomFits(3)
  await rejected.getByRole('button', { name: 'Retry join' }).click()
  await expect(alex.getByRole('heading', { name: '4 participants', exact: true })).toHaveText('4')
})
