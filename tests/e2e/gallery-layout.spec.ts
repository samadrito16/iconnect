import { expect, test } from '@playwright/test'

for (const count of [7, 8, 9, 10, 11, 12]) {
  test(`gallery grid centers partial last row and fits ${count} tiles without scrolling`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/')
    await page.setContent(`
      <!doctype html>
      <html>
        <head><link rel="stylesheet" href="/src/styles.css" /></head>
        <body>
          <div class="app-backdrop">
            <div class="in-call">
              <main class="call group-call many-call">
                <div class="call-main">
                  <div class="call-stage">
                    <section class="call-grid" data-gallery-cols="${count >= 10 ? 4 : 3}" style="--gallery-rows: 3">
                      ${Array.from({ length: count }, (_, i) => `
                        <article class="camera-tile">
                          <div class="tile-frame"></div>
                          <div class="tile-label"><div class="tile-name"><span>User ${i + 1}</span></div></div>
                        </article>
                      `).join('')}
                    </section>
                  </div>
                </div>
              </main>
            </div>
          </div>
        </body>
      </html>
    `)

    const metrics = await page.evaluate(() => {
      const grid = document.querySelector('.call-grid') as HTMLElement
      const tiles = Array.from(document.querySelectorAll('.camera-tile')) as HTMLElement[]
      const gridRect = grid.getBoundingClientRect()
      const rects = tiles.map(tile => {
        const r = tile.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right }
      })
      return {
        scrollHeight: grid.scrollHeight,
        clientHeight: grid.clientHeight,
        gridLeft: gridRect.left,
        gridRight: gridRect.right,
        rects,
      }
    })

    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight + 1)
    const maxY = Math.max(...metrics.rects.map(r => r.y))
    const lastRow = metrics.rects.filter(r => Math.abs(r.y - maxY) < 4)
    const firstLastRow = lastRow[0]
    const lastLastRow = lastRow[lastRow.length - 1]
    const leftMargin = firstLastRow.x - metrics.gridLeft
    const rightMargin = metrics.gridRight - lastLastRow.right
    expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(2)
  })
}
