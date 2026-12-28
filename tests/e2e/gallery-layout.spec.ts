import { expect, test, type Page } from '@playwright/test'

function galleryDims(count: number, minCols = 2) {
  const cols = count >= 10 ? 4 : count >= 5 ? 3 : Math.max(minCols, Math.min(2, count))
  return { cols, rows: Math.ceil(count / cols) }
}

function tileMarkup(count: number, prefix = 'User') {
  return Array.from({ length: count }, (_, i) => `
    <article class="camera-tile">
      <div class="tile-frame"></div>
      <div class="tile-label"><div class="tile-name"><span>${prefix} ${i + 1}</span></div></div>
    </article>
  `).join('')
}

async function renderLayout(
  page: Page,
  { count, chatOpen, split, spotlight }: {
    count: number
    chatOpen?: boolean
    split?: { on: number; off: number }
    spotlight?: boolean
  },
) {
  const classes = ['call']
  if (count >= 3) classes.push('group-call')
  if (count >= 5) classes.push('many-call')
  if (chatOpen) classes.push('chat-open')

  let stageHtml = ''
  if (spotlight) {
    const offCount = count - 1
    const cols = offCount >= 5 ? 2 : 1
    const rows = Math.ceil(offCount / cols)
    stageHtml = `
      <div class="call-stage presenting camera-spotlight">
        <div class="spotlight-stage">
          <article class="camera-tile">
            <div class="tile-frame"></div>
            <div class="tile-label"><div class="tile-name"><span>User 1</span></div></div>
          </article>
        </div>
        <section class="call-grid" data-spotlight-cols="${cols}" style="--spotlight-rows: ${rows}">
          ${tileMarkup(offCount, 'Off')}
        </section>
      </div>
    `
  } else if (split) {
    const onDims = galleryDims(split.on)
    const offDims = galleryDims(split.off, 2)
    stageHtml = `
      <div class="call-stage">
        <section class="call-grid split-camera-grid" style="--split-cols: ${Math.max(onDims.cols, offDims.cols)}; --split-rows: ${onDims.rows + offDims.rows}; --split-on-rows: ${onDims.rows}; --split-off-rows: ${offDims.rows}">
          <div class="camera-group-grid camera-on-group" data-gallery-cols="${onDims.cols}" style="--gallery-rows: ${onDims.rows}">
            ${tileMarkup(split.on, 'On')}
          </div>
          <div class="camera-group-grid camera-off-group" data-gallery-cols="${offDims.cols}" style="--gallery-rows: ${offDims.rows}">
            ${tileMarkup(split.off, 'Off')}
          </div>
        </section>
      </div>
    `
  } else {
    const dims = galleryDims(count)
    stageHtml = `
      <div class="call-stage">
        <section class="call-grid" data-gallery-cols="${dims.cols}" style="--gallery-rows: ${dims.rows}">
          ${tileMarkup(count)}
        </section>
      </div>
    `
  }

  await page.setContent(`
    <!doctype html>
    <html>
      <head><link rel="stylesheet" href="/src/styles.css" /></head>
      <body>
        <div class="app-backdrop">
          <div class="in-call">
            <header class="site-header call-header">
              <div class="call-heading"><h1 class="room-count">${count}</h1></div>
            </header>
            <main class="${classes.join(' ')}">
              <div class="call-main">
                ${stageHtml}
                <nav class="call-controls">
                  ${Array.from({ length: 5 }, (_, i) => `<button class="call-control">Btn ${i + 1}</button>`).join('')}
                </nav>
              </div>
              ${chatOpen ? '<dialog open class="chat-panel"><header class="chat-header"><h2>Chat</h2></header><div class="chat-feed"></div><form class="chat-composer"></form></dialog>' : ''}
            </main>
          </div>
        </div>
      </body>
    </html>
  `)
}

