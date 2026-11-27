import { PDFDocument, PDFName } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { inspectPdf } from './inspect-pdf'
import { PdfProcessError, scrubPdf } from './scrub-pdf'
import { PLANTED, buildDirtyPdf, buildEncryptedPdf, buildJpeg } from './test-fixtures'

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

  it('scrubs embedded JPEGs even when /Filter uses abbreviated /DCT or #XX hex escapes, and strips /VP & /OPI', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const dirtyJpg = await doc.embedJpg(buildJpeg({ exif: true }))
    const p = doc.addPage([200, 150])
    p.drawImage(dirtyJpg, { x: 10, y: 10, width: 50, height: 50 })
    p.node.set(PDFName.of('VP'), doc.context.obj([{ Type: 'Viewport' }]))
    p.node.set(PDFName.of('OPI'), doc.context.obj({ F: '/Users/secret/scan.tif' }))

    // Rewrite `/Filter /DCTDecode` in raw saved PDF to hex-escaped `/Filter /#44CT`
    const rawSaved = latin1(await doc.save({ useObjectStreams: false }))
    const hexFilterPdf = Buffer.from(
      rawSaved.replace('/Filter /DCTDecode', '/Filter /#44CT         '),
      'latin1',
    )
    expect(latin1(hexFilterPdf)).toContain('Exif')

    const scrubbed = await scrubPdf(new Uint8Array(hexFilterPdf))
    expect(inspectPdf(scrubbed.bytes)).toEqual({ ok: true })
    const outText = latin1(scrubbed.bytes)
    expect(outText).not.toContain('Exif')
    expect(outText).not.toContain('/VP')
    expect(outText).not.toContain('/OPI')
    expect(outText).not.toContain('/Users/secret/scan.tif')
  })

  it('fails closed with pdf_hidden_layers when /OCProperties is present so switched-off layers never become visible', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    doc.addPage([200, 150])
    const ocgRef = doc.context.register(doc.context.obj({ Type: 'OCG', Name: 'HiddenLayer' }))
    doc.catalog.set(
      PDFName.of('OCProperties'),
      doc.context.obj({ OCGs: [ocgRef], D: { OFF: [ocgRef] } }),
    )
    const bytes = new Uint8Array(await doc.save({ useObjectStreams: false }))

    await expect(scrubPdf(bytes)).rejects.toMatchObject({
      name: 'PdfProcessError',
      reason: 'pdf_hidden_layers',
    })
  })

  it('preserves page count, page dimensions, and vector font layer up to 25 pages', async () => {
    const result = await scrubPdf(await buildDirtyPdf({ pages: 25 }))
    expect(result.pageCount).toBe(25)
    expect(result.hadTextLayer).toBe(true)
    const doc = await PDFDocument.load(result.bytes, { updateMetadata: false })
    expect(doc.getPageCount()).toBe(25)
    expect(doc.getPage(0).getSize()).toEqual({ width: 300, height: 200 })
    expect(latin1(result.bytes)).toContain('/BaseFont /Helvetica')
    expect(doc.getProducer()).toBeUndefined()
    expect(doc.getCreationDate()).toBeUndefined()
  })

  it('rejects a 26-page PDF with pdf_too_many_pages (25-page limit)', async () => {
    const overLimit = await buildDirtyPdf({ pages: 26 })
    await expect(scrubPdf(overLimit)).rejects.toMatchObject({
      name: 'PdfProcessError',
      reason: 'pdf_too_many_pages',
      pageCount: 26,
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
