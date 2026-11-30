import { expect, test, type Page } from '@playwright/test'

// Phone-sized, touch-capable viewport. Runs in both the Chromium and WebKit projects.
test.use({ viewport: { width: 375, height: 700 }, hasTouch: true, isMobile: true })

async function loadSamplePhoto(page: Page) {
  await page.goto('/')
  await page.getByTestId('load-sample-photo').tap()
  await expect(page.getByTestId('redact-canvas')).toBeVisible()
}

const pageOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test.describe('mobile layout and touch', () => {
  test('a zoomed preview scrolls inside its card instead of widening the page', async ({
    page,
  }) => {
    await loadSamplePhoto(page)
    const viewport = page.getByTestId('preview-viewport')
    await page.getByTestId('zoom-200-btn').tap()

    const size = await viewport.evaluate((el) => ({
      box: el.clientWidth,
      content: el.scrollWidth,
    }))
    expect(size.box).toBeLessThan(375)
    expect(size.content).toBeGreaterThan(size.box)
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0)

    await page.getByTestId('scrub-verify-btn').tap()
    await expect(page.getByTestId('after-report-panel')).toBeVisible()
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0)
  })

  test('uses finger-sized controls and touch hints', async ({ page }) => {
    await loadSamplePhoto(page)
    for (const id of [
      'tool-draw-btn',
      'tool-move-btn',
      'zoom-fit-btn',
      'zoom-200-btn',
      'undo-btn',
    ]) {
      const box = (await page.getByTestId(id).boundingBox())!
      expect(box.height, id).toBeGreaterThanOrEqual(44)
      expect(box.width, id).toBeGreaterThanOrEqual(44)
    }
    await expect(page.getByTestId('touch-hints')).toBeVisible()
    await expect(page.getByTestId('pointer-hints')).toBeHidden()
  })

  test('touch draws in Draw mode; Move mode scrolls natively', async ({ page, browserName }) => {
    await loadSamplePhoto(page)
    const canvas = page.getByTestId('redact-canvas')
    const viewport = page.getByTestId('preview-viewport')
    const banner = page.getByTestId('processing-mode-banner')

    // One finger draws (two still pinch-zoom); Move mode hands every gesture to the browser.
    await expect(canvas).toHaveCSS('touch-action', 'pinch-zoom')
    await page.getByTestId('tool-move-btn').tap()
    await expect(canvas).toHaveCSS('touch-action', 'auto')

    // Real touch gestures can only be synthesised through Chromium's DevTools protocol.
    if (browserName !== 'chromium') return
    const cdp = await page.context().newCDPSession(page)
    const touch = (
      type: 'touchStart' | 'touchMove' | 'touchEnd',
      points: Array<{ x: number; y: number }>,
    ) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points })
    const swipe = async (from: { x: number; y: number }, dx: number, dy: number) => {
      const steps = 10
      await touch('touchStart', [from])
      for (let i = 1; i <= steps; i++) {
        await touch('touchMove', [{ x: from.x + (dx * i) / steps, y: from.y + (dy * i) / steps }])
      }
      // Pause briefly before lifting so Chromium doesn't launch a momentum fling that swallows the next tap.
      await page.waitForTimeout(80)
      await touch('touchEnd', [])
    }
    const centre = async () => {
      await viewport.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await page.evaluate(
        () =>
          new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      )
      const box = (await viewport.boundingBox())!
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }

    await page.getByTestId('zoom-200-btn').tap()
    await viewport.evaluate((el) => el.scrollTo(0, 0))
    await swipe(await centre(), -150, 0)
    await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    await expect(banner).toContainText('0 boxes')

    await page.getByTestId('tool-draw-btn').tap()
    await expect(canvas).toHaveCSS('touch-action', 'pinch-zoom')
    await page.getByTestId('zoom-fit-btn').tap()
    const start = await centre()
    await touch('touchStart', [start])
    await touch('touchMove', [{ x: start.x + 80, y: start.y + 50 }])
    await touch('touchEnd', [])
    await expect(banner).toContainText('1 box')
  })
})
