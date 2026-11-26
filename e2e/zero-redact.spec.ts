import { join } from 'node:path'
import { expect, test, type Page, type Request } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { hasPdfTextLayer, inspectImage, inspectPdf, sha256Hex } from '../src/lib/files'
import {
  PLANTED_PDF_STRINGS,
  createDirtyTestPdf,
  createEncryptedTestPdf,
  createSixPagePdf,
  createTwoToneDirtyJpeg,
  drawRedactionBox,
  readDownloadBytes,
  sampleDecodedImagePixels,
  toFilePayload,
  waitForServiceWorkerControlled,
} from './helpers'

test.use({ viewport: { width: 1440, height: 900 } })

const SCREENSHOT_DIR = process.env.ZERO_REDACT_SCREENSHOT_DIR

interface CspViolationRecord {
  violatedDirective: string
  blockedURI: string
}

declare global {
  interface Window {
    __zeroRedactCspViolations?: CspViolationRecord[]
  }
}

async function installCspViolationTracker(page: Page): Promise<{
  readViolations: () => Promise<CspViolationRecord[]>
  consoleViolations: string[]
}> {
  const consoleViolations: string[] = []
  page.on('console', (msg) => {
    const text = msg.text()
    if (/Content Security Policy/i.test(text)) {
      consoleViolations.push(text)
    }
  })

  await page.addInitScript(() => {
    window.__zeroRedactCspViolations = []
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__zeroRedactCspViolations?.push({
        violatedDirective: event.violatedDirective,
        blockedURI: event.blockedURI,
      })
    })
  })

  return {
    consoleViolations,
    readViolations: async () =>
      page.evaluate(() => window.__zeroRedactCspViolations ?? ([] as CspViolationRecord[])),
  }
}

function isHttpNetworkRequest(req: Request): boolean {
  const url = req.url()
  return (
    url.startsWith('http://') ||
    url.startsWith('https://') ||
    url.startsWith('ws://') ||
    url.startsWith('wss://')
  )
}

