import { expect, test } from '@playwright/test'

test('link previews point at the live domain and a real 1200x630 image', async ({
  page,
  request,
}) => {
  await page.goto('/')
  const meta = (selector: string) => page.locator(selector).getAttribute('content')

  expect(await meta('meta[property="og:url"]')).toBe('https://zeroredact.com/')
  expect(await meta('meta[name="twitter:card"]')).toBe('summary_large_image')
  expect(await meta('meta[property="og:title"]')).toContain('ZeroRedact')
  expect(await meta('meta[property="og:image"]')).toBe('https://zeroredact.com/og-image.png')

  const image = await request.get('/og-image.png')
  expect(image.status()).toBe(200)
  expect(image.headers()['content-type']).toBe('image/png')
  const png = await image.body()
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630])

  // Only crawlers need it, so it is not part of the offline download.
  const sw = await (await request.get('/sw.js')).text()
  expect(sw).toContain('__PRECACHE_MANIFEST__')
  expect(sw).not.toContain('og-image.png')
})

test('agents and crawlers get real text without running JavaScript', async ({ request }) => {
  // Most AI fetchers read the raw HTML, so the body must describe the app before React runs.
  const html = await (await request.get('/')).text()
  const body = html.slice(html.indexOf('<body'))
  expect(body).toContain('black out PDFs and photos without uploading them')
  expect(body).toContain("connect-src 'none'")
  // Page-to-text fetchers drop <head>, so the pointer to llms.txt has to be a visible link.
  expect(body).toMatch(/<a [^>]*href="\/llms\.txt"/)
  expect(body).toContain('https://github.com/zeroredact/zeroredact')
  expect(body).toContain('AGPL')

  const jsonLd = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)
  expect(jsonLd).not.toBeNull()
  const data = JSON.parse(jsonLd?.[1] ?? 'null')
  expect(data['@type']).toBe('WebApplication')
  expect(data.url).toBe('https://zeroredact.com/')
  expect(data.license).toContain('agpl-3.0')
  expect(data.sameAs).toBe('https://github.com/zeroredact/zeroredact')

  const files: Array<[string, string, string]> = [
    ['/llms.txt', 'text/plain', '# ZeroRedact'],
    ['/llms.txt', 'text/plain', 'https://github.com/zeroredact/zeroredact'],
    ['/llms.txt', 'text/plain', 'AGPL'],
    ['/robots.txt', 'text/plain', 'Sitemap: https://zeroredact.com/sitemap.xml'],
    ['/sitemap.xml', 'xml', '<loc>https://zeroredact.com/</loc>'],
  ]
  const sw = await (await request.get('/sw.js')).text()
  for (const [path, type, text] of files) {
    const response = await request.get(path)
    expect(response.status(), path).toBe(200)
    expect(response.headers()['content-type'], path).toContain(type)
    expect(await response.text(), path).toContain(text)
    expect(sw, path).not.toContain(`"${path}"`)
  }
})

test('the app replaces the static summary once it loads', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('load-sample-photo')).toBeVisible()
  await expect(page.getByText('black out PDFs and photos without uploading them')).toHaveCount(0)
})

test('static summary stays hidden on initial paint to prevent flash, then reveals without JS', async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false })
  try {
    const page = await context.newPage()
    await page.goto('/')

    const fallback = page.locator('main.static-fallback')
    await expect(fallback).toBeAttached()
    await expect(fallback).toHaveCSS('opacity', '0')
    await expect(fallback).toHaveCSS('visibility', 'hidden')

    // After the reveal delay, no-JS visitors can still read the fallback summary.
    await expect(fallback).toHaveCSS('opacity', '1', { timeout: 4000 })
    await expect(fallback).toHaveCSS('visibility', 'visible')
  } finally {
    await context.close()
  }
})

test('landing FAQ toggles via keyboard and click and hides once a file is loaded', async ({
  page,
}) => {
  await page.goto('/')
  const faq = page.getByTestId('landing-faq')
  await expect(faq).toBeVisible()

  const firstSummary = faq.locator('summary').first()
  const firstAnswer = faq.locator('details > p').first()
  await expect(firstAnswer).toBeHidden()

  // Toggle open with keyboard Enter, then close with click.
  await firstSummary.focus()
  await firstSummary.press('Enter')
  await expect(firstAnswer).toBeVisible()
  await expect(firstAnswer).toContainText('image-only PDF')

  await firstSummary.click()
  await expect(firstAnswer).toBeHidden()

  // Disappears once a file is loaded into the workspace.
  await page.getByTestId('load-sample-photo').click()
  await expect(page.getByTestId('redact-canvas')).toBeVisible()
  await expect(faq).toHaveCount(0)
})
