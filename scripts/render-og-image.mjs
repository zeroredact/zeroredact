// Renders scripts/og-image.html to public/og-image.png at 1200x630.
/* global URL, document, console -- Node script; document is used inside page.evaluate */
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const source = new URL('./og-image.html', import.meta.url)
const output = fileURLToPath(new URL('../public/og-image.png', import.meta.url))
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
await page.goto(source.href)
await page.evaluate(() => document.fonts.ready)
await page.screenshot({ path: output })
await browser.close()
console.log(`Wrote ${output}`)