test.describe('ZeroRedact Free Edition — E2E, CSP, Offline & Byte-Allowlist Suite', () => {
  test('enforces strict connect-src none CSP, zero external requests ever, and zero post-load network traffic', async ({
    page,
    baseURL,
  }) => {
    const expectedOrigin = new URL(baseURL ?? 'http://localhost:4173').origin
    const cspTracker = await installCspViolationTracker(page)

    const allRequests: string[] = []
    const externalRequests: string[] = []
    const postLoadRequests: string[] = []
    let loadSettled = false

    page.on('request', (req) => {
      if (!isHttpNetworkRequest(req)) return
      const url = req.url()
      allRequests.push(url)
      if (new URL(url).origin !== expectedOrigin) {
        externalRequests.push(url)
      }
      if (loadSettled) {
        postLoadRequests.push(url)
      }
    })

    await page.goto('/')
    await expect(page.getByTestId('zero-upload-badge')).toContainText("connect-src 'none'")
    await waitForServiceWorkerControlled(page)

    // Verify CSP meta tag directives in DOM
    const cspMeta = await page
      .locator('meta[http-equiv="Content-Security-Policy"]')
      .getAttribute('content')
    expect(cspMeta).toContain("default-src 'self'")
    expect(cspMeta).toContain("connect-src 'none'")
    expect(cspMeta).toContain("worker-src 'self'")
    expect(cspMeta).toContain("object-src 'none'")
    expect(cspMeta).toContain("form-action 'none'")

    if (SCREENSHOT_DIR) {
      await expect(page.getByTestId('zero-upload-badge')).toContainText('Offline Cache Ready')
      await page.screenshot({ path: join(SCREENSHOT_DIR, '01-landing-zero-upload.png') })
    }

    // Verify Zero-Upload modal opens and displays active CSP
    await page.getByTestId('verify-zero-upload-btn').click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText("connect-src 'none'")
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(dialog).toHaveCount(0)

    // Prepare synthetic photo before locking the post-load request gate
    const syntheticJpeg = await createTwoToneDirtyJpeg(page)
    await page.waitForLoadState('networkidle')
    loadSettled = true

    // 1. Sample photo load
    await page.getByTestId('load-sample-photo').click()
    await expect(page.getByTestId('before-metadata-panel')).toContainText('37.7749')
    await expect(page.getByTestId('before-metadata-panel')).toContainText('iPhone 16 Pro')

    // 2. Reset, upload synthetic dirty photo, draw box, scrub, and download
    await page.getByTestId('reset-file-btn').click()
    await page
      .getByTestId('file-input')
      .setInputFiles(toFilePayload('evidence.jpg', 'image/jpeg', syntheticJpeg))
    const canvas = page.getByTestId('redact-canvas')
    await drawRedactionBox(page, canvas, [0.1, 0.2], [0.45, 0.8])
    await page.getByTestId('scrub-verify-btn').click()
    await expect(page.getByTestId('after-report-panel')).toBeVisible()

    const downloadPromise = page.waitForEvent('download')
    await page.getByTestId('download-clean-btn').click()
    const download = await downloadPromise
    const downloaded = await readDownloadBytes(download)
    expect(inspectImage(downloaded.bytes, 'image/jpeg')).toEqual({ ok: true })

    expect(allRequests.length).toBeGreaterThan(0)
    expect(externalRequests).toEqual([])
    expect(postLoadRequests).toEqual([])
    expect(await cspTracker.readViolations()).toEqual([])
    expect(cspTracker.consoleViolations).toEqual([])

    // Prove CSP actively blocks an attempted outbound fetch
    const blockedDirective = await page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          document.addEventListener(
            'securitypolicyviolation',
            (e) => resolve(e.violatedDirective),
            { once: true },
          )
          fetch('https://example.com/upload').catch(() => undefined)
        }),
    )
    expect(blockedDirective).toContain('connect-src')
  })

  test('works end-to-end in Airplane / Offline mode after service worker activation and reload', async ({
    page,
    context,
  }) => {
    const cspTracker = await installCspViolationTracker(page)

    await page.goto('/')
    await waitForServiceWorkerControlled(page)
    await expect(page.getByTestId('zero-upload-badge')).toContainText('Offline Cache Ready')

    // Generate dirty PDF fixture before switching context offline
    const dirtyPdf = await createDirtyTestPdf({ pages: 1, embedDirtyJpeg: true })

    // Enable Airplane Mode
    await context.setOffline(true)

    try {
      // Reload entire PWA shell while completely offline
      await page.reload()
      await expect(page.getByTestId('zero-upload-badge')).toContainText('Airplane / Offline Active')
      await expect(page.getByTestId('load-sample-photo')).toBeVisible()

      // Upload, redact, verify, and download a dirty PDF while completely offline
      await page
        .getByTestId('file-input')
        .setInputFiles(toFilePayload('offline-statement.pdf', 'application/pdf', dirtyPdf))

      await expect(page.getByTestId('before-metadata-panel')).toContainText(
        PLANTED_PDF_STRINGS.author,
      )
      const canvas = page.getByTestId('redact-canvas')
      await drawRedactionBox(page, canvas, [0.05, 0.15], [0.75, 0.45])
      await expect(page.getByTestId('processing-mode-banner')).toContainText(
        'Mode: Pixel-Burned Redaction (1 box)',
      )

      await page.getByTestId('scrub-verify-btn').click()
      await expect(page.getByTestId('after-report-panel')).toBeVisible()

      const downloadPromise = page.waitForEvent('download')
      await page.getByTestId('download-clean-btn').click()
      const { fileName, bytes } = await readDownloadBytes(await downloadPromise)

      expect(fileName).toBe('offline-statement-redacted.pdf')
      expect(inspectPdf(bytes)).toEqual({ ok: true })
      expect(hasPdfTextLayer(bytes)).toBe(false)
      expect(await cspTracker.readViolations()).toEqual([])
    } finally {
      await context.setOffline(false)
    }
  })

  test('scrubs photo EXIF/GPS/XMP/COM metadata, supports undo, and burns solid black redaction pixels', async ({
    page,
  }) => {
    const cspTracker = await installCspViolationTracker(page)
    await page.goto('/')

    // Part A: Built-in sample photo surfaces GPS (37.7749) and Camera (iPhone 16 Pro)
    await page.getByTestId('load-sample-photo').click()
    const beforePanel = page.getByTestId('before-metadata-panel')
    await expect(beforePanel).toBeVisible()
    await expect(beforePanel).toContainText('37.7749')
    await expect(beforePanel).toContainText('iPhone 16 Pro')

    if (SCREENSHOT_DIR) {
      const sampleCanvas = page.getByTestId('redact-canvas')
      await drawRedactionBox(page, sampleCanvas, [0.06, 0.36], [0.68, 0.49])
      await drawRedactionBox(page, sampleCanvas, [0.06, 0.52], [0.58, 0.63])
      await expect(page.getByTestId('processing-mode-banner')).toContainText('2 boxes')
      await page.screenshot({ path: join(SCREENSHOT_DIR, '02-dirty-photo-redaction.png') })
    }

    // Part B: Reset and upload synthetic two-tone JPEG with planted EXIF+GPS+XMP+COM
    await page.getByTestId('reset-file-btn').click()
    const dirtyTwoTone = await createTwoToneDirtyJpeg(page)
    expect(inspectImage(dirtyTwoTone, 'image/jpeg')).toMatchObject({
      ok: false,
      reason: 'metadata',
    })

    await page
      .getByTestId('file-input')
      .setInputFiles(toFilePayload('two-tone-gps.jpg', 'image/jpeg', dirtyTwoTone))

    await expect(beforePanel).toContainText('Canon')
    await expect(beforePanel).toContainText('EOS R5')
    await expect(beforePanel).toContainText('Pat Example')
    await expect(beforePanel).toContainText('45.5017')
    await expect(page.getByTestId('processing-mode-banner')).toContainText(
      'Mode: Metadata Scrub Only (0 boxes)',
    )

    const canvas = page.getByTestId('redact-canvas')
    // Draw over the bright gold left half ([0.08..0.42, 0.15..0.85])
    await drawRedactionBox(page, canvas, [0.08, 0.15], [0.42, 0.85])
    await expect(page.getByTestId('processing-mode-banner')).toContainText(
      'Mode: Pixel-Burned Redaction (1 box)',
    )

    // Test Undo and re-draw
    await page.getByTestId('undo-btn').click()
    await expect(page.getByTestId('processing-mode-banner')).toContainText(
      'Mode: Metadata Scrub Only (0 boxes)',
    )
    await drawRedactionBox(page, canvas, [0.08, 0.15], [0.42, 0.85])
    await expect(page.getByTestId('processing-mode-banner')).toContainText(
      'Mode: Pixel-Burned Redaction (1 box)',
    )

    // Scrub, verify report, and download
    await page.getByTestId('scrub-verify-btn').click()
    const afterPanel = page.getByTestId('after-report-panel')
    await expect(afterPanel).toBeVisible()
    await expect(afterPanel).toContainText('Allowlist Byte Check: Verified Clean')
    await expect(afterPanel).toContainText('0 remaining')

    const uiSha256 = (await page.getByTestId('output-sha256').innerText()).trim()
    expect(uiSha256).toMatch(/^[0-9a-f]{64}$/)

    const downloadPromise = page.waitForEvent('download')
    await page.getByTestId('download-clean-btn').click()
    const { fileName, bytes: cleanBytes } = await readDownloadBytes(await downloadPromise)

    expect(fileName).toBe('two-tone-gps-redacted.jpg')
    expect(inspectImage(cleanBytes, 'image/jpeg')).toEqual({ ok: true })
    expect(await sha256Hex(cleanBytes)).toBe(uiSha256)

    const rawLatin1 = Buffer.from(cleanBytes).toString('latin1')
    expect(rawLatin1).not.toContain('Exif')
    expect(rawLatin1).not.toContain('http://ns.adobe.com/xap')
    expect(rawLatin1).not.toContain('Pat Example')
    expect(rawLatin1).not.toContain('Confidential camera note')

    // Decode downloaded JPEG in-page and assert burned black pixels vs intact bright pixels
    const decoded = await sampleDecodedImagePixels(page, cleanBytes, {
      redactedCenter: [0.25, 0.5],
      unredactedGoldLeftEdge: [0.03, 0.5],
      unredactedCyanRightHalf: [0.75, 0.5],
    })

    const [rBlack, gBlack, bBlack] = decoded.samples.redactedCenter!
    expect(rBlack).toBeLessThan(40)
    expect(gBlack).toBeLessThan(40)
    expect(bBlack).toBeLessThan(40)

    const [rGold, gGold, bGold] = decoded.samples.unredactedGoldLeftEdge!
    expect(rGold).toBeGreaterThan(200)
    expect(gGold).toBeGreaterThan(150)
    expect(bGold).toBeLessThan(120)

    const [rCyan, gCyan, bCyan] = decoded.samples.unredactedCyanRightHalf!
    expect(rCyan).toBeLessThan(120)
    expect(gCyan).toBeGreaterThan(150)
    expect(bCyan).toBeGreaterThan(200)

    expect(await cspTracker.readViolations()).toEqual([])
  })

  test('PDF scrub-only preserves vector text while stripping all metadata & embedded JPEG EXIF; redacted PDF flattens pages with zero font/text layer', async ({
    page,
  }) => {
    const cspTracker = await installCspViolationTracker(page)
    await page.goto('/')

    // 1. Scrub-only (0 boxes) on dirty 2-page PDF with /Author, XMP, /URI, JS, and embedded EXIF+GPS JPEG
    const dirtyPdf = await createDirtyTestPdf({ pages: 2, embedDirtyJpeg: true })
    expect(inspectPdf(dirtyPdf).ok).toBe(false)

    await page
      .getByTestId('file-input')
      .setInputFiles(toFilePayload('dirty-contract.pdf', 'application/pdf', dirtyPdf))

    const beforePanel = page.getByTestId('before-metadata-panel')
    await expect(beforePanel).toBeVisible()
    await expect(beforePanel).toContainText(PLANTED_PDF_STRINGS.author)
    await expect(beforePanel).toContainText(PLANTED_PDF_STRINGS.uri)
    await expect(beforePanel).toContainText('Embedded JPEGs w/ EXIF: 1')
    await expect(beforePanel).toContainText('Embedded JPEG #1')
    await expect(beforePanel).toContainText('Present (selectable)')

    await expect(page.getByTestId('processing-mode-banner')).toContainText(
      'Mode: Metadata Scrub Only (0 boxes)',
    )
    await page.getByTestId('scrub-verify-btn').click()

    const afterPanel = page.getByTestId('after-report-panel')
    await expect(afterPanel).toBeVisible()
    await expect(afterPanel).toContainText('Allowlist Byte Check: Verified Clean')
    await expect(afterPanel).toContainText('Preserved (vector text, 0 redaction boxes)')

    const scrubDownloadPromise = page.waitForEvent('download')
    await page.getByTestId('download-clean-btn').click()
    const scrubbed = await readDownloadBytes(await scrubDownloadPromise)

    expect(scrubbed.fileName).toBe('dirty-contract-clean.pdf')
    expect(inspectPdf(scrubbed.bytes)).toEqual({ ok: true })
    // Vector font/text layer MUST be preserved in scrub-only mode
    expect(hasPdfTextLayer(scrubbed.bytes)).toBe(true)
    const scrubbedLatin1 = Buffer.from(scrubbed.bytes).toString('latin1')
    expect(scrubbedLatin1).toMatch(/\/BaseFont|\/Font/)
    for (const secret of Object.values(PLANTED_PDF_STRINGS)) {
      expect(scrubbedLatin1).not.toContain(secret)
    }
    expect(scrubbedLatin1).not.toContain('Exif')

    // 2. Redacted (>= 1 box) on built-in 2-page sample PDF: page navigation + total text-layer destruction
    await page.getByTestId('reset-file-btn').click()
    await page.getByTestId('load-sample-pdf').click()

    await expect(page.getByText('Page 1 of 2')).toBeVisible()
    const canvas = page.getByTestId('redact-canvas')
    await drawRedactionBox(page, canvas, [0.06, 0.28], [0.65, 0.42])

    // Navigate to Page 2 and back to Page 1
    await page.getByTestId('next-page-btn').click()
    await expect(page.getByText('Page 2 of 2')).toBeVisible()
    await drawRedactionBox(page, canvas, [0.06, 0.3], [0.62, 0.44])

    await page.getByTestId('prev-page-btn').click()
    await expect(page.getByText('Page 1 of 2')).toBeVisible()
    await expect(page.getByTestId('processing-mode-banner')).toContainText(
      'Mode: Pixel-Burned Redaction (2 boxes)',
    )

    await page.getByTestId('scrub-verify-btn').click()
    await expect(afterPanel).toBeVisible()
    await expect(afterPanel).toContainText('Removed (all pages flattened to pixels)')
    const redactedSha = (await page.getByTestId('output-sha256').innerText()).trim()
    expect(redactedSha).toMatch(/^[0-9a-f]{64}$/)

    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: join(SCREENSHOT_DIR, '03-pdf-verified-privacy-proof.png') })
    }

    const redactDownloadPromise = page.waitForEvent('download')
    await page.getByTestId('download-clean-btn').click()
    const redacted = await readDownloadBytes(await redactDownloadPromise)

    expect(redacted.fileName).toBe('sample-statement-dirty-redacted.pdf')
    expect(inspectPdf(redacted.bytes)).toEqual({ ok: true })
    expect(await sha256Hex(redacted.bytes)).toBe(redactedSha)

    const loadedRedactedDoc = await PDFDocument.load(redacted.bytes, { updateMetadata: false })
    expect(loadedRedactedDoc.getPageCount()).toBe(2)

    // Raw latin1 bytes MUST contain zero /BaseFont and zero /Type /Font
    const redactedLatin1 = Buffer.from(redacted.bytes).toString('latin1')
    expect(redactedLatin1).not.toContain('/BaseFont')
    expect(redactedLatin1).not.toContain('/Type /Font')
    expect(hasPdfTextLayer(redacted.bytes)).toBe(false)

    expect(await cspTracker.readViolations()).toEqual([])
  })

  test('enforces Free-tier guardrails for >5-page PDFs, encrypted PDFs, multi-file drops, and invalid files', async ({
    page,
  }) => {
    const cspTracker = await installCspViolationTracker(page)
    await page.goto('/')

    const fileInput = page.getByTestId('file-input')
    const errorBanner = page.getByTestId('error-banner')

    // 1. 6-page PDF (> 5-page Free limit)
    const sixPagePdf = await createSixPagePdf()
    await fileInput.setInputFiles(toFilePayload('six-pages.pdf', 'application/pdf', sixPagePdf))
    await expect(errorBanner).toBeVisible()
    await expect(errorBanner).toContainText('6 pages')
    await expect(errorBanner).toContainText('up to 5 pages')
    await expect(page.getByTestId('redact-canvas')).toHaveCount(0)

    // 2. Encrypted PDF
    const encryptedPdf = await createEncryptedTestPdf()
    await fileInput.setInputFiles(toFilePayload('locked.pdf', 'application/pdf', encryptedPdf))
    await expect(errorBanner).toBeVisible()
    await expect(errorBanner).toContainText('Encrypted or password-protected PDFs')
    await expect(page.getByTestId('redact-canvas')).toHaveCount(0)

    // 3. Multi-file selection (2 files)
    const onePagePdf = await createDirtyTestPdf({ pages: 1, embedDirtyJpeg: false })
    await fileInput.setInputFiles([
      toFilePayload('doc-a.pdf', 'application/pdf', onePagePdf),
      toFilePayload('doc-b.pdf', 'application/pdf', onePagePdf),
    ])
    await expect(errorBanner).toBeVisible()
    await expect(errorBanner).toContainText('2 files')
    await expect(errorBanner).toContainText('1 file at a time')
    await expect(page.getByTestId('redact-canvas')).toHaveCount(0)

    // 4. Unsupported magic bytes disguised with .pdf extension
    await fileInput.setInputFiles(
      toFilePayload('fake.pdf', 'application/pdf', new TextEncoder().encode('plain text notes')),
    )
    await expect(errorBanner).toBeVisible()
    await expect(errorBanner).toContainText('Unsupported file format')

    expect(await cspTracker.readViolations()).toEqual([])
  })
})
