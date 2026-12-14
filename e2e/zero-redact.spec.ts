import { join } from 'node:path'
import { expect, test, type Page, type Request, type Response } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { hasPdfTextLayer, inspectImage, inspectPdf, sha256Hex } from '@zeroredact/core/verify'
import {
  PLANTED_PDF_STRINGS,
  createDirtyTestPdf,
  createEncryptedTestPdf,
  createHiddenLayerAndCroppedPdf,
  createOversizedDimensionPng,
  createOverLimitPagePdf,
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

test.describe('ZeroRedact — E2E, Worker HTTP CSP, Offline & Security Suite', () => {
  test('serves HTTP CSP on page AND pdf.js worker (blocking worker fetch), isolates /sw.js CSP, and emits zero post-load traffic', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL ?? 'http://localhost:4173').origin
    const cspTracker = await installCspViolationTracker(page)

    const allRequests: string[] = []
    const externalRequests: string[] = []
    const postLoadServerResponses: string[] = []
    const cspByPath = new Map<string, string>()
    let loadSettled = false

    page.on('request', (req) => {
      if (!isHttpNetworkRequest(req)) return
      const url = req.url()
      allRequests.push(url)
      if (new URL(url).origin !== origin) {
        externalRequests.push(url)
      }
    })

    page.on('response', (res: Response) => {
      const url = new URL(res.url())
      if (url.origin === origin) {
        const csp = res.headers()['content-security-policy']
        if (csp) cspByPath.set(url.pathname, csp)
      }
      if (loadSettled && isHttpNetworkRequest(res.request()) && !res.fromServiceWorker()) {
        const req = res.request()
        const isStaticPdfWorkerChunk =
          req.method() === 'GET' &&
          url.origin === origin &&
          url.search === '' &&
          req.postData() === null &&
          /^\/assets\/pdf\.worker\.min-[A-Za-z0-9_-]+\.mjs$/.test(url.pathname)
        if (!isStaticPdfWorkerChunk) {
          postLoadServerResponses.push(res.url())
        }
      }
    })

    await page.goto('/')
    await expect(page.getByTestId('zero-upload-badge')).toContainText('Files stay on your device')
    await waitForServiceWorkerControlled(page)
    await expect(page.getByTestId('zero-upload-badge')).toContainText('Ready offline')

    // 1. Verify HTTP Content-Security-Policy headers on `/` and `/sw.js`
    expect(cspByPath.get('/')).toContain("connect-src 'none'")
    expect(cspByPath.get('/')).toContain("frame-ancestors 'none'")
    const swHeaderRes = await page.request.get(`${origin}/sw.js`)
    expect(swHeaderRes.headers()['content-security-policy']).toBe(
      "default-src 'none'; script-src 'self'; connect-src 'self'",
    )
    expect(swHeaderRes.headers()['cache-control']).toBe('no-cache')

    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: join(SCREENSHOT_DIR, '01-landing-zero-upload.png') })
    }

    // Verify modal discloses HTTP CSP, /sw.js CSP, and WebRTC/navigation boundaries honestly
    await page.getByTestId('zero-upload-badge').click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText("connect-src 'none'")
    await expect(dialog).toContainText('WebRTC')
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(dialog).toHaveCount(0)

    const syntheticJpeg = await createTwoToneDirtyJpeg(page)
    await page.waitForLoadState('networkidle')
    loadSettled = true

    // 2. Load sample PDF -> spawns & retains the dedicated `pdf.worker.min-*.mjs` Web Worker!
    await page.getByTestId('load-sample-pdf').click()
    await expect(page.getByTestId('redact-canvas')).toBeVisible()
    const pdfWorker = page.workers().find((w) => w.url().includes('pdf.worker'))
    expect(pdfWorker).toBeDefined()
    if (!pdfWorker) throw new Error('Expected active pdf.js worker')

    // Verify the worker script response had HTTP CSP `connect-src 'none'`
    const workerPath = new URL(pdfWorker.url()).pathname
    const workerHeaderFetch = await page.request.get(`${origin}${workerPath}`)
    expect(workerHeaderFetch.headers()['content-security-policy']).toContain("connect-src 'none'")

    // CRITICAL: Attempt `fetch()` INSIDE the live `pdf.js` dedicated Web Worker!
    // Under `<meta>`-only CSP this reached the server; with HTTP CSP on the worker script it MUST fail
    // in the worker before any network packet leaves!
    const workerFetchBlocked = await pdfWorker.evaluate(async (targetOrigin) => {
      try {
        await fetch(`${targetOrigin}/manifest.webmanifest?worker-probe=1`)
        return false
      } catch {
        return true
      }
    }, origin)
    expect(workerFetchBlocked).toBe(true)
    expect(allRequests.some((u) => u.includes('worker-probe=1'))).toBe(false)

    // 3. Reset, upload dirty photo, draw box, scrub, and download with 0 post-load network requests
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
    const downloaded = await readDownloadBytes(await downloadPromise)
    expect(downloaded.fileName).toBe('redacted-photo.jpg')
    expect(inspectImage(downloaded.bytes, 'image/jpeg')).toEqual({ ok: true })

    expect(externalRequests).toEqual([])
    expect(postLoadServerResponses).toEqual([])
    expect(await cspTracker.readViolations()).toEqual([])
    // WebKit also logs the deliberate blocked probe from the worker to the page console.
    expect(cspTracker.consoleViolations.filter((m) => !m.includes('worker-probe=1'))).toEqual([])

    // Prove main-page CSP actively blocks attempted outbound fetch too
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

  test('works end-to-end in Airplane / Offline mode with HTTP CSP headers applied to /sw.js and workers', async ({
    page,
    context,
  }) => {
    const cspTracker = await installCspViolationTracker(page)

    await page.goto('/')
    await waitForServiceWorkerControlled(page)
    await expect(page.getByTestId('zero-upload-badge')).toContainText('Ready offline')

    const dirtyPdf = await createDirtyTestPdf({ pages: 1, embedDirtyJpeg: true })
    await context.setOffline(true)

    try {
      await page.reload()
      await expect(page.getByTestId('zero-upload-badge')).toContainText('Offline')
      await expect(page.getByTestId('load-sample-photo')).toBeVisible()

      await page
        .getByTestId('file-input')
        .setInputFiles(toFilePayload('Jane_Doe_SSN_123-45-6789.pdf', 'application/pdf', dirtyPdf))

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

      // PII-free generic filename by default!
      expect(fileName).toBe('redacted-document.pdf')
      expect(fileName).not.toContain('Jane_Doe')
      expect(fileName).not.toContain('123-45-6789')
      expect(inspectPdf(bytes)).toEqual({ ok: true })
      expect(hasPdfTextLayer(bytes)).toBe(false)
      expect(await cspTracker.readViolations()).toEqual([])
    } finally {
      await context.setOffline(false)
    }
  })

  test('scrubs photo EXIF/GPS/XMP/COM metadata, supports undo & custom rename, and burns solid black redaction pixels', async ({
    page,
  }) => {
    const cspTracker = await installCspViolationTracker(page)
    await page.goto('/')

    await page.getByTestId('load-sample-photo').click()
    const beforePanel = page.getByTestId('before-metadata-panel')
    await expect(beforePanel).toBeVisible()
    await expect(beforePanel).toContainText('37.7749')
    await expect(beforePanel).toContainText('iPhone 16 Pro')

    // The Vault link is a plain outbound link: new tab, no referrer, nothing embedded.
    const feedback = page.getByTestId('pro-feedback-link')
    await expect(feedback).toHaveAttribute('href', 'https://vault.zeroredact.com/from-zeroredact')
    await expect(feedback).toHaveAttribute('target', '_blank')
    await expect(feedback).toHaveAttribute('rel', 'noopener noreferrer')

    // Verify zoom controls physically scale the canvas and allow horizontal scrolling
    const sampleCanvas = page.getByTestId('redact-canvas')
    await expect(sampleCanvas).toBeVisible()
    const fitBox = await sampleCanvas.boundingBox()
    expect(fitBox).not.toBeNull()

    await page.getByTestId('zoom-150-btn').click()
    const zoom150Box = await sampleCanvas.boundingBox()
    expect(zoom150Box).not.toBeNull()
    expect(zoom150Box!.width).toBeGreaterThan(fitBox!.width)

    await page.getByTestId('zoom-200-btn').click()
    const zoom200Box = await sampleCanvas.boundingBox()
    expect(zoom200Box).not.toBeNull()
    expect(zoom200Box!.width).toBeGreaterThan(zoom150Box!.width)

    const scrollState = await sampleCanvas.evaluate((el) => {
      const scroller = el.parentElement?.parentElement
      return scroller
        ? {
            scrollWidth: scroller.scrollWidth,
            clientWidth: scroller.clientWidth,
            scrollLeft: scroller.scrollLeft,
          }
        : null
    })
    expect(scrollState).not.toBeNull()
    expect(scrollState!.scrollWidth).toBeGreaterThan(scrollState!.clientWidth)
    // (Zoom now keeps the view centre, so the left edge must be reachable rather than the start.)
    const viewport = page.getByTestId('preview-viewport')
    await viewport.evaluate((el) => el.scrollTo(0, 0))
    expect((await sampleCanvas.boundingBox())!.x).toBeGreaterThanOrEqual(
      (await viewport.boundingBox())!.x,
    )

    // Move tool, Space-drag and middle-drag pan the zoomed preview without drawing boxes.
    const banner = page.getByTestId('processing-mode-banner')
    const dragViewport = async (button: 'left' | 'middle' = 'left') => {
      await viewport.evaluate((el) => el.scrollTo(0, 0))
      const area = (await viewport.boundingBox())!
      await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2)
      await page.mouse.down({ button })
      await page.mouse.move(area.x + area.width / 2 - 120, area.y + area.height / 2 - 80, {
        steps: 5,
      })
      await page.mouse.up({ button })
      expect(await viewport.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
      await expect(banner).toContainText('0 boxes')
    }
    await viewport.scrollIntoViewIfNeeded()

    await page.getByTestId('tool-move-btn').click()
    await dragViewport()
    await page.getByTestId('tool-draw-btn').click()

    await dragViewport('middle')

    await viewport.hover()
    await page.keyboard.down('Space')
    await dragViewport()
    await page.keyboard.up('Space')
    await expect(page.getByTestId('tool-draw-btn')).toHaveAttribute('aria-pressed', 'true')

    // A jittery click is not a box.
    await viewport.evaluate((el) => el.scrollTo(0, 0))
    const area = (await viewport.boundingBox())!
    await page.mouse.move(area.x + 100, area.y + 100)
    await page.mouse.down()
    await page.mouse.move(area.x + 104, area.y + 104)
    await page.mouse.up()
    await expect(banner).toContainText('0 boxes')

    await page.getByTestId('zoom-fit-btn').click()
    const resetFitBox = await sampleCanvas.boundingBox()
    expect(resetFitBox).not.toBeNull()
    expect(resetFitBox!.width).toBeCloseTo(fitBox!.width, 1)

    if (SCREENSHOT_DIR) {
      await drawRedactionBox(page, sampleCanvas, [0.06, 0.36], [0.68, 0.49])
      await drawRedactionBox(page, sampleCanvas, [0.06, 0.52], [0.58, 0.63])
      await expect(page.getByTestId('processing-mode-banner')).toContainText('2 boxes')
      await page.screenshot({ path: join(SCREENSHOT_DIR, '02-dirty-photo-redaction.png') })
    }

    await page.getByTestId('reset-file-btn').click()
    const dirtyTwoTone = await createTwoToneDirtyJpeg(page)
    expect(inspectImage(dirtyTwoTone, 'image/jpeg')).toMatchObject({
      ok: false,
      reason: 'metadata',
    })

    await page
      .getByTestId('file-input')
      .setInputFiles(toFilePayload('Pat_Passport_99812.jpg', 'image/jpeg', dirtyTwoTone))

    await expect(beforePanel).toContainText('Canon')
    await expect(beforePanel).toContainText('EOS R5')
    await expect(beforePanel).toContainText('Pat Example')
    await expect(beforePanel).toContainText('45.5017')

    const canvas = page.getByTestId('redact-canvas')
    await drawRedactionBox(page, canvas, [0.08, 0.15], [0.42, 0.85])
    await expect(page.getByTestId('processing-mode-banner')).toContainText(
      'Mode: Pixel-Burned Redaction (1 box)',
    )

    // Each corner resizes the selected box while the opposite corner stays put.
    const selectFirstBox = () => page.getByRole('button', { name: 'Box 1', exact: true }).click()
    const handle = (corner: string) => page.getByTestId(`resize-${corner}`)
    const centre = async (corner: string) => {
      const b = (await handle(corner).boundingBox())!
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    }
    for (const [corner, opposite, dx, dy] of [
      ['nw', 'se', 20, 15],
      ['ne', 'sw', -20, 15],
      ['sw', 'ne', 20, -15],
      ['se', 'nw', -20, -15],
    ] as const) {
      const from = await centre(corner)
      const fixed = await centre(opposite)
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(from.x + dx, from.y + dy, { steps: 4 })
      await page.mouse.up()
      const to = await centre(corner)
      expect(to.x).toBeCloseTo(from.x + dx, 0)
      expect(to.y).toBeCloseTo(from.y + dy, 0)
      expect((await centre(opposite)).x).toBeCloseTo(fixed.x, 0)
      expect((await centre(opposite)).y).toBeCloseTo(fixed.y, 0)
      await expect(page.getByTestId('processing-mode-banner')).toContainText('(1 box)')
      // One drag is one undo step; restore the original box for the pixel checks below.
      await page.getByTestId('undo-btn').click()
      await selectFirstBox()
    }

    // Test Undo and re-draw
    await page.getByTestId('undo-btn').click()
    await expect(page.getByTestId('processing-mode-banner')).toContainText(
      'Mode: Metadata Scrub Only (0 boxes)',
    )
    await drawRedactionBox(page, canvas, [0.08, 0.15], [0.42, 0.85])

    // Test custom output stem rename
    await page.getByTestId('output-stem-input').fill('id-verification')

    await page.getByTestId('scrub-verify-btn').click()
    const afterPanel = page.getByTestId('after-report-panel')
    await expect(afterPanel).toBeVisible()
    await expect(afterPanel).toContainText('Allowlist Byte Check: Verified Clean')
    await expect(afterPanel).toContainText('0 remaining')

    const uiSha256 = (await page.getByTestId('output-sha256').innerText()).trim()
    expect(uiSha256).toMatch(/^[0-9a-f]{64}$/)

    const postDownloadVault = page.getByTestId('post-download-vault-link')
    await expect(postDownloadVault).toBeVisible()
    await expect(postDownloadVault).toHaveAttribute(
      'href',
      'https://vault.zeroredact.com/from-zeroredact',
    )
    await expect(postDownloadVault).toHaveAttribute('target', '_blank')
    await expect(postDownloadVault).toHaveAttribute('rel', 'noopener noreferrer')

    const downloadPromise = page.waitForEvent('download')
    await page.getByTestId('download-clean-btn').click()
    const { fileName, bytes: cleanBytes } = await readDownloadBytes(await downloadPromise)

    expect(fileName).toBe('id-verification.jpg')
    expect(inspectImage(cleanBytes, 'image/jpeg')).toEqual({ ok: true })
    expect(await sha256Hex(cleanBytes)).toBe(uiSha256)

    const rawLatin1 = Buffer.from(cleanBytes).toString('latin1')
    expect(rawLatin1).not.toContain('Exif')
    expect(rawLatin1).not.toContain('http://ns.adobe.com/xap')
    expect(rawLatin1).not.toContain('Pat Example')
    expect(rawLatin1).not.toContain('Confidential camera note')

    const decoded = await sampleDecodedImagePixels(page, cleanBytes, {
      redactedCenter: [0.25, 0.5],
      unredactedGoldLeftEdge: [0.02, 0.5],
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

  test('detects /OCProperties switched-off layers, CropBox & invisible OCR text — locking out unsafe scrub-only and flattening cleanly with 0 boxes', async ({
    page,
  }) => {
    const cspTracker = await installCspViolationTracker(page)
    await page.goto('/')

    // 1. Dirty PDF with /OCProperties switched-off layer + CropBox + 3 Tr OCR text
    const hazardPdf = await createHiddenLayerAndCroppedPdf()
    await page
      .getByTestId('file-input')
      .setInputFiles(toFilePayload('layered-crop.pdf', 'application/pdf', hazardPdf))

    const riskBanner = page.getByTestId('pdf-content-risk-banner')
    await expect(riskBanner).toBeVisible()
    await expect(riskBanner).toContainText('/OCProperties')
    await expect(riskBanner).toContainText('CropBox')
    await expect(riskBanner).toContainText('3 Tr')

    // Scrub-only button MUST be disabled when /OCProperties is present, and Flatten Pages auto-selected!
    await expect(page.getByTestId('mode-scrub-only-btn')).toBeDisabled()
    await expect(page.getByTestId('processing-mode-banner')).toContainText(
      'Mode: Flatten Pages to Pixels (0 boxes)',
    )

    await page.getByTestId('scrub-verify-btn').click()
    await expect(page.getByTestId('after-report-panel')).toBeVisible()

    const flattenDownloadPromise = page.waitForEvent('download')
    await page.getByTestId('download-clean-btn').click()
    const flattened = await readDownloadBytes(await flattenDownloadPromise)

    expect(flattened.fileName).toBe('flattened-document.pdf')
    expect(inspectPdf(flattened.bytes)).toEqual({ ok: true })
    expect(hasPdfTextLayer(flattened.bytes)).toBe(false)
    const flattenedLatin1 = Buffer.from(flattened.bytes).toString('latin1')
    expect(flattenedLatin1).not.toContain('OFF_LAYER_SECRET_9912')
    expect(flattenedLatin1).not.toContain('OFF_CROP_SECRET_4410')
    expect(flattenedLatin1).not.toContain('INVISIBLE_OCR_SECRET_7781')

    // 2. Standard 2-page PDF: test Scrub-Only (vector preserved) AND Redacted (flattened)
    await page.getByTestId('reset-file-btn').click()
    const dirtyPdf = await createDirtyTestPdf({ pages: 2, embedDirtyJpeg: true })
    await page
      .getByTestId('file-input')
      .setInputFiles(toFilePayload('dirty-contract.pdf', 'application/pdf', dirtyPdf))

    await expect(page.getByTestId('before-metadata-panel')).toContainText(
      PLANTED_PDF_STRINGS.author,
    )
    // Opt into keeping original stem to test toggle behavior
    await page.getByTestId('anonymous-filename-toggle').uncheck()
    await page.getByTestId('scrub-verify-btn').click()
    await expect(page.getByTestId('after-report-panel')).toContainText(
      'Preserved (vector text, 0 redaction boxes)',
    )

    const scrubDownloadPromise = page.waitForEvent('download')
    await page.getByTestId('download-clean-btn').click()
    const scrubbed = await readDownloadBytes(await scrubDownloadPromise)

    expect(scrubbed.fileName).toBe('dirty-contract-clean.pdf')
    expect(inspectPdf(scrubbed.bytes)).toEqual({ ok: true })
    expect(hasPdfTextLayer(scrubbed.bytes)).toBe(true)

    // 3. Built-in 2-page sample PDF with pixel-burned redactions
    await page.getByTestId('reset-file-btn').click()
    await page.getByTestId('load-sample-pdf').click()

    const canvas = page.getByTestId('redact-canvas')
    await drawRedactionBox(page, canvas, [0.06, 0.28], [0.65, 0.42])
    await page.getByTestId('next-page-btn').click()
    await expect(page.getByText('Page 2 of 2')).toBeVisible()
    await drawRedactionBox(page, canvas, [0.06, 0.3], [0.62, 0.44])
    await page.getByTestId('prev-page-btn').click()

    await page.getByTestId('scrub-verify-btn').click()
    await expect(page.getByTestId('after-report-panel')).toContainText(
      'Removed (all pages flattened to pixels)',
    )

    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: join(SCREENSHOT_DIR, '03-pdf-verified-privacy-proof.png') })
    }

    const redactDownloadPromise = page.waitForEvent('download')
    await page.getByTestId('download-clean-btn').click()
    const redacted = await readDownloadBytes(await redactDownloadPromise)

    expect(redacted.fileName).toBe('redacted-document.pdf')
    expect(inspectPdf(redacted.bytes)).toEqual({ ok: true })
    const loadedRedactedDoc = await PDFDocument.load(redacted.bytes, { updateMetadata: false })
    expect(loadedRedactedDoc.getPageCount()).toBe(2)
    expect(hasPdfTextLayer(redacted.bytes)).toBe(false)

    expect(await cspTracker.readViolations()).toEqual([])
  })

  test('enforces browser & memory guardrails: >25-page PDFs, 784 MB PNG pixel bombs, encrypted PDFs, multi-file drops, and invalid files', async ({
    page,
  }) => {
    const cspTracker = await installCspViolationTracker(page)
    await page.goto('/')

    const fileInput = page.getByTestId('file-input')
    const errorBanner = page.getByTestId('error-banner')

    // 1. 14,000 x 14,000 (~784 MB decoded RGBA) PNG rejected from header BEFORE decoding!
    const oversizedPng = createOversizedDimensionPng()
    await fileInput.setInputFiles(toFilePayload('pixel-bomb.png', 'image/png', oversizedPng))
    await expect(errorBanner).toBeVisible()
    await expect(errorBanner).toContainText('14,000')
    await expect(errorBanner).toContainText('50 MP')
    await expect(page.getByTestId('redact-canvas')).toHaveCount(0)

    // 2. 26-page PDF (> 25-page limit)
    const overLimitPdf = await createOverLimitPagePdf()
    await fileInput.setInputFiles(
      toFilePayload('twenty-six-pages.pdf', 'application/pdf', overLimitPdf),
    )
    await expect(errorBanner).toBeVisible()
    await expect(errorBanner).toContainText('26 pages')
    await expect(errorBanner).toContainText('up to 25 pages')
    await expect(page.getByTestId('redact-canvas')).toHaveCount(0)

    // 3. Encrypted PDF
    const encryptedPdf = await createEncryptedTestPdf()
    await fileInput.setInputFiles(toFilePayload('locked.pdf', 'application/pdf', encryptedPdf))
    await expect(errorBanner).toBeVisible()
    await expect(errorBanner).toContainText('needs a password')

    // 4. Multi-file selection (2 files)
    const onePagePdf = await createDirtyTestPdf({ pages: 1, embedDirtyJpeg: false })
    await fileInput.setInputFiles([
      toFilePayload('doc-a.pdf', 'application/pdf', onePagePdf),
      toFilePayload('doc-b.pdf', 'application/pdf', onePagePdf),
    ])
    await expect(errorBanner).toBeVisible()
    await expect(errorBanner).toContainText('2 files')
    await expect(errorBanner).toContainText('1 file at a time')

    // 5. Unsupported magic bytes disguised with .pdf extension
    await fileInput.setInputFiles(
      toFilePayload('fake.pdf', 'application/pdf', new TextEncoder().encode('plain text notes')),
    )
    await expect(errorBanner).toBeVisible()
    await expect(errorBanner).toContainText('Unsupported file format')

    expect(await cspTracker.readViolations()).toEqual([])
  })
})
