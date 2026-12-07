import { PDFDocument, PDFName } from 'pdf-lib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sha256Hex } from './hash.js'
import { buildImagePdf } from './image-pdf.js'
import { configurePdfjsWorker, loadPdfjs } from './pdfjs-loader.js'
import { scrubPdf } from './scrub-pdf.js'
import { buildDirtyPdf, buildJpeg, buildPng, buildWebp, pdfFromText } from './test-fixtures.js'
import { validateInputBytes } from './validate.js'
import { verifyCleanBytes } from './verify-clean.js'

afterEach(() => {
  vi.unstubAllGlobals()
  configurePdfjsWorker(null)
})

describe('verifyCleanBytes (server-side validation)', () => {
  it('accepts clean JPEG, PNG, and WebP bytes and returns SHA-256 + dimensions metadata', async () => {
    for (const [bytes, mime] of [
      [buildJpeg({ icc: true }), 'image/jpeg'],
      [buildPng(), 'image/png'],
      [buildWebp(), 'image/webp'],
    ] as const) {
      const res = await verifyCleanBytes(bytes)
      expect(res).toEqual({
        ok: true,
        mime,
        byteLength: bytes.byteLength,
        sha256: await sha256Hex(bytes),
        pageCount: 1,
        inspection: { ok: true },
      })
    }
  })

  it('rejects images containing EXIF, XMP, or comment metadata', async () => {
    const dirty = buildJpeg({ exif: true })
    const res = await verifyCleanBytes(dirty)
    expect(res).toMatchObject({
      ok: false,
      reason: 'verification_failed',
      detail: 'exif',
    })
  })

  it('accepts a cleanly scrubbed PDF and reports pageCount, revisionCount, and text layer status', async () => {
    const scrubbed = await scrubPdf(await buildDirtyPdf({ pages: 2, jpegWithExif: true }))
    const res = await verifyCleanBytes(scrubbed.bytes)
    expect(res).toEqual({
      ok: true,
      mime: 'application/pdf',
      byteLength: scrubbed.bytes.byteLength,
      sha256: await sha256Hex(scrubbed.bytes),
      pageCount: 2,
      inspection: { ok: true },
      revisionCount: 1,
      hasTextLayer: true,
    })
  })

  it('rejects dirty PDFs with /Info, incremental revisions, or dirty embedded JPEGs', async () => {
    const dirty = await buildDirtyPdf({ pages: 1, jpegWithExif: true })
    const res = await verifyCleanBytes(dirty)
    expect(res).toMatchObject({
      ok: false,
      reason: 'verification_failed',
    })

    const multiRev = pdfFromText(
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\nstartxref\n0\n%%EOF\nstartxref\n0\n%%EOF',
    )
    expect(await verifyCleanBytes(multiRev)).toMatchObject({
      ok: false,
      reason: 'verification_failed',
    })
  })

  it('enforces allowedMimes, maxFileBytes, maxPdfPages, and requireFlattenedPdf', async () => {
    const jpeg = buildJpeg()
    expect(await verifyCleanBytes(jpeg, { allowedMimes: ['application/pdf'] })).toMatchObject({
      ok: false,
      reason: 'unsupported_mime',
    })

    expect(await verifyCleanBytes(jpeg, { maxFileBytes: jpeg.byteLength - 1 })).toMatchObject({
      ok: false,
      reason: 'file_too_large',
    })

    const scrubbed = await scrubPdf(await buildDirtyPdf({ pages: 2 }))
    expect(await verifyCleanBytes(scrubbed.bytes, { maxPdfPages: 1 })).toMatchObject({
      ok: false,
      reason: 'pdf_too_many_pages',
      meta: { pageCount: 2 },
    })

    expect(await verifyCleanBytes(scrubbed.bytes, { requireFlattenedPdf: true })).toMatchObject({
      ok: false,
      reason: 'verification_failed',
      detail: 'text layer present',
    })

    // Flattened image-only PDF passes `requireFlattenedPdf: true`
    const flat = await buildImagePdf([{ jpeg: buildJpeg(), widthPt: 200, heightPt: 200 }])
    const flatRes = await verifyCleanBytes(flat, { requireFlattenedPdf: true })
    expect(flatRes).toEqual({
      ok: true,
      mime: 'application/pdf',
      byteLength: flat.byteLength,
      sha256: await sha256Hex(flat),
      pageCount: 1,
      inspection: { ok: true },
      revisionCount: 1,
      hasTextLayer: false,
    })

    // PDF with structural risk (/CropBox smaller than /MediaBox) fails requireFlattenedPdf
    const cropped = await PDFDocument.load(flat, { updateMetadata: false })
    cropped.getPage(0).setCropBox(10, 10, 100, 100)
    cropped.getPage(0).node.delete(PDFName.of('Annots'))
    delete cropped.context.trailerInfo.Info
    const croppedBytes = new Uint8Array(await cropped.save({ useObjectStreams: false }))
    expect(await verifyCleanBytes(croppedBytes, { requireFlattenedPdf: true })).toMatchObject({
      ok: false,
      reason: 'verification_failed',
      detail: 'flattened pdf check failed',
    })
  })
})

describe('configurable limits and pdf.js worker setup', () => {
  it('supports custom maxFileBytes in validateInputBytes and maxPdfPages in scrubPdf', async () => {
    const jpeg = buildJpeg()
    expect(validateInputBytes(jpeg, { maxFileBytes: jpeg.byteLength - 1 })).toMatchObject({
      ok: false,
      reason: 'file_too_large',
    })

    const twoPageDirty = await buildDirtyPdf({ pages: 2 })
    await expect(scrubPdf(twoPageDirty, { maxPdfPages: 1 })).rejects.toMatchObject({
      reason: 'pdf_too_many_pages',
      pageCount: 2,
    })
  })

  it('requires workerSrc in browser environments and applies configured or per-call workerSrc', async () => {
    vi.stubGlobal('window', {})
    const pdfjs = await import('pdfjs-dist')
    const prevWorkerSrc = pdfjs.GlobalWorkerOptions.workerSrc
    pdfjs.GlobalWorkerOptions.workerSrc = ''

    try {
      await expect(loadPdfjs()).rejects.toThrow(/configurePdfjsWorker/)

      configurePdfjsWorker('/assets/pdf.worker.min.mjs')
      await loadPdfjs()
      expect(pdfjs.GlobalWorkerOptions.workerSrc).toBe('/assets/pdf.worker.min.mjs')

      await loadPdfjs({ workerSrc: async () => '/override/pdf.worker.mjs' })
      expect(pdfjs.GlobalWorkerOptions.workerSrc).toBe('/override/pdf.worker.mjs')
    } finally {
      pdfjs.GlobalWorkerOptions.workerSrc = prevWorkerSrc
    }
  })
})
