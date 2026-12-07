import { describe, expect, it } from 'vitest'
import { countPdfRevisions, hasPdfTextLayer, inspectPdf, splitPdfStreams } from './inspect-pdf.js'
import { scrubPdf } from './scrub-pdf.js'
import { buildDirtyPdf, buildJpeg, pdfFromText } from './test-fixtures.js'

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
    'SubmitForm',
    'GoToR',
    'GoToE',
    'EmbeddedFile',
    'EmbeddedFiles',
    'Filespec',
    'EF',
    'FFilter',
    'FDecodeParms',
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
    'OCProperties',
    'OC',
    'OCGs',
    'VP',
    'Measure',
    'GPTS',
    'OPI',
    'Alternates',
    'StructTreeRoot',
    'SpiderInfo',
  ])('rejects /%s', (name) => {
    expect(reason(inspectPdf(pdfFromText(`${page}<< /${name} 3 0 R >>`)))).toBe(`metadata:/${name}`)
  })

  it('decodes #XX hex-escaped forbidden names outside and inside stream dictionaries', () => {
    expect(reason(inspectPdf(pdfFromText(`${page}<< /In#66o 3 0 R >>`)))).toBe('metadata:/Info')
    expect(reason(inspectPdf(pdfFromText(`${page}<< /#4Aava#53cript 3 0 R >>`)))).toBe(
      'metadata:/JavaScript',
    )
  })

  it('is NOT blinded by `>>\\nstream\\n` or `endstream` inside PDF literal strings', () => {
    const smuggled = pdfFromText(
      `${page}3 0 obj\n<< /Fake (tricky >>\nstream\n) >>\nendobj\n4 0 obj\n<< /Author (Hidden) >>\nendobj\n5 0 obj\n<< /Other (endstream) >>\nendobj\n`,
    )
    expect(reason(inspectPdf(smuggled))).toBe('metadata:/Author')

    // Conversely, `/Author` or `startxref` inside a literal text string must not false-positive
    const benignString = pdfFromText(
      `${page}3 0 obj\n<< /Contents (Discussion of /Author and startxref in text) >>\nendobj\n`,
    )
    expect(inspectPdf(benignString)).toEqual({ ok: true })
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

  it('inspects embedded /DCTDecode, abbreviated /DCT, #XX hex-escaped filters, JPXDecode, and inline images', () => {
    const imageObject = (jpeg: Uint8Array, filter = '/Filter /DCTDecode') =>
      `${page}4 0 obj\n<< /Type /XObject /Subtype /Image ${filter} /Length ${jpeg.length} >>\nstream\n${Buffer.from(jpeg).toString('latin1')}\nendstream\nendobj\n`

    expect(inspectPdf(pdfFromText(imageObject(buildJpeg())))).toEqual({ ok: true })
    expect(inspectPdf(pdfFromText(imageObject(buildJpeg(), '/Filter /DCT')))).toEqual({ ok: true })
    expect(reason(inspectPdf(pdfFromText(imageObject(buildJpeg({ exif: true })))))).toBe(
      'metadata:pdf image: exif',
    )
    expect(
      reason(inspectPdf(pdfFromText(imageObject(buildJpeg({ exif: true }), '/Filter /DCT')))),
    ).toBe('metadata:pdf image: exif')
    // Hex-escaped `/#44CTDecode` and `/#4A#50#58Decode`
    expect(
      reason(
        inspectPdf(pdfFromText(imageObject(buildJpeg({ exif: true }), '/Filter /#44CTDecode'))),
      ),
    ).toBe('metadata:pdf image: exif')
    expect(
      reason(inspectPdf(pdfFromText(imageObject(buildJpeg(), '/Filter /#4A#50#58Decode')))),
    ).toBe('metadata:jpeg2000 image')
    expect(
      reason(
        inspectPdf(pdfFromText(imageObject(buildJpeg(), '/Filter [ /FlateDecode /DCTDecode ]'))),
      ),
    ).toBe('metadata:unscannable image')
    expect(reason(inspectPdf(pdfFromText(imageObject(buildJpeg(), '/Filter /JPXDecode'))))).toBe(
      'metadata:jpeg2000 image',
    )

    // Inline JPEG inside content stream (`BI ... /F /DCT ... ID`)
    const inlineJpegStream = `q BI /W 1 /H 1 /CS /RGB /BPC 8 /F /DCT ID ${Buffer.from(buildJpeg({ exif: true })).toString('latin1')} EI Q`
    const inlinePdf = pdfFromText(
      `${page}4 0 obj\n<< /Length ${inlineJpegStream.length} >>\nstream\n${inlineJpegStream}\nendstream\nendobj\n`,
    )
    expect(reason(inspectPdf(inlinePdf))).toBe('metadata:inline image')
  })

  it('splitPdfStreams preserves comments, %%EOF, literal strings, hex strings, and stream bodies across slices', () => {
    const raw =
      '%PDF-1.4\n' +
      '% comment with /Author (unclosed\n' +
      '1 0 obj\n<< /Type /Catalog /Note (nested (parens) and \\) escaped) /Hex <4142> >>\nendobj\n' +
      '2 0 obj\n<< /Length 5 >>\nstream\nhello\nendstream\nendobj\n' +
      'trailer\n<< /Root 1 0 R >>\nstartxref\n0\n%%EOF\n'
    const parts = splitPdfStreams(raw)
    expect(parts).not.toBeNull()
    expect(parts!.streams).toHaveLength(1)
    expect(parts!.streams[0]!.dict).toBe('<< /Length 5 >>')
    expect(raw.slice(parts!.streams[0]!.start, parts!.streams[0]!.end)).toBe('hello')
    const joined = parts!.segments.join('\n')
    expect(joined).toContain('/Note ()')
    expect(joined).toContain('/Hex <>')
    expect(joined).toContain('%%EOF')
    expect(joined).not.toContain('comment with /Author')
    expect(joined).not.toContain('hello')
  })
})
