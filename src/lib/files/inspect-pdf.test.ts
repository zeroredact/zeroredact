import { describe, expect, it } from 'vitest'
import { countPdfRevisions, hasPdfTextLayer, inspectPdf } from './inspect-pdf'
import { scrubPdf } from './scrub-pdf'
import { buildDirtyPdf, buildJpeg, pdfFromText } from './test-fixtures'

const reason = (r: ReturnType<typeof inspectPdf>) => (r.ok ? 'ok' : `${r.reason}:${r.detail}`)
const page = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'

describe('inspectPdf', () => {
  it('accepts a scrubbed PDF', async () => {
    const scrubbed = await scrubPdf(await buildDirtyPdf({ pages: 2 }))
    expect(inspectPdf(scrubbed.bytes)).toEqual({ ok: true })
  })

  it('rejects a dirty producer PDF', async () => {
    const dirty = await buildDirtyPdf()
    expect(inspectPdf(dirty).ok).toBe(false)
  })

  it.each([
    'Info',
    'Metadata',
    'PieceInfo',
    'JavaScript',
    'JS',
    'OpenAction',
    'AA',
    'Launch',
    'EmbeddedFile',
    'EmbeddedFiles',
    'RichMedia',
    'XFA',
    'AcroForm',
    'Annots',
    'URI',
    'Names',
    'Outlines',
    'Author',
    'Producer',
    'Creator',
    'CreationDate',
    'ModDate',
    'Title',
    'Subject',
    'Keywords',
    'LastModified',
    'ID',
    'ObjStm',
    'Encrypt',
  ])('rejects /%s', (name) => {
    expect(reason(inspectPdf(pdfFromText(`${page}<< /${name} 3 0 R >>`)))).toBe(`metadata:/${name}`)
  })

  it('decodes #XX hex-escaped forbidden names', () => {
    expect(reason(inspectPdf(pdfFromText(`${page}<< /In#66o 3 0 R >>`)))).toBe('metadata:/Info')
    expect(reason(inspectPdf(pdfFromText(`${page}<< /#4Aava#53cript 3 0 R >>`)))).toBe(
      'metadata:/JavaScript',
    )
  })

  it('rejects incremental multi-revision PDFs and counts revisions accurately', () => {
    const oneRev = pdfFromText(page)
    expect(countPdfRevisions(oneRev)).toBe(1)

    const twoRev = new Uint8Array([...oneRev, ...new TextEncoder().encode('startxref\n0\n%%EOF\n')])
    expect(countPdfRevisions(twoRev)).toBe(2)
    expect(reason(inspectPdf(twoRev))).toBe('metadata:earlier revisions')
  })

  it('detects PDF text/font layers via hasPdfTextLayer', () => {
    expect(hasPdfTextLayer(pdfFromText(page))).toBe(false)
    expect(
      hasPdfTextLayer(
        pdfFromText(
          `${page}3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
        ),
      ),
    ).toBe(true)
  })

  it('inspects embedded /DCTDecode JPEGs and rejects EXIF, XMP, IPTC, JPXDecode, or stacked filters', () => {
    const imageObject = (jpeg: Uint8Array, filter = '/Filter /DCTDecode') =>
      `${page}4 0 obj\n<< /Type /XObject /Subtype /Image ${filter} /Length ${jpeg.length} >>\nstream\n${Buffer.from(jpeg).toString('latin1')}\nendstream\nendobj\n`

    expect(inspectPdf(pdfFromText(imageObject(buildJpeg())))).toEqual({ ok: true })
    expect(reason(inspectPdf(pdfFromText(imageObject(buildJpeg({ exif: true })))))).toBe(
      'metadata:pdf image: exif',
    )
    expect(
      reason(
        inspectPdf(pdfFromText(imageObject(buildJpeg(), '/Filter [ /FlateDecode /DCTDecode ]'))),
      ),
    ).toBe('metadata:unscannable image')
    expect(reason(inspectPdf(pdfFromText(imageObject(buildJpeg(), '/Filter /JPXDecode'))))).toBe(
      'metadata:jpeg2000 image',
    )
  })
})
