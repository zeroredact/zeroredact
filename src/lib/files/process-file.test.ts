import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_FILE_BYTES } from '~/types/files'
import { sha256Hex } from './hash'
import { buildOutputFileName, processFile, validateInputBytes } from './process-file'
import { PLANTED, buildDirtyPdf, buildEncryptedPdf, buildJpeg } from './test-fixtures'

afterEach(() => {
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

describe('buildOutputFileName', () => {
  it('formats clean and redacted stems cleanly', () => {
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

  it('rejects unsupported file types by magic bytes even if File.type lies', async () => {
    const fakePdf = new File([new TextEncoder().encode('hello world')], 'fake.pdf', {
      type: 'application/pdf',
    })
    expect(await processFile(fakePdf)).toMatchObject({
      ok: false,
      reason: 'unsupported_mime',
    })
  })

  it('rejects 6-page PDFs with pdf_too_many_pages in both scrub_only and pixel_redact modes', async () => {
    const sixPages = new File([await buildDirtyPdf({ pages: 6 })], 'long.pdf', {
      type: 'application/pdf',
    })
    expect(await processFile(sixPages)).toMatchObject({
      ok: false,
      reason: 'pdf_too_many_pages',
    })
    expect(
      await processFile(sixPages, {
        redactions: { 0: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.2 }] },
      }),
    ).toMatchObject({
      ok: false,
      reason: 'pdf_too_many_pages',
    })
  })

  it('rejects encrypted PDFs with pdf_encrypted in both scrub_only and pixel_redact modes', async () => {
    const locked = new File([await buildEncryptedPdf()], 'locked.pdf', {
      type: 'application/pdf',
    })
    expect(await processFile(locked)).toMatchObject({
      ok: false,
      reason: 'pdf_encrypted',
    })
    expect(
      await processFile(locked, {
        redactions: { 0: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.2 }] },
      }),
    ).toMatchObject({
      ok: false,
      reason: 'pdf_encrypted',
    })
  })
})

describe('processFile execution & verification', () => {
  it('scrubs a dirty PDF in scrub_only mode, preserves vector text, and verifies clean SHA-256', async () => {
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

  it('re-encodes photos, burns redaction boxes, cleans up Safari canvas & bitmap, and verifies clean output', async () => {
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

    const dirtyPhoto = new File([buildJpeg({ exif: true, comment: true })], 'id-card.jpg', {
      type: 'image/jpeg',
    })
    const res = await processFile(dirtyPhoto, {
      redactions: { 0: [{ x: 0.25, y: 0.5, w: 0.5, h: 0.25 }] },
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(res.fileName).toBe('id-card-redacted.jpg')
    expect(res.mode).toBe('pixel_redact')
    expect(res.redactionBoxCount).toBe(1)
    expect(res.after.inspection).toEqual({ ok: true })
    expect(res.after.textLayerStatus).toBe('not_applicable')
    expect(closeCalled).toBe(true)
    // Safari canvas memory release in `finally`
    expect(fakeCanvas.width).toBe(0)
    expect(fakeCanvas.height).toBe(0)
    expect(fillRectCalls).toEqual([
      { style: '#fff', rect: [0, 0, 400, 200] },
      { style: '#000', rect: [100, 100, 200, 50] },
    ])
  })
})
