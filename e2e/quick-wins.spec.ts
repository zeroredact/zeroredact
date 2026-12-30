import { expect, test } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { createTwoToneDirtyJpeg, drawRedactionBox, toFilePayload } from './helpers'

test.describe('clipboard paste, copy clean image, repeat on all pages, and drag-to-move', () => {
  test('supports Cmd/Ctrl+V paste on window, ignores inputs, shows multi-file error, and copies clean image', async ({
    page,
  }) => {
    await page.goto('/')
    const jpegBytes = await createTwoToneDirtyJpeg(page)

    // Mock navigator.clipboard.write so we can assert the PNG ClipboardItem payload headlessly.
    await page.evaluate(() => {
      const w = window as unknown as { __copiedTypes?: string[][] }
      w.__copiedTypes = []
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          write: async (items: ClipboardItem[]) => {
            w.__copiedTypes!.push(items.flatMap((i) => [...i.types]))
          },
          writeText: async () => {},
        },
      })
    })

    // Paste 2 files -> triggers multi-file error banner.
    await page.evaluate((bytesArr) => {
      const dt = new DataTransfer()
      dt.items.add(new File([new Uint8Array(bytesArr)], 'a.jpg', { type: 'image/jpeg' }))
      dt.items.add(new File([new Uint8Array(bytesArr)], 'b.jpg', { type: 'image/jpeg' }))
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      window.dispatchEvent(ev)
    }, Array.from(jpegBytes))
    await expect(page.getByTestId('error-banner')).toContainText('2 files')

    // Paste 1 image file -> loads into workspace.
    await page.evaluate((bytesArr) => {
      const dt = new DataTransfer()
      dt.items.add(new File([new Uint8Array(bytesArr)], 'pasted.jpg', { type: 'image/jpeg' }))
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      window.dispatchEvent(ev)
    }, Array.from(jpegBytes))
    await expect(page.getByTestId('redact-canvas')).toBeVisible()

    // Pasting while an input is focused must be ignored (must not replace the current file).
    const stemInput = page.getByTestId('output-stem-input')
    await stemInput.focus()
    await stemInput.fill('keep-this-doc')
    await page.evaluate((bytesArr) => {
      const dt = new DataTransfer()
      dt.items.add(new File([new Uint8Array(bytesArr)], 'ignored.jpg', { type: 'image/jpeg' }))
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      document.activeElement?.dispatchEvent(ev)
    }, Array.from(jpegBytes))
    await expect(stemInput).toHaveValue('keep-this-doc')

    // Scrub & verify -> Copy image button appears next to Download and copies PNG.
    await page.getByTestId('scrub-verify-btn').click()
    await expect(page.getByTestId('download-clean-btn')).toBeVisible()
    const copyBtn = page.getByTestId('copy-clean-image-btn')
    await expect(copyBtn).toBeVisible()
    await copyBtn.click()
    await expect(copyBtn).toHaveText('Copied')

    const copiedTypes = await page.evaluate(
      () => (window as unknown as { __copiedTypes: string[][] }).__copiedTypes,
    )
    expect(copiedTypes).toEqual([['image/png']])
  })

  test('repeats selected box on all PDF pages with one undo, and hides Copy image for PDFs', async ({
    page,
  }) => {
    const doc = await PDFDocument.create()
    for (let i = 0; i < 3; i++) doc.addPage([300, 300])

    await page.goto('/')
    await page
      .getByTestId('file-input')
      .setInputFiles(
        toFilePayload('three.pdf', 'application/pdf', new Uint8Array(await doc.save())),
      )

    const canvas = page.getByTestId('redact-canvas')
    await drawRedactionBox(page, canvas, [0.1, 0.1], [0.4, 0.3])
    await expect(page.getByTestId('processing-mode-banner')).toContainText('(1 box)')

    const repeatBtn = page.getByTestId('repeat-all-pages-btn')
    await expect(repeatBtn).toBeVisible()
    await repeatBtn.click()
    await expect(page.getByTestId('processing-mode-banner')).toContainText('(3 boxes)')

    // Clicking again does not duplicate existing matching boxes.
    await repeatBtn.click()
    await expect(page.getByTestId('processing-mode-banner')).toContainText('(3 boxes)')

    // Single Undo removes the cloned boxes from pages 2 & 3 at once.
    await page.getByTestId('undo-btn').click()
    await expect(page.getByTestId('processing-mode-banner')).toContainText('(1 box)')

    // Verify PDF output does not render Copy image button.
    await page.getByTestId('scrub-verify-btn').click()
    await expect(page.getByTestId('download-clean-btn')).toBeVisible()
    await expect(page.getByTestId('copy-clean-image-btn')).toHaveCount(0)
  })

  test('drags a selected box to reposition it, clamps to canvas, cancels on Escape, and undoes in one step', async ({
    page,
  }) => {
    await page.goto('/')
    const jpegBytes = await createTwoToneDirtyJpeg(page)
    await page
      .getByTestId('file-input')
      .setInputFiles(toFilePayload('box.jpg', 'image/jpeg', jpegBytes))

    const canvas = page.getByTestId('redact-canvas')
    await drawRedactionBox(page, canvas, [0.2, 0.2], [0.4, 0.4])

    const moveOverlay = page.getByTestId('selected-box-move')
    await expect(moveOverlay).toBeVisible()

    const before = (await moveOverlay.boundingBox())!
    const startX = before.x + before.width / 2
    const startY = before.y + before.height / 2

    // Drag right and down by (40, 30) px.
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX + 40, startY + 30, { steps: 5 })
    await page.mouse.up()

    const after = (await moveOverlay.boundingBox())!
    expect(after.x).toBeCloseTo(before.x + 40, 0)
    expect(after.y).toBeCloseTo(before.y + 30, 0)
    expect(after.width).toBeCloseTo(before.width, 0)
    expect(after.height).toBeCloseTo(before.height, 0)

    // Drag far outside canvas bounds -> stays clamped inside canvas.
    const canvasRect = (await canvas.boundingBox())!
    await page.mouse.move(after.x + after.width / 2, after.y + after.height / 2)
    await page.mouse.down()
    await page.mouse.move(
      canvasRect.x + canvasRect.width + 200,
      canvasRect.y + canvasRect.height + 200,
      {
        steps: 4,
      },
    )
    await page.mouse.up()

    const clamped = (await moveOverlay.boundingBox())!
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(canvasRect.x + canvasRect.width + 1)
    expect(clamped.y + clamped.height).toBeLessThanOrEqual(canvasRect.y + canvasRect.height + 1)

    // Undo restores previous position, then second undo restores original position.
    await page.getByTestId('undo-btn').click()
    await page.getByRole('button', { name: 'Box 1', exact: true }).click()
    const afterUndo1 = (await moveOverlay.boundingBox())!
    expect(afterUndo1.x).toBeCloseTo(after.x, 0)
    expect(afterUndo1.y).toBeCloseTo(after.y, 0)

    await page.getByTestId('undo-btn').click()
    await page.getByRole('button', { name: 'Box 1', exact: true }).click()
    const afterUndo2 = (await moveOverlay.boundingBox())!
    expect(afterUndo2.x).toBeCloseTo(before.x, 0)
    expect(afterUndo2.y).toBeCloseTo(before.y, 0)

    // Escape mid-drag cancels without committing.
    await page.mouse.move(afterUndo2.x + afterUndo2.width / 2, afterUndo2.y + afterUndo2.height / 2)
    await page.mouse.down()
    await page.mouse.move(
      afterUndo2.x + afterUndo2.width / 2 + 50,
      afterUndo2.y + afterUndo2.height / 2 + 50,
      {
        steps: 3,
      },
    )
    await page.keyboard.press('Escape')
    await page.mouse.up()

    await page.getByRole('button', { name: 'Box 1', exact: true }).click()
    const afterEscape = (await moveOverlay.boundingBox())!
    expect(afterEscape.x).toBeCloseTo(before.x, 0)
    expect(afterEscape.y).toBeCloseTo(before.y, 0)
  })

  test('burns optional watermark on photos, unlocks verified download, and marks output stale on edit', async ({
    page,
  }) => {
    await page.goto('/')
    const jpegBytes = await createTwoToneDirtyJpeg(page)
    await page
      .getByTestId('file-input')
      .setInputFiles(toFilePayload('photo.jpg', 'image/jpeg', jpegBytes))

    const watermarkInput = page.getByTestId('watermark-input')
    await expect(watermarkInput).toBeVisible()
    await watermarkInput.fill('Copy for Landlord X')

    await page.getByTestId('scrub-verify-btn').click()
    await expect(page.getByTestId('after-report-panel')).toBeVisible()
    await expect(page.getByTestId('download-clean-btn')).toBeVisible()

    // Editing watermark marks output stale and hides download until re-verified.
    await watermarkInput.fill('Copy for Landlord Y')
    await expect(page.getByTestId('download-clean-btn')).toHaveCount(0)
    await expect(page.getByText('Settings changed — re-verify to unlock download')).toBeVisible()

    await page.getByTestId('scrub-verify-btn').click()
    await expect(page.getByTestId('download-clean-btn')).toBeVisible()
  })

  test('forces flatten mode on PDFs when watermark is entered, verifies output, and marks stale on edit', async ({
    page,
  }) => {
    const doc = await PDFDocument.create()
    for (let i = 0; i < 3; i++) doc.addPage([300, 300])

    await page.goto('/')
    await page
      .getByTestId('file-input')
      .setInputFiles(
        toFilePayload('clean-three.pdf', 'application/pdf', new Uint8Array(await doc.save())),
      )

    const scrubOnlyBtn = page.getByTestId('mode-scrub-only-btn')
    const banner = page.getByTestId('processing-mode-banner')
    await expect(scrubOnlyBtn).toBeEnabled()
    await expect(banner).toContainText('Mode: Metadata Scrub Only (0 boxes)')

    const watermarkInput = page.getByTestId('watermark-input')
    await watermarkInput.fill('Confidential Copy')

    await expect(scrubOnlyBtn).toBeDisabled()
    await expect(banner).toContainText('Mode: Flatten Pages to Pixels (0 boxes)')

    await page.getByTestId('scrub-verify-btn').click()
    await expect(page.getByTestId('after-report-panel')).toBeVisible()
    await expect(page.getByTestId('download-clean-btn')).toHaveAttribute(
      'download',
      'flattened-document.pdf',
    )

    // Clearing the watermark marks output stale and re-enables Metadata Scrub Only.
    await watermarkInput.fill('')
    await expect(page.getByTestId('download-clean-btn')).toHaveCount(0)
    await expect(scrubOnlyBtn).toBeEnabled()
    await expect(banner).toContainText('Mode: Metadata Scrub Only (0 boxes)')
  })
})
