import {
  DEFAULT_MAX_PDF_PAGES,
  MAX_SEARCH_MATCHES,
  MIN_SEARCH_QUERY_LENGTH,
  type PdfTextMatch,
  type PdfjsWorkerSrc,
  type Redactions,
} from './types.js'
import { loadPdfLib } from './pdf-lib-loader.js'
import { loadPdfjs } from './pdfjs-loader.js'
import { buildImagePdf, type ImagePage } from './image-pdf.js'
import { hasPdfTextLayer, inspectPdf } from './inspect-pdf.js'
import { JPEG_REDACT_PAD_PX, boxToPixels } from './redact.js'
import { PdfProcessError, isEncryptedPdfBytes, isEncryptedPdfError } from './scrub-pdf.js'
import {
  extractPageTextRuns,
  findMatchesInPageRuns,
  type PageTextRun,
  type RawTextItem,
} from './search-pdf.js'
import { stripJpegMetadata } from './strip-jpeg.js'
import { drawWatermark } from './watermark.js'

// PDF rendering for preview, pixel-burned redaction (`redactPdf`), and zero-box page flattening.
// Page indices across `PdfHandle.renderPage` and `Redactions` are strictly 0-based (`0 .. pageCount - 1`).

/** Longest rendered pixel dimension per page during final PDF flattening/redaction (~200 dpi on Letter/A4). */
const FINAL_MAX_SIDE = 2200
const JPEG_QUALITY = 0.85

/** Per-image pixel ceiling passed to `pdf.js` (4096 x 4096) to bound embedded image allocations. */
const PDFJS_MAX_EMBEDDED_IMAGE_PIXELS = 16_777_216

export type PdfHandle = {
  pageCount: number
  /** Renders a **0-based** page (`0 .. pageCount - 1`) onto `targetCanvas` (or a new `<canvas>`). */
  renderPage(
    index: number,
    maxSide: number,
    targetCanvas?: HTMLCanvasElement,
  ): Promise<{ width: number; height: number; canvas: HTMLCanvasElement }>
  /** Searches extracted page text across all pages, caching text runs per page. */
  searchText(query: string): Promise<PdfTextMatch[]>
  destroy(): Promise<void>
}

type RenderedPageInternal = {
  width: number
  height: number
  widthPt: number
  heightPt: number
  canvas: HTMLCanvasElement
}

type InternalPdfHandle = PdfHandle & {
  renderPageWithPoints(
    index: number,
    maxSide: number,
    targetCanvas?: HTMLCanvasElement,
  ): Promise<RenderedPageInternal>
}

export interface OpenPdfOptions {
  pdfjsWorkerSrc?: PdfjsWorkerSrc
}

export interface RedactPdfOptions {
  maxPdfPages?: number
  maxPageSide?: number
  jpegQuality?: number
  pdfjsWorkerSrc?: PdfjsWorkerSrc
  watermark?: string
  onProgress?: (current: number, total: number) => void
}

