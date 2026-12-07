import { PDFDocument, PDFName, PDFString } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { inspectPdf } from './inspect-pdf.js'
import { PdfProcessError, isEncryptedPdfBytes, scrubPdf } from './scrub-pdf.js'
import {
  PLANTED,
  buildDirtyPdf,
  buildEncryptedPdf,
  buildJpeg,
  pdfFromText,
} from './test-fixtures.js'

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

  it('detects direct /Encrypt << ... >> dicts and ignores /Encrypt inside stream bodies or literal strings', async () => {
    const encrypted = await buildEncryptedPdf()
    expect(isEncryptedPdfBytes(encrypted)).toBe(true)

    const directEncrypt = pdfFromText(
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n',
    )
    const directText = latin1(directEncrypt).replace(
      '/Root 1 0 R',
      '/Root 1 0 R /Encrypt << /Filter /Standard /V 2 >>',
    )
    expect(isEncryptedPdfBytes(new Uint8Array(Buffer.from(directText, 'latin1')))).toBe(true)

    const streamBody = 'BT /F1 12 Tf (/Encrypt 1 0 R) Tj ET\n/Encrypt 1 0 R'
    const benignStreamPdf = pdfFromText(
      `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n3 0 obj\n<< /Length ${streamBody.length} >>\nstream\n${streamBody}\nendstream\nendobj\n`,
    )
    expect(isEncryptedPdfBytes(benignStreamPdf)).toBe(false)

    const benignStringPdf = pdfFromText(
      '1 0 obj\n<< /Type /Catalog /Note (/Encrypt 1 0 R) >>\nendobj\n',
    )
    expect(isEncryptedPdfBytes(benignStringPdf)).toBe(false)
  })

  it('fails closed on inline/nested /OC inside /Resources and strips nested /OPI, /Filespec, and /EF keys', async () => {
    const docLayer = await PDFDocument.create({ updateMetadata: false })
    const layeredPage = docLayer.addPage([200, 150])
    layeredPage.node.set(
      PDFName.of('Resources'),
      docLayer.context.obj({
        Properties: { MC0: { OC: { Type: 'OCG', Name: 'NestedLayer' } } },
      }),
    )
    const layeredBytes = new Uint8Array(await docLayer.save({ useObjectStreams: false }))
    await expect(scrubPdf(layeredBytes)).rejects.toMatchObject({
      name: 'PdfProcessError',
      reason: 'pdf_hidden_layers',
    })

    const docNested = await PDFDocument.create({ updateMetadata: false })
    const p = docNested.addPage([200, 150])
    p.node.set(
      PDFName.of('Resources'),
      docNested.context.obj({
        Properties: {
          P0: {
            OPI: { F: '/Users/secret/nested.tif' },
            Measure: { Subtype: 'RL' },
            Filespec: { EF: { F: PDFString.of('nested.bin') }, FFilter: 'FlateDecode' },
          },
        },
      }),
    )
    const nestedBytes = new Uint8Array(await docNested.save({ useObjectStreams: false }))
    const scrubbed = await scrubPdf(nestedBytes)
    expect(inspectPdf(scrubbed.bytes)).toEqual({ ok: true })
    const outText = latin1(scrubbed.bytes)
    expect(outText).not.toContain('/OPI')
    expect(outText).not.toContain('/Measure')
    expect(outText).not.toContain('/Filespec')
    expect(outText).not.toContain('/EF')
    expect(outText).not.toContain('/FFilter')
  })

  it('fails closed on non-Image streams with unsupported filters or corrupt deflate, while allowing /Subtype /Image FlateDecode', async () => {
    // Unsupported filter on a page content stream -> fail closed
    const docBadFilter = await PDFDocument.create({ updateMetadata: false })
    const p1 = docBadFilter.addPage([200, 150])
    const badContentRef = docBadFilter.context.register(
      docBadFilter.context.stream('q Q', { Filter: 'ASCII85Decode' }),
    )
    p1.node.set(PDFName.of('Contents'), badContentRef)
    const badFilterBytes = new Uint8Array(await docBadFilter.save({ useObjectStreams: false }))
    await expect(scrubPdf(badFilterBytes)).rejects.toMatchObject({
      name: 'PdfProcessError',
      reason: 'pdf_unreadable',
    })

    // Corrupt FlateDecode on a page content stream -> fail closed
    const docBadFlate = await PDFDocument.create({ updateMetadata: false })
    const p2 = docBadFlate.addPage([200, 150])
    const corruptStreamRef = docBadFlate.context.register(
      docBadFlate.context.stream(new Uint8Array([0xff, 0x00, 0xde, 0xad]), {
        Filter: 'FlateDecode',
      }),
    )
    p2.node.set(PDFName.of('Contents'), corruptStreamRef)
    const badFlateBytes = new Uint8Array(await docBadFlate.save({ useObjectStreams: false }))
    await expect(scrubPdf(badFlateBytes)).rejects.toMatchObject({
      name: 'PdfProcessError',
      reason: 'pdf_unreadable',
    })

    // Raster image stream (`/Subtype /Image /Filter /FlateDecode`) -> skipped & passes
    const docImg = await PDFDocument.create({ updateMetadata: false })
    const p3 = docImg.addPage([200, 150])
    const pngImg = await docImg.embedPng(
      new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0,
        0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0x90, 0x77, 0x53, 0xde, 0, 0, 0, 12, 0x49, 0x44, 0x41,
        0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd,
        0x8d, 0xb0, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
      ]),
    )
    p3.drawImage(pngImg, { x: 0, y: 0, width: 10, height: 10 })
    const imgBytes = new Uint8Array(await docImg.save({ useObjectStreams: false }))
    const scrubbedImg = await scrubPdf(imgBytes)
    expect(inspectPdf(scrubbedImg.bytes)).toEqual({ ok: true })
  })
})