async function expectNoScrollAndVisible(page: Page, viewportHeight: number) {
  const metrics = await page.evaluate(() => {
    const stage = document.querySelector('.call-stage') as HTMLElement
    const grid = document.querySelector('.call-grid') as HTMLElement
    const tiles = Array.from(document.querySelectorAll('.camera-tile')) as HTMLElement[]
    const stageRect = stage.getBoundingClientRect()
    const gridRect = grid.getBoundingClientRect()
    const rects = tiles.map(tile => {
      const r = tile.getBoundingClientRect()
      const frame = tile.querySelector('.tile-frame')!.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right, frameHeight: frame.height }
    })
    return {
      docScrollHeight: document.documentElement.scrollHeight,
      gridScrollHeight: grid.scrollHeight,
      gridClientHeight: grid.clientHeight,
      stageTop: stageRect.top,
      stageBottom: stageRect.bottom,
      gridLeft: gridRect.left,
      gridRight: gridRect.right,
      rects,
    }
  })

  expect(metrics.docScrollHeight).toBeLessThanOrEqual(viewportHeight + 1)
  expect(metrics.gridScrollHeight).toBeLessThanOrEqual(metrics.gridClientHeight + 1)
  for (const rect of metrics.rects) {
    expect(rect.y).toBeGreaterThanOrEqual(metrics.stageTop - 1)
    expect(rect.bottom).toBeLessThanOrEqual(metrics.stageBottom + 1)
    expect(rect.frameHeight).toBeGreaterThan(24)
  }
  return metrics
}

for (const count of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
  test(`gallery fits ${count} tiles without scrolling when chat is closed`, async ({ page }) => {
    await page.goto('/')
    for (const size of [{ width: 1470, height: 828 }, { width: 1280, height: 720 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(size)
      await renderLayout(page, { count, chatOpen: false })
      const metrics = await expectNoScrollAndVisible(page, size.height)
      const maxY = Math.max(...metrics.rects.map(r => r.y))
      const lastRow = metrics.rects.filter(r => Math.abs(r.y - maxY) < 4)
      const leftMargin = lastRow[0].x - metrics.gridLeft
      const rightMargin = metrics.gridRight - lastRow[lastRow.length - 1].right
      expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(2)
    }
  })
}

for (const count of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
  test(`gallery fits ${count} tiles without scrolling when chat is open`, async ({ page }) => {
    await page.goto('/')
    for (const size of [{ width: 1470, height: 828 }, { width: 1280, height: 720 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(size)
      await renderLayout(page, { count, chatOpen: true })
      const metrics = await expectNoScrollAndVisible(page, size.height)
      const maxY = Math.max(...metrics.rects.map(r => r.y))
      const lastRow = metrics.rects.filter(r => Math.abs(r.y - maxY) < 4)
      const leftMargin = lastRow[0].x - metrics.gridLeft
      const rightMargin = metrics.gridRight - lastRow[lastRow.length - 1].right
      expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(2)
    }
  })
}

for (const scenario of [
  { name: '3 participants split (2 on, 1 off), chat closed', count: 3, split: { on: 2, off: 1 }, chatOpen: false },
  { name: '9 participants split (4 on, 5 off), chat open', count: 9, split: { on: 4, off: 5 }, chatOpen: true },
  { name: '12 participants split (6 on, 6 off), chat closed', count: 12, split: { on: 6, off: 6 }, chatOpen: false },
  { name: '12 participants split (2 on, 10 off), chat closed', count: 12, split: { on: 2, off: 10 }, chatOpen: false },
  { name: '3 participants spotlight (1 on, 2 off), chat closed', count: 3, spotlight: true, chatOpen: false },
  { name: '9 participants spotlight (1 on, 8 off), chat open', count: 9, spotlight: true, chatOpen: true },
  { name: '12 participants spotlight (1 on, 11 off), chat closed', count: 12, spotlight: true, chatOpen: false },
]) {
  test(`mixed camera layout fits: ${scenario.name}`, async ({ page }) => {
    await page.goto('/')
    await page.setViewportSize({ width: 1280, height: 720 })
    await renderLayout(page, scenario)
    await expectNoScrollAndVisible(page, 720)
  })
}