async function openPdfInternal(
  bytes: Uint8Array,
  options: OpenPdfOptions = {},
): Promise<InternalPdfHandle> {
  const pdfjs = await loadPdfjs({ workerSrc: options.pdfjsWorkerSrc })
  // Hand pdf.js a defensive copy (`bytes.slice()`) with explicit security hardening:
  // - `enableXfa: false` disables XML Forms Architecture parsing
  // - `disableAutoFetch` / `disableStream` prevent range/streaming assumptions
  // - `maxImageSize` bounds embedded raster allocations inside the worker
  // (Note: pdfjs-dist v6 removed legacy `eval`/`new Function` codegen altogether.)
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    enableXfa: false,
    disableAutoFetch: true,
    disableStream: true,
    isOffscreenCanvasSupported: false,
    maxImageSize: PDFJS_MAX_EMBEDDED_IMAGE_PIXELS,
  })
  let pdf: Awaited<typeof task.promise>
  try {
    pdf = await task.promise
  } catch (error) {
    await task.destroy().catch(() => undefined)
    if (isEncryptedPdfError(error)) {
      throw new PdfProcessError(
        'pdf_encrypted',
        'This PDF is password-protected or encrypted. Remove the password first and try again.',
      )
    }
    throw new PdfProcessError(
      'pdf_unreadable',
      'Could not open this PDF for rendering. The file may be damaged or unsupported.',
    )
  }

  // Serialize renders on one document handle so rapid Next/Previous page clicks never draw
  // concurrently onto the same `<canvas>`.
  let queue: Promise<unknown> = Promise.resolve()

  const render = async (
    index: number,
    maxSide: number,
    targetCanvas?: HTMLCanvasElement,
  ): Promise<RenderedPageInternal> => {
    if (index < 0 || index >= pdf.numPages) {
      throw new RangeError(`Page index ${index} out of range (0..${pdf.numPages - 1})`)
    }
    const page = await pdf.getPage(index + 1)
    try {
      const natural = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({
        scale: maxSide / Math.max(natural.width, natural.height),
      })
      const canvas = targetCanvas ?? document.createElement('canvas')
      const width = Math.max(1, Math.round(viewport.width))
      const height = Math.max(1, Math.round(viewport.height))
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('2D canvas context is unavailable.')
      context.fillStyle = '#fff'
      context.fillRect(0, 0, width, height)
      await page.render({
        canvas,
        canvasContext: context,
        viewport,
        annotationMode: pdfjs.AnnotationMode.ENABLE,
      }).promise
      return {
        canvas,
        width,
        height,
        widthPt: natural.width,
        heightPt: natural.height,
      }
    } finally {
      page.cleanup()
    }
  }

  const renderPageWithPoints: InternalPdfHandle['renderPageWithPoints'] = (
    index,
    maxSide,
    targetCanvas,
  ) => {
    const run = queue.then(() => render(index, maxSide, targetCanvas))
    queue = run.catch(() => undefined)
    return run
  }

  const textRunsCache = new Map<number, PageTextRun[]>()
  const textRunsInFlight = new Map<number, Promise<PageTextRun[]>>()

  const getPageTextRuns = async (index: number): Promise<PageTextRun[]> => {
    const cached = textRunsCache.get(index)
    if (cached) return cached
    const existing = textRunsInFlight.get(index)
    if (existing) return existing

    const promise = (async () => {
      const page = await pdf.getPage(index + 1)
      try {
        const viewport = page.getViewport({ scale: 1 })
        const textContent = await page.getTextContent()
        const rawItems = textContent.items.filter(
          (item): item is typeof item & RawTextItem => 'str' in item,
        )
        const runs = extractPageTextRuns(rawItems, viewport)
        textRunsCache.set(index, runs)
        return runs
      } finally {
        textRunsInFlight.delete(index)
        page.cleanup()
      }
    })()

    textRunsInFlight.set(index, promise)
    return promise
  }

  return {
    pageCount: pdf.numPages,
    renderPageWithPoints,
    async renderPage(index, maxSide, targetCanvas) {
      const { width, height, canvas } = await renderPageWithPoints(index, maxSide, targetCanvas)
      return { width, height, canvas }
    },
    async searchText(query) {
      if (query.trim().length < MIN_SEARCH_QUERY_LENGTH) return []
      const matches: PdfTextMatch[] = []
      for (let index = 0; index < pdf.numPages; index++) {
        const remaining = MAX_SEARCH_MATCHES - matches.length
        if (remaining <= 0) break
        const runs = await getPageTextRuns(index)
        matches.push(...findMatchesInPageRuns(index, runs, query, remaining))
      }
      return matches
    },
    async destroy() {
      textRunsCache.clear()
      textRunsInFlight.clear()
      await task.destroy()
    },
  }
}

export async function openPdf(bytes: Uint8Array, options: OpenPdfOptions = {}): Promise<PdfHandle> {
  const handle = await openPdfInternal(bytes, options)
  return {
    pageCount: handle.pageCount,
    renderPage: handle.renderPage,
    searchText: handle.searchText,
    destroy: handle.destroy,
  }
}

const canvasToJpeg = async (
  canvas: HTMLCanvasElement,
  jpegQuality: number,
): Promise<Uint8Array<ArrayBuffer>> => {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', jpegQuality),
  )
  if (!blob || blob.type !== 'image/jpeg') {
    throw new Error('Failed to encode rasterized PDF page as JPEG.')
  }
  // WebKit's encoder adds Exif and Photoshop/IPTC segments that must not reach the rebuilt PDF.
  const jpeg = stripJpegMetadata(new Uint8Array(await blob.arrayBuffer()))
  if (!jpeg) throw new Error('Failed to encode rasterized PDF page as JPEG.')
  return jpeg
}

export type RedactPdfOutput = {
  bytes: Uint8Array<ArrayBuffer>
  pageCount: number
}

