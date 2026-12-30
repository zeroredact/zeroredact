import { PDFDocument, PDFName } from 'pdf-lib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_FILE_BYTES } from './types.js'
import { sha256Hex } from './hash.js'
import {
  buildGenericFileName,
  buildOutputFileName,
  processFile,
  validateInputBytes,
} from './process-file.js'
import { PLANTED, buildDirtyPdf, buildEncryptedPdf, buildJpeg, buildPng } from './test-fixtures.js'

const { loadPdfjsMock } = vi.hoisted(() => ({
  loadPdfjsMock: {
    override: null as null | (() => Promise<unknown>),
  },
}))

vi.mock('./pdfjs-loader.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./pdfjs-loader.js')>()
  return {
    ...actual,
    loadPdfjs: async (options?: Parameters<typeof actual.loadPdfjs>[0]) => {
      if (loadPdfjsMock.override) {
        return (await loadPdfjsMock.override()) as Awaited<ReturnType<typeof actual.loadPdfjs>>
      }
      return actual.loadPdfjs(options)
    },
  }
})

afterEach(() => {
  loadPdfjsMock.override = null
  vi.unstubAllGlobals()
})

describe('sha256Hex', () => {
  it('matches NIST SHA-256 test vectors', async () => {
    const enc = (s: string) => new TextEncoder().encode(s)
    expect(await sha256Hex(enc(''))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
    expect(await sha256Hex(enc('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })
})

describe('buildOutputFileName & buildGenericFileName', () => {
  it('supports PII-free generic filenames, custom stems, and leading-dot sanitization', () => {
    expect(buildGenericFileName('application/pdf', 'pixel_redact')).toBe('redacted-document.pdf')
    expect(buildGenericFileName('application/pdf', 'flatten_clean')).toBe('flattened-document.pdf')
    expect(buildGenericFileName('image/jpeg', 'scrub_only')).toBe('clean-photo.jpg')

    expect(
      buildOutputFileName('Jane_Doe_SSN_123-45-6789.pdf', 'application/pdf', 'pixel_redact', {
        anonymousFileName: true,
      }),
    ).toBe('redacted-document.pdf')

    expect(
      buildOutputFileName('Jane_Doe_SSN_123-45-6789.pdf', 'application/pdf', 'pixel_redact', {
        anonymousFileName: true,
        outputStem: 'lease application.pdf',
      }),
    ).toBe('lease-application.pdf')

    expect(buildOutputFileName('..jpg', 'image/jpeg', 'scrub_only')).toBe('photo-clean.jpg')
    expect(buildOutputFileName('IMG_4021.HEIC', 'image/jpeg', 'scrub_only')).toBe(
      'IMG_4021-clean.jpg',
    )
    expect(buildOutputFileName('bank statement.pdf', 'application/pdf', 'pixel_redact')).toBe(
      'bank-statement-redacted.pdf',
    )
    expect(buildOutputFileName('receipt-clean.jpg', 'image/jpeg', 'pixel_redact')).toBe(
      'receipt-redacted.jpg',
    )
    expect(buildOutputFileName(undefined, 'application/pdf', 'scrub_only')).toBe(
      'document-clean.pdf',
    )
  })
})

describe('validateInputBytes & processFile guardrails', () => {
  it('rejects empty files with empty_file', async () => {
    expect(validateInputBytes(new Uint8Array(0))).toMatchObject({
      ok: false,
      reason: 'empty_file',
    })
    expect(await processFile(new Blob([]))).toMatchObject({
      ok: false,
      reason: 'empty_file',
    })
  })

  it('rejects files over 25 MiB with file_too_large', async () => {
    const oversized = new Uint8Array(MAX_FILE_BYTES + 1)
    expect(validateInputBytes(oversized)).toMatchObject({
      ok: false,
      reason: 'file_too_large',
    })
    expect(await processFile(new Blob([oversized]))).toMatchObject({
      ok: false,
      reason: 'file_too_large',
    })
  })

  it('rejects a 14,000 x 14,000 (~784 MB RGBA) PNG pixel bomb from header bytes without calling createImageBitmap', async () => {
    const decodeSpy = vi.fn()
    vi.stubGlobal('createImageBitmap', decodeSpy)

    const bombPng = new Uint8Array(buildPng())
    const view = new DataView(bombPng.buffer)
    view.setUint32(16, 14_000, false)
    view.setUint32(20, 14_000, false)

    expect(validateInputBytes(bombPng)).toMatchObject({
      ok: false,
      reason: 'image_too_large',
    })

    const res = await processFile(new File([bombPng], 'bomb.png', { type: 'image/png' }))
    expect(res).toMatchObject({
      ok: false,
      reason: 'image_too_large',
    })
    expect(decodeSpy).not.toHaveBeenCalled()
  })

  it('rejects unsupported file types by magic bytes even if File.type lies', async () => {
    const fakePdf = new File([new TextEncoder().encode('hello world')], 'fake.pdf', {
      type: 'application/pdf',
    })
    expect(await processFile(fakePdf)).toMatchObject({
      ok: false,
      reason: 'unsupported_mime',
    })
  })

  it('rejects 26-page PDFs with pdf_too_many_pages in both scrub_only and pixel_redact modes', async () => {
    const overLimitPages = new File([await buildDirtyPdf({ pages: 26 })], 'long.pdf', {
      type: 'application/pdf',
    })
    expect(await processFile(overLimitPages)).toMatchObject({
      ok: false,
      reason: 'pdf_too_many_pages',
    })
    expect(
      await processFile(overLimitPages, {
        redactions: { 0: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.2 }] },
      }),
    ).toMatchObject({
      ok: false,
      reason: 'pdf_too_many_pages',
    })
  })

  // Whether an encrypted file needs a password is decided by pdf.js in the browser (see
  // `e2e/forms.spec.ts`); `pdf-lib` scrubbing can never process an encrypted file.
  it('refuses to scrub an encrypted PDF without flattening (pdf_encrypted)', async () => {
    const locked = new File([await buildEncryptedPdf()], 'locked.pdf', {
      type: 'application/pdf',
    })
    expect(await processFile(locked)).toMatchObject({ ok: false, reason: 'pdf_encrypted' })
  })

  it('refuses to scrub away form entries (pdf_visible_annotations)', async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([200, 150])
    const field = doc.getForm().createTextField('name')
    field.setText('Jane Sample')
    field.addToPage(page, { x: 10, y: 10, width: 120, height: 20 })
    const form = new File([new Uint8Array(await doc.save())], 'form.pdf', {
      type: 'application/pdf',
    })
    expect(await processFile(form)).toMatchObject({
      ok: false,
      reason: 'pdf_visible_annotations',
    })
  })

  it('blocks scrub_only on PDFs with /OCProperties layers (pdf_hidden_layers)', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    doc.addPage([200, 150])
    const ocgRef = doc.context.register(doc.context.obj({ Type: 'OCG', Name: 'Hidden' }))
    doc.catalog.set(
      PDFName.of('OCProperties'),
      doc.context.obj({ OCGs: [ocgRef], D: { OFF: [ocgRef] } }),
    )
    const layered = new File(
      [new Uint8Array(await doc.save({ useObjectStreams: false }))],
      'layered.pdf',
      { type: 'application/pdf' },
    )
    expect(await processFile(layered)).toMatchObject({
      ok: false,
      reason: 'pdf_hidden_layers',
    })
  })
})

describe('processFile execution & verification', () => {
  it('scrubs a dirty PDF in scrub_only mode, re-parses output metadata, preserves vector text, and verifies clean SHA-256', async () => {
    const dirtyBytes = await buildDirtyPdf({ pages: 2, jpegWithExif: true })
    const file = new File([dirtyBytes], 'statement.pdf', { type: 'application/pdf' })
    const result = await processFile(file)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.fileName).toBe('statement-clean.pdf')
    expect(result.mode).toBe('scrub_only')
    expect(result.pageCount).toBe(2)
    expect(result.redactionBoxCount).toBe(0)
    expect(result.sha256).toBe(await sha256Hex(result.bytes))
    expect(result.after).toEqual({
      mime: 'application/pdf',
      fileName: 'statement-clean.pdf',
      byteLength: result.bytes.byteLength,
      sha256: result.sha256,
      pageCount: 2,
      mode: 'scrub_only',
      redactionBoxCount: 0,
      inspection: { ok: true },
      remainingMetadataCount: 0,
      revisionCount: 1,
      textLayerStatus: 'preserved_unredacted',
    })

    const rawText = Buffer.from(result.bytes).toString('latin1')
    for (const val of Object.values(PLANTED)) expect(rawText).not.toContain(val)
    expect(rawText).not.toContain('Exif')
  })

  it('re-encodes photos, burns DCT-padded redaction boxes, cleans up Safari canvas & bitmap, and verifies clean output', async () => {
    const cleanEncodedJpeg = buildJpeg()
    const fillRectCalls: Array<{ style: string; rect: [number, number, number, number] }> = []
    let closeCalled = false
    const fakeCanvas = {
      width: 0,
      height: 0,
      fillStyle: '#000',
      getContext: () => ({
        set fillStyle(v: string) {
          fakeCanvas.fillStyle = v
        },
        get fillStyle() {
          return fakeCanvas.fillStyle
        },
        fillRect: (x: number, y: number, w: number, h: number) => {
          fillRectCalls.push({ style: fakeCanvas.fillStyle, rect: [x, y, w, h] })
        },
        drawImage: () => undefined,
      }),
      toBlob: (cb: (blob: Blob | null) => void, type: string) => {
        cb(new Blob([cleanEncodedJpeg], { type }))
      },
    }

    vi.stubGlobal('createImageBitmap', async () => ({
      width: 400,
      height: 200,
      close: () => {
        closeCalled = true
      },
    }))
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        if (tag === 'canvas') return fakeCanvas
        throw new Error(`Unexpected element ${tag}`)
      },
    })

    const dirtyPhoto = new File([buildJpeg({ exif: true, comment: true })], 'Jane_Doe_ID_999.jpg', {
      type: 'image/jpeg',
    })
    const res = await processFile(dirtyPhoto, {
      anonymousFileName: true,
      redactions: { 0: [{ x: 0.25, y: 0.5, w: 0.5, h: 0.25 }] },
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(res.fileName).toBe('redacted-photo.jpg')
    expect(res.mode).toBe('pixel_redact')
    expect(res.redactionBoxCount).toBe(1)
    expect(res.after.inspection).toEqual({ ok: true })
    expect(res.after.textLayerStatus).toBe('not_applicable')
    expect(closeCalled).toBe(true)
    expect(fakeCanvas.width).toBe(0)
    expect(fakeCanvas.height).toBe(0)
    // Includes 2px outward DCT chroma-bleed safety pad around [100, 100, 200, 50]
    expect(fillRectCalls).toEqual([
      { style: '#fff', rect: [0, 0, 400, 200] },
      { style: '#000', rect: [98, 98, 204, 54] },
    ])
  })

  it('draws image watermark after drawImage and before #000 redaction boxes', async () => {
    const cleanEncodedJpeg = buildJpeg()
    const ops: string[] = []
    let fillStyle = '#000'
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        set fillStyle(v: string) {
          fillStyle = v
        },
        get fillStyle() {
          return fillStyle
        },
        strokeStyle: '#000',
        lineWidth: 1,
        font: '',
        textAlign: 'start',
        textBaseline: 'alphabetic',
        save: () => ops.push('save'),
        restore: () => ops.push('restore'),
        translate: () => undefined,
        rotate: () => undefined,
        measureText: (t: string) => ({ width: t.length * 10 }),
        strokeText: (t: string) => ops.push(`strokeText:${t}`),
        fillText: (t: string) => ops.push(`fillText:${t}`),
        fillRect: () => ops.push(`fillRect:${fillStyle}`),
        drawImage: () => ops.push('drawImage'),
      }),
      toBlob: (cb: (blob: Blob | null) => void, type: string) => {
        cb(new Blob([cleanEncodedJpeg], { type }))
      },
    }

    vi.stubGlobal('createImageBitmap', async () => ({
      width: 400,
      height: 200,
      close: () => undefined,
    }))
    vi.stubGlobal('document', {
      createElement: () => fakeCanvas,
    })

    const dirtyPhoto = new File([buildJpeg({ exif: true })], 'receipt.jpg', {
      type: 'image/jpeg',
    })
    const res = await processFile(dirtyPhoto, {
      watermark: '  PRIVATE\nCOPY  ',
      redactions: { 0: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] },
    })

    expect(res.ok).toBe(true)
    const drawImageIdx = ops.indexOf('drawImage')
    const firstWatermarkIdx = ops.indexOf('fillText:PRIVATE COPY')
    const redactIdx = ops.lastIndexOf('fillRect:#000')
    expect(drawImageIdx).toBeGreaterThan(-1)
    expect(firstWatermarkIdx).toBeGreaterThan(drawImageIdx)
    expect(redactIdx).toBeGreaterThan(firstWatermarkIdx)
  })

  it('flattens PDFs when watermark is set (even with 0 boxes), fires onProgress per page, and burns watermark before #000 boxes', async () => {
    const cleanEncodedJpeg = buildJpeg()
    const pageOps: string[][] = []
    let fillStyle = '#000'

    loadPdfjsMock.override = async () => ({
      AnnotationMode: { ENABLE: 1 },
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 2,
          getPage: async () => ({
            getViewport: ({ scale }: { scale: number }) => ({
              width: 200 * scale,
              height: 150 * scale,
            }),
            render: ({ canvasContext }: { canvasContext: CanvasRenderingContext2D }) => {
              canvasContext.fillRect(10, 10, 50, 20)
              return { promise: Promise.resolve() }
            },
            cleanup: () => undefined,
          }),
        }),
        destroy: async () => undefined,
      }),
    })

    const createCanvas = () => {
      const currentOps: string[] = []
      pageOps.push(currentOps)
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({
          set fillStyle(v: string) {
            fillStyle = v
          },
          get fillStyle() {
            return fillStyle
          },
          strokeStyle: '#000',
          lineWidth: 1,
          font: '',
          textAlign: 'start',
          textBaseline: 'alphabetic',
          save: () => currentOps.push('save'),
          restore: () => currentOps.push('restore'),
          translate: () => undefined,
          rotate: () => undefined,
          measureText: (t: string) => ({ width: t.length * 10 }),
          strokeText: (t: string) => currentOps.push(`strokeText:${t}`),
          fillText: (t: string) => currentOps.push(`fillText:${t}`),
          fillRect: () => currentOps.push(`fillRect:${fillStyle}`),
        }),
        toBlob: (cb: (blob: Blob | null) => void, type: string) => {
          cb(new Blob([cleanEncodedJpeg], { type }))
        },
      }
      return canvas
    }

    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        if (tag === 'canvas') return createCanvas()
        throw new Error(`Unexpected element ${tag}`)
      },
    })

    const dirtyPdf = new File([await buildDirtyPdf({ pages: 2 })], 'contract.pdf', {
      type: 'application/pdf',
    })

    const flattenProgress: Array<[number, number]> = []
    const flattenedRes = await processFile(dirtyPdf, {
      watermark: 'CONFIDENTIAL',
      onProgress: (current, total) => flattenProgress.push([current, total]),
    })

    expect(flattenedRes.ok).toBe(true)
    if (!flattenedRes.ok) return
    expect(flattenedRes.mode).toBe('flatten_clean')
    expect(flattenedRes.fileName).toBe('contract-flattened.pdf')
    expect(flattenedRes.pageCount).toBe(2)
    expect(flattenedRes.redactionBoxCount).toBe(0)
    expect(flattenedRes.after.textLayerStatus).toBe('removed_flattened')
    expect(flattenProgress).toEqual([
      [1, 2],
      [2, 2],
    ])
    expect(pageOps).toHaveLength(2)
    for (const ops of pageOps) {
      expect(ops).toContain('fillText:CONFIDENTIAL')
      expect(ops).not.toContain('fillRect:#000')
    }

    // Now test pixel_redact mode with watermark + redaction box on page 1 (0-indexed)
    pageOps.length = 0
    const redactProgress: Array<[number, number]> = []
    const redactRes = await processFile(dirtyPdf, {
      watermark: 'FOR REVIEW',
      redactions: { 0: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }] },
      onProgress: (current, total) => redactProgress.push([current, total]),
    })

    expect(redactRes.ok).toBe(true)
    if (!redactRes.ok) return
    expect(redactRes.mode).toBe('pixel_redact')
    expect(redactRes.redactionBoxCount).toBe(1)
    expect(redactProgress).toEqual([
      [1, 2],
      [2, 2],
    ])
    const page0Ops = pageOps[0] ?? []
    const wmIdx = page0Ops.lastIndexOf('fillText:FOR REVIEW')
    const boxIdx = page0Ops.lastIndexOf('fillRect:#000')
    expect(wmIdx).toBeGreaterThan(-1)
    expect(boxIdx).toBeGreaterThan(wmIdx)
  })
})
