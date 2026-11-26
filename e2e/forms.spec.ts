import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'

// Fixtures: a one-page filled form (author "FORM_AUTHOR_SECRET"), plain and encrypted with qpdf.
// The `owner-*` files open without a password; `needs-password.pdf` does not.
const fixture = (name: string) => `e2e/fixtures/${name}.pdf`

async function load(page: Page, name: string) {
  await page.goto('/')
  await page.getByTestId('file-input').setInputFiles(fixture(name))
}

/** Dark pixels inside the filled field on the preview: zero means the answer is not drawn. */
const inkInField = (page: Page) =>
  page.getByTestId('redact-canvas').evaluate((el) => {
    const canvas = el as HTMLCanvasElement
    const { width: w, height: h } = canvas
    if (!w || !h) return 0
    const data = canvas.getContext('2d')!.getImageData(w * 0.08, h * 0.39, w * 0.6, h * 0.09).data
    let dark = 0
    for (let i = 0; i < data.length; i += 4) if (data[i]! < 100) dark++
    return dark
  })

async function flattenAndReload(page: Page) {
  await page.getByTestId('scrub-verify-btn').click()
  const download = page.waitForEvent('download')
  await page.getByTestId('download-clean-btn').click()
  const bytes = await readFile(await (await download).path())
  await page.getByTestId('reset-file-btn').click()
  await page
    .getByTestId('file-input')
    .setInputFiles({ name: 'out.pdf', mimeType: 'application/pdf', buffer: bytes })
  return bytes.toString('latin1')
}

test.describe('fillable and encrypted PDFs', () => {
  for (const name of ['plain-form', 'owner-aes128', 'owner-aes256']) {
    test(`${name}: flatten only, and the filled answer survives`, async ({ page }) => {
      await load(page, name)
      await expect(page.getByTestId('mode-scrub-only-btn')).toBeDisabled()
      await expect(page.getByTestId('processing-mode-banner')).toContainText('Flatten')
      await expect.poll(() => inkInField(page)).toBeGreaterThan(50)

      const output = await flattenAndReload(page)
      expect(output).not.toContain('/Encrypt')
      expect(output).not.toContain('FORM_AUTHOR_SECRET')
      expect(output).not.toContain('/AcroForm')
      await expect.poll(() => inkInField(page)).toBeGreaterThan(50)
    })
  }

  test('a PDF that needs a password to open is rejected', async ({ page }) => {
    await load(page, 'needs-password')
    await expect(page.getByRole('alert')).toContainText('needs a password')
    await expect(page.getByTestId('redact-canvas')).toHaveCount(0)
  })
})
