import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { inspectPdf } from './inspect-pdf'
import { PdfProcessError, scrubPdf } from './scrub-pdf'
import { PLANTED, buildDirtyPdf, buildEncryptedPdf } from './test-fixtures'

const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1')

describe('scrubPdf', () => {
  it('removes all planted PDF metadata, scripts, links, attachments, and embedded JPEG EXIF', async () => {
    const dirty = await buildDirtyPdf({ pages: 2, jpegWithExif: true })
    expect(inspectPdf(dirty).ok).toBe(false)
    expect(latin1(dirty)).toContain('Exif')

    const result = await scrubPdf(dirty)
    expect(result.pageCount).toBe(2)
    expect(result.hadTextLayer).toBe(true)
    expect(inspectPdf(result.bytes)).toEqual({ ok: true })

    const text = latin1(result.bytes)
    for (const planted of Object.values(PLANTED)) expect(text).not.toContain(planted)
    for (const key of [
      '/Author',
      '/Producer',
      '/Info',
      '/Metadata',
      '/OpenAction',
      '/Annots',
      '/EmbeddedFile',
    ]) {
      expect(text).not.toContain(key)
    }
    expect(text).not.toContain('Exif')
  })

  it('preserves page count, page dimensions, and vector font layer up to 5 pages', async () => {
    const result = await scrubPdf(await buildDirtyPdf({ pages: 5 }))
    expect(result.pageCount).toBe(5)
    expect(result.hadTextLayer).toBe(true)
    const doc = await PDFDocument.load(result.bytes, { updateMetadata: false })
    expect(doc.getPageCount()).toBe(5)
    expect(doc.getPage(0).getSize()).toEqual({ width: 300, height: 200 })
    expect(latin1(result.bytes)).toContain('/BaseFont /Helvetica')
    expect(doc.getProducer()).toBeUndefined()
    expect(doc.getCreationDate()).toBeUndefined()
  })

  it('rejects a 6-page PDF with pdf_too_many_pages (Free-tier 5-page limit)', async () => {
    const sixPage = await buildDirtyPdf({ pages: 6 })
    await expect(scrubPdf(sixPage)).rejects.toMatchObject({
      name: 'PdfProcessError',
      reason: 'pdf_too_many_pages',
      pageCount: 6,
    })
  })

  it('rejects an encrypted PDF with pdf_encrypted', async () => {
    const encrypted = await buildEncryptedPdf()
    await expect(scrubPdf(encrypted)).rejects.toMatchObject({
      name: 'PdfProcessError',
      reason: 'pdf_encrypted',
    })
  })

  it('rejects malformed non-PDF bytes with pdf_unreadable', async () => {
    await expect(scrubPdf(new Uint8Array([1, 2, 3, 4]))).rejects.toBeInstanceOf(PdfProcessError)
    await expect(scrubPdf(new TextEncoder().encode('%PDF-1.4\nnonsense'))).rejects.toMatchObject({
      reason: 'pdf_unreadable',
    })
  })

  it('is deterministic and idempotent', async () => {
    const dirty = await buildDirtyPdf({ pages: 2 })
    const a = await scrubPdf(dirty)
    const b = await scrubPdf(dirty)
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true)

    const again = await scrubPdf(a.bytes)
    expect(inspectPdf(again.bytes)).toEqual({ ok: true })
  })
})
