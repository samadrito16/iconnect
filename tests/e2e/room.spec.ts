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
  await late.getByRole('button', { name: 'Expand shared screen' }).click()
  await expect(late.getByRole('button', { name: 'Restore layout' })).toBeVisible()
  await late.getByRole('button', { name: 'Restore layout' }).click()
  await presenter.getByRole('button', { name: 'Turn camera off' }).click()
  await expect(viewer.locator(`video[aria-label="${presenterName} camera"]`)).toHaveCount(0)
  await hasFrames(viewer, 'Shared screen video')
  await presenter.evaluate(() => {
    const track = (window as Window & { testShare?: MediaStreamTrack }).testShare!
    track.stop()
    track.dispatchEvent(new Event('ended'))
  })
  await expect(late.getByRole('region', { name: 'Shared screen' })).toHaveCount(0)
  await expect(viewer.getByRole('button', { name: 'Share screen' })).toBeEnabled()
  await viewer.getByRole('button', { name: 'Share screen' }).click()
  await hasFrames(late, 'Shared screen video')
  await viewer.getByRole('button', { name: 'Stop sharing' }).click()
  await expect(late.getByRole('region', { name: 'Shared screen' })).toHaveCount(0)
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
