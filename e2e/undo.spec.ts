import { expect, test } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { drawRedactionBox, toFilePayload } from './helpers'

test('undo shows the page it changes instead of removing boxes out of sight', async ({ page }) => {
  const doc = await PDFDocument.create()
  for (let i = 0; i < 3; i++) doc.addPage([300, 300])
  await page.goto('/')
  await page
    .getByTestId('file-input')
    .setInputFiles(toFilePayload('three.pdf', 'application/pdf', new Uint8Array(await doc.save())))

  const canvas = page.getByTestId('redact-canvas')
  const pageLabel = page.getByText(/^Page \d of 3$/)
  const banner = page.getByTestId('processing-mode-banner')
  const next = page.getByTestId('next-page-btn')
  const prev = page.getByTestId('prev-page-btn')

  await drawRedactionBox(page, canvas, [0.1, 0.1], [0.4, 0.3]) // page 1
  await next.click()
  await drawRedactionBox(page, canvas, [0.1, 0.1], [0.4, 0.3]) // page 2
  await prev.click()
  await expect(pageLabel).toHaveText('Page 1 of 3')

  // The last change was on page 2: go there as it is undone.
  await page.getByTestId('undo-btn').click()
  await expect(pageLabel).toHaveText('Page 2 of 3')
  await expect(banner).toContainText('(1 box)')

  // Same through the keyboard, back to page 1.
  await next.click()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(pageLabel).toHaveText('Page 1 of 3')
  await expect(banner).toContainText('0 boxes')

  // Undoing "Clear All" stays put when the current page is one of those restored.
  await drawRedactionBox(page, canvas, [0.1, 0.1], [0.4, 0.3])
  await next.click()
  await next.click()
  await drawRedactionBox(page, canvas, [0.1, 0.1], [0.4, 0.3]) // page 3
  await page.getByTestId('clear-all-btn').click()
  await page.getByTestId('undo-btn').click()
  await expect(pageLabel).toHaveText('Page 3 of 3')
  await expect(banner).toContainText('2 boxes')
})
