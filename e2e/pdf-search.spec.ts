import { expect, test } from '@playwright/test'
import { hasPdfTextLayer, inspectPdf } from '@zeroredact/core/verify'
import { readDownloadBytes } from './helpers'

test.describe('local PDF text search and one-click match boxing', () => {
  test('finds matches across PDF pages, highlights them, boxes all in one undoable step, and exports a text-free PDF', async ({
    page,
  }) => {
    await page.goto('/')
    await page.getByTestId('load-sample-pdf').click()
    await expect(page.getByTestId('redact-canvas')).toBeVisible()

    const searchInput = page.getByTestId('pdf-search-input')
    await expect(searchInput).toBeVisible()

    // Search for an account number appearing on both pages (2 on page 1, 1 on page 2).
    await searchInput.fill('4491-8820-3917')

    const summary = page.getByTestId('pdf-search-summary')
    await expect(summary).toHaveText('3 matches on 2 pages')
    await expect(page.getByTestId('pdf-search-highlight')).toHaveCount(2)

    // Box all 3 matches in one click.
    const boxAllBtn = page.getByTestId('pdf-search-box-all-btn')
    await expect(boxAllBtn).toHaveText('Box 3 matches')
    await boxAllBtn.click()

    await expect(page.getByTestId('processing-mode-banner')).toContainText('3 boxes')
    await expect(page.getByTestId('pdf-search-box-all-btn')).toHaveCount(0)
    await expect(page.getByTestId('pdf-search-all-boxed')).toHaveText('All boxed')
    await expect(page.getByTestId('pdf-search-highlight')).toHaveCount(0)

    // Single Undo removes all 3 boxes across both pages.
    await page.getByTestId('undo-btn').click()
    await expect(page.getByTestId('processing-mode-banner')).toContainText('0 boxes')
    await expect(page.getByTestId('pdf-search-box-all-btn')).toHaveText('Box 3 matches')
    await expect(page.getByTestId('pdf-search-highlight')).toHaveCount(2)

    // Jumping to page 2 and searching for page-1-only text lets Enter jump to page 1.
    await page.getByTestId('next-page-btn').click()
    await expect(page.getByText('Page 2 of 2')).toBeVisible()
    await searchInput.fill('Jane Sample')
    await expect(summary).toHaveText('1 match on 1 page')
    await expect(page.getByTestId('pdf-search-jump-btn')).toBeVisible()
    await searchInput.press('Enter')
    await expect(page.getByText('Page 1 of 2')).toBeVisible()
    await expect(page.getByTestId('pdf-search-highlight')).toHaveCount(1)

    // Clear button resets query and highlights; re-search and box for clean export.
    await page.getByTestId('pdf-search-clear-btn').click()
    await expect(searchInput).toHaveValue('')
    await expect(page.getByTestId('pdf-search-highlight')).toHaveCount(0)

    await searchInput.fill('Jane Sample')
    await page.getByTestId('pdf-search-box-all-btn').click()
    await expect(page.getByTestId('processing-mode-banner')).toContainText('(1 box)')

    await page.getByTestId('scrub-verify-btn').click()
    await expect(page.getByTestId('after-report-panel')).toBeVisible()

    const downloadPromise = page.waitForEvent('download')
    await page.getByTestId('download-clean-btn').click()
    const downloaded = await readDownloadBytes(await downloadPromise)

    expect(downloaded.fileName).toBe('redacted-document.pdf')
    expect(inspectPdf(downloaded.bytes)).toEqual({ ok: true })
    expect(hasPdfTextLayer(downloaded.bytes)).toBe(false)
  })

  test('does not render the PDF text search bar for photos', async ({ page }) => {
    await page.goto('/')
    await page.getByTestId('load-sample-photo').click()
    await expect(page.getByTestId('redact-canvas')).toBeVisible()
    await expect(page.getByTestId('pdf-search-input')).toHaveCount(0)
  })
})
