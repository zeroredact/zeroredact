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