/**
 * Enforces the 25-page limit up front (before canvas rasterization), draws every page onto a
 * `<canvas>`, burns any solid `#000` boxes into pixels (with DCT bleed padding), zeroes Safari
 * canvas memory after each page, rebuilds an image-only PDF, and verifies zero metadata + zero
 * remaining font/text layers. Passing `{}` flattens all pages cleanly with 0 boxes.
 */
export async function redactPdf(
  bytes: Uint8Array,
  redactions: Redactions,
  options: RedactPdfOptions = {},
): Promise<RedactPdfOutput> {
  const maxPages = options.maxPdfPages ?? DEFAULT_MAX_PDF_PAGES
  const maxPageSide = options.maxPageSide ?? FINAL_MAX_SIDE
  const jpegQuality = options.jpegQuality ?? JPEG_QUALITY

  // Pre-flight structural check with pdf-lib so unreadable and >maxPages PDFs are rejected
  // deterministically BEFORE spawning pdf.js or allocating any canvas pixels. pdf-lib cannot decrypt,
  // so encrypted files skip it: pdf.js rejects those needing a password, and the page limit is
  // re-checked after opening.
  if (!isEncryptedPdfBytes(bytes)) {
    const { PDFDocument } = await loadPdfLib()
    let preflightPageCount: number
    try {
      const doc = await PDFDocument.load(bytes, { updateMetadata: false })
      preflightPageCount = doc.getPageCount()
    } catch (error) {
      if (error instanceof PdfProcessError) throw error
      if (isEncryptedPdfError(error)) {
        throw new PdfProcessError(
          'pdf_encrypted',
          'This PDF is password-protected or encrypted. Remove the password first and try again.',
        )
      }
      throw new PdfProcessError(
        'pdf_unreadable',
        'Could not read this PDF. The file may be corrupted or use an unsupported structure.',
      )
    }

    if (preflightPageCount === 0) {
      throw new PdfProcessError('pdf_unreadable', 'This PDF contains no pages.')
    }
    if (preflightPageCount > maxPages) {
      throw new PdfProcessError(
        'pdf_too_many_pages',
        `Supports PDFs up to ${maxPages} pages (this PDF has ${preflightPageCount} pages).`,
        preflightPageCount,
      )
    }
  }

  if (typeof document === 'undefined') {
    throw new PdfProcessError(
      'pdf_unreadable',
      'Browser canvas rendering is required to flatten or burn pixel redactions into PDF pages.',
    )
  }

  const pdf = await openPdfInternal(bytes, { pdfjsWorkerSrc: options.pdfjsWorkerSrc })
  try {
    if (pdf.pageCount > maxPages) {
      throw new PdfProcessError(
        'pdf_too_many_pages',
        `Supports PDFs up to ${maxPages} pages (this PDF has ${pdf.pageCount} pages).`,
        pdf.pageCount,
      )
    }

    const pages: ImagePage[] = []
    for (let index = 0; index < pdf.pageCount; index++) {
      options.onProgress?.(index + 1, pdf.pageCount)
      const { canvas, width, height, widthPt, heightPt } = await pdf.renderPageWithPoints(
        index,
        maxPageSide,
      )
      try {
        const context = canvas.getContext('2d')
        if (!context) throw new Error('2D canvas context is unavailable.')
        drawWatermark(context, width, height, options.watermark)
        context.fillStyle = '#000'
        for (const box of redactions[index] ?? []) {
          const r = boxToPixels(box, width, height, JPEG_REDACT_PAD_PX)
          context.fillRect(r.x, r.y, r.w, r.h)
        }
        pages.push({ jpeg: await canvasToJpeg(canvas, jpegQuality), widthPt, heightPt })
      } finally {
        // Immediately release Safari / iOS WebKit canvas pixel memory before moving to next page.
        canvas.width = 0
        canvas.height = 0
      }
    }

    const outBytes = await buildImagePdf(pages)
    const check = inspectPdf(outBytes)
    if (!check.ok) {
      throw new PdfProcessError(
        'verification_failed',
        `Redacted PDF failed byte-level verification (${check.detail}).`,
      )
    }
    if (hasPdfTextLayer(outBytes)) {
      throw new PdfProcessError(
        'verification_failed',
        'Redacted PDF still contained font/text layer entries.',
      )
    }

    return { bytes: outBytes, pageCount: pdf.pageCount }
  } catch (error) {
    if (error instanceof PdfProcessError) throw error
    throw new PdfProcessError('pdf_unreadable', 'Could not rasterize and redact this PDF.')
  } finally {
    await pdf.destroy().catch(() => undefined)
  }
}
