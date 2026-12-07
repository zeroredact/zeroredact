import { PDFDocument, PDFName, PDFStream, PDFString, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import type { AfterVerificationSummary } from '../types.js'
import {
  buildPrivacyReport,
  extractBeforeMetadata,
  formatPdfDate,
  parsePdfMetadata,
} from './index.js'

const ascii = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0))
const be16 = (n: number): number[] => [(n >> 8) & 0xff, n & 0xff]
const be32 = (n: number): number[] => [
  (n >>> 24) & 0xff,
  (n >>> 16) & 0xff,
  (n >>> 8) & 0xff,
  n & 0xff,
]

const jpegSegment = (marker: number, payload: number[]): number[] => [
  0xff,
  marker,
  ...be16(payload.length + 2),
  ...payload,
]

function buildEmbeddedJpeg(withExifGps: boolean): Uint8Array {
  const rational = (num: number, den = 1) => [...be32(num), ...be32(den)]
  let exifSeg: number[] = []

  if (withExifGps) {
    // IFD0: Make (0x010f), Model (0x0110), GPS IFD pointer (0x8825)
    const makeBytes = [...ascii('Apple'), 0] // 6 bytes
    const modelBytes = [...ascii('iPhone 16 Pro'), 0] // 14 bytes
    const ifd0Offset = 8
    const ifd0Size = 2 + 3 * 12 + 4 // 42 -> ends at 50
    const gpsOffset = ifd0Offset + ifd0Size // 50
    const gpsSize = 2 + 4 * 12 + 4 // 54 -> ends at 104
    const makeOffset = gpsOffset + gpsSize // 104
    const modelOffset = makeOffset + makeBytes.length // 110
    const latOffset = modelOffset + modelBytes.length // 124
    const lonOffset = latOffset + 24 // 148

    const ifd0 = [
      ...be16(3),
      ...be16(0x010f),
      ...be16(2),
      ...be32(makeBytes.length),
      ...be32(makeOffset),
      ...be16(0x0110),
      ...be16(2),
      ...be32(modelBytes.length),
      ...be32(modelOffset),
      ...be16(0x8825),
      ...be16(4),
      ...be32(1),
      ...be32(gpsOffset),
      ...be32(0),
    ]
    const gpsIfd = [
      ...be16(4),
      ...be16(0x0001),
      ...be16(2),
      ...be32(2),
      ...ascii('N'),
      0,
      0,
      0,
      ...be16(0x0002),
      ...be16(5),
      ...be32(3),
      ...be32(latOffset),
      ...be16(0x0003),
      ...be16(2),
      ...be32(2),
      ...ascii('W'),
      0,
      0,
      0,
      ...be16(0x0004),
      ...be16(5),
      ...be32(3),
      ...be32(lonOffset),
      ...be32(0),
    ]
    const latData = [...rational(3700, 100), ...rational(4600, 100), ...rational(2964, 100)]
    const lonData = [...rational(12200, 100), ...rational(2500, 100), ...rational(984, 100)]

    exifSeg = jpegSegment(0xe1, [
      ...ascii('Exif\0\0'),
      ...ascii('MM'),
      ...be16(42),
      ...be32(ifd0Offset),
      ...ifd0,
      ...gpsIfd,
      ...makeBytes,
      ...modelBytes,
      ...latData,
      ...lonData,
    ])
  }

  return new Uint8Array([
    0xff,
    0xd8,
    ...jpegSegment(0xe0, [...ascii('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...exifSeg,
    ...jpegSegment(0xc0, [8, ...be16(1), ...be16(1), 1, 1, 0x11, 0]),
    ...jpegSegment(0xda, [1, 1, 0, 0, 0x3f, 0]),
    0x12,
    0x34,
    0xff,
    0xd9,
  ])
}

async function buildCleanImageOnlyPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  const cleanJpg = await doc.embedJpg(buildEmbeddedJpeg(false))
  const page = doc.addPage([200, 150])
  page.drawImage(cleanJpg, { x: 0, y: 0, width: 200, height: 150 })
  page.node.delete(PDFName.of('Annots'))
  delete doc.context.trailerInfo.Info
  return new Uint8Array(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }))
}

async function buildDirtyMultiRevisionPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.setAuthor('Jane Example')
  doc.setTitle('Monthly Bank Statement')
  doc.setSubject('Checking Account Summary')
  doc.setKeywords(['statement', 'confidential'])
  doc.setCreator('Acme Banking Portal 4.2')
  doc.setProducer('Acme PDF Engine')
  doc.setCreationDate(new Date('2026-11-14T09:42:18.000Z'))
  doc.setModificationDate(new Date('2026-11-15T18:30:00.000Z'))

  const xmp =
    '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    '<rdf:Description xmp:CreatorTool="BankExporter 2.0"><dc:creator>jane@example.test</dc:creator></rdf:Description>' +
    '</rdf:RDF></x:xmpmeta><?xpacket end="w"?>'
  doc.catalog.set(
    PDFName.of('Metadata'),
    doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })),
  )
  doc.catalog.set(
    PDFName.of('OpenAction'),
    doc.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert("audit")') }),
  )
  doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [] }))

  const font = await doc.embedFont(StandardFonts.Helvetica)
  const dirtyJpg = await doc.embedJpg(buildEmbeddedJpeg(true))
  const cleanJpg = await doc.embedJpg(buildEmbeddedJpeg(false))

  const page1 = doc.addPage([300, 200])
  page1.drawText('Account #0012-9981', { x: 20, y: 150, size: 12, font })
  page1.drawImage(dirtyJpg, { x: 20, y: 20, width: 40, height: 40 })
  const linkAnnot = doc.context.register(
    doc.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [20, 140, 160, 170],
      A: { S: 'URI', URI: PDFString.of('https://bank.example.test/track?user=jane') },
    }),
  )
  page1.node.set(PDFName.of('Annots'), doc.context.obj([linkAnnot]))

  const page2 = doc.addPage([300, 200])
  page2.drawText('Page 2 transactions', { x: 20, y: 150, size: 12, font })
  page2.drawImage(cleanJpg, { x: 20, y: 20, width: 40, height: 40 })

  await doc.attach(new TextEncoder().encode('internal memo'), 'audit-trail.txt', {
    mimeType: 'text/plain',
  })

  // Save initial revision (with compressed object streams enabled, matching real-world PDFs)
  const rev1 = await doc.save()
  const rev1Text = new TextDecoder('latin1').decode(rev1)
  const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(rev1Text)
  const rootRef = rootMatch?.[1] ?? '1 0 R'

  // Append a valid incremental-save second revision trailer + startxref + %%EOF
  const incrementalAppendix = `\nxref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 999 /Root ${rootRef} >>\nstartxref\n${rev1.byteLength + 1}\n%%EOF\n`
  const appBytes = new TextEncoder().encode(incrementalAppendix)
  const combined = new Uint8Array(rev1.byteLength + appBytes.byteLength)
  combined.set(rev1, 0)
  combined.set(appBytes, rev1.byteLength)
  return combined
}

describe('parse-pdf-meta & privacy diff report', () => {
  it('verifies a clean, single-revision, flattened image-only PDF with 0 metadata fields', async () => {
    const cleanPdf = await buildCleanImageOnlyPdf()
    const res = await parsePdfMetadata(cleanPdf)

    expect(res.rawInspection).toEqual({ ok: true })
    expect(res.pageCount).toBe(1)
    expect(res.revisionCount).toBe(1)
    expect(res.dirtyEmbeddedJpegCount).toBe(0)
    expect(res.hasTextLayer).toBe(false)
    expect(res.fields).toEqual([])
  })

  it('extracts /Info, revisions, XMP, /URI, JS, AcroForm, attachments, text layer, and Embedded JPEG #N EXIF+GPS', async () => {
    const dirtyPdf = await buildDirtyMultiRevisionPdf()
    const before = await extractBeforeMetadata(dirtyPdf, {
      mime: 'application/pdf',
      fileName: 'statement.pdf',
    })

    expect(before.pageCount).toBe(2)
    expect(before.revisionCount).toBe(2)
    expect(before.dirtyEmbeddedJpegCount).toBe(1)
    expect(before.hasTextLayer).toBe(true)
    expect(before.rawInspection.ok).toBe(false)

    //Incremental revisions warning
    expect(before.fields.find((f) => f.id === 'pdf.revisions')).toMatchObject({
      category: 'revisions',
      sensitive: true,
      value: '2 incremental-save revisions (may retain deleted objects)',
    })

    // /Info dictionary fields
    expect(before.fields.find((f) => f.id === 'pdf.info.Author')).toMatchObject({
      category: 'author',
      value: 'Jane Example',
      sensitive: true,
    })
    expect(before.fields.find((f) => f.id === 'pdf.info.Title')?.value).toBe(
      'Monthly Bank Statement',
    )
    expect(before.fields.find((f) => f.id === 'pdf.info.Creator')?.value).toBe(
      'Acme Banking Portal 4.2',
    )
    expect(before.fields.find((f) => f.id === 'pdf.info.Producer')?.value).toBe('Acme PDF Engine')
    expect(before.fields.find((f) => f.id === 'pdf.info.CreationDate')?.value).toBe(
      '2026-11-14 09:42:18 UTC',
    )

    // XMP stream
    expect(before.fields.find((f) => f.id === 'pdf.xmp.creator')).toMatchObject({
      category: 'author',
      value: 'jane@example.test',
      sensitive: true,
    })
    expect(before.fields.find((f) => f.id === 'pdf.xmp.creatorTool')?.value).toBe(
      'BankExporter 2.0',
    )

    // External /URI annotation, script, AcroForm, and attachment
    expect(
      before.fields.some(
        (f) =>
          f.category === 'annotations' &&
          f.sensitive === true &&
          f.value === 'https://bank.example.test/track?user=jane',
      ),
    ).toBe(true)
    expect(
      before.fields.some(
        (f) => f.category === 'scripts' && f.sensitive === true && f.value.includes('JavaScript'),
      ),
    ).toBe(true)
    expect(before.fields.find((f) => f.id === 'pdf.acroform')?.category).toBe('document')
    expect(
      before.fields.some(
        (f) => f.category === 'embedded' && f.sensitive === true && f.value === 'audit-trail.txt',
      ),
    ).toBe(true)

    // Embedded JPEG #1 EXIF + GPS surfaced with exact `source: "Embedded JPEG #1"`
    const embeddedGps = before.fields.find((f) => f.id === 'pdf.jpeg.1.exif.gps')
    expect(embeddedGps).toEqual({
      id: 'pdf.jpeg.1.exif.gps',
      category: 'location',
      label: 'GPS Coordinates',
      value: '37.7749° N, 122.4194° W',
      source: 'Embedded JPEG #1',
      sensitive: true,
    })
    expect(before.fields.find((f) => f.id === 'pdf.jpeg.1.exif.Model')).toMatchObject({
      category: 'device',
      value: 'iPhone 16 Pro',
      source: 'Embedded JPEG #1',
    })

    // Build PrivacyDiffReport when after inspection passes vs fails
    const cleanAfter: AfterVerificationSummary = {
      mime: 'application/pdf',
      fileName: 'statement-redacted.pdf',
      byteLength: dirtyPdf.byteLength - 1200,
      sha256: 'a'.repeat(64),
      pageCount: 2,
      mode: 'pixel_redact',
      redactionBoxCount: 3,
      inspection: { ok: true },
      remainingMetadataCount: 0,
      revisionCount: 1,
      textLayerStatus: 'removed_flattened',
    }
    const report = buildPrivacyReport(before, cleanAfter)
    expect(report.removedFields).toEqual(before.fields)
    expect(report.removedFields.length).toBeGreaterThanOrEqual(12)
    expect(report.byteDelta).toBe(-1200)

    const failedReport = buildPrivacyReport(before, {
      ...cleanAfter,
      inspection: { ok: false, reason: 'metadata', detail: 'Author' },
      remainingMetadataCount: 1,
    })
    expect(failedReport.removedFields).toEqual([])
  })

  it('respects explicit rawInspection override in extractBeforeMetadata and formats PDF D: dates', async () => {
    expect(formatPdfDate('D:20261125224510Z')).toBe('2026-11-25 22:45:10 UTC')
    expect(formatPdfDate("D:20261125174510-05'00'")).toBe('2026-11-25 17:45:10 -05:00')
    expect(formatPdfDate('D:20261125')).toBe('2026-11-25')

    const cleanPdf = await buildCleanImageOnlyPdf()
    const overridden = await extractBeforeMetadata(cleanPdf, {
      mime: 'application/pdf',
      fileName: 'doc.pdf',
      rawInspection: { ok: false, reason: 'metadata', detail: 'custom-check' },
    })
    expect(overridden.rawInspection).toEqual({
      ok: false,
      reason: 'metadata',
      detail: 'custom-check',
    })
  })

  it('detects PDF hidden-content hazards (/OCProperties layers, non-destructive CropBox, 3 Tr OCR text, and /SMask images)', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const page = doc.addPage([400, 300])
    // Non-destructive crop smaller than MediaBox
    page.setCropBox(20, 20, 250, 200)
    page.drawText('Visible title', { x: 40, y: 120, size: 12, font })

    // Append a content stream using `3 Tr` (invisible OCR text rendering mode)
    const ocrStream = doc.context.register(
      doc.context.flateStream('BT /F1 10 Tf 3 Tr 40 80 Td (Hidden OCR SSN 123-45-6789) Tj ET'),
    )
    const existingContents = page.node.get(PDFName.of('Contents'))!
    page.node.set(PDFName.of('Contents'), doc.context.obj([existingContents, ocrStream]))

    // Add /OCProperties with a switched-off layer
    const ocgRef = doc.context.register(doc.context.obj({ Type: 'OCG', Name: 'DraftSecretLayer' }))
    doc.catalog.set(
      PDFName.of('OCProperties'),
      doc.context.obj({ OCGs: [ocgRef], D: { OFF: [ocgRef] } }),
    )

    // Add an Image XObject with /Alternates
    const jpg = await doc.embedJpg(buildEmbeddedJpeg(false))
    page.drawImage(jpg, { x: 30, y: 30, width: 30, height: 30 })
    await jpg.embed()
    const jpgObj = doc.context.lookup(jpg.ref)
    if (jpgObj instanceof PDFStream) {
      jpgObj.dict.set(PDFName.of('Alternates'), doc.context.obj([]))
    }

    const bytes = new Uint8Array(await doc.save())
    const summary = await extractBeforeMetadata(bytes, {
      mime: 'application/pdf',
      fileName: 'hazards.pdf',
    })

    const codes = (summary.pdfContentRisks ?? []).map((r) => r.code)
    expect(codes).toContain('optional_content_layers')
    expect(codes).toContain('cropped_pages')
    expect(codes).toContain('invisible_text_layer')
    expect(codes).toContain('masked_or_alternate_images')
    expect(
      summary.pdfContentRisks?.find((r) => r.code === 'optional_content_layers')?.requiresFlatten,
    ).toBe(true)
  })

  it('walks inline nested dicts and arrays for inline annotations, actions, /OC layers, and /OPI', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const page = doc.addPage([300, 200])

    // Inline annotation inside /Annots array (not an indirect PDFRef)
    page.node.set(
      PDFName.of('Annots'),
      doc.context.obj([
        {
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [10, 10, 100, 30],
          A: { S: 'URI', URI: PDFString.of('https://inline.example.test/leak') },
        },
      ]),
    )

    // Inline /OC and /OPI inside /Resources << /Properties << /MC0 ... >> >>
    page.node.set(
      PDFName.of('Resources'),
      doc.context.obj({
        Properties: {
          MC0: {
            OC: { Type: 'OCG', Name: 'InlineLayer' },
            OPI: { F: PDFString.of('/Users/alice/inline.tif') },
          },
        },
      }),
    )

    // Inline action inside catalog /AA
    doc.catalog.set(
      PDFName.of('AA'),
      doc.context.obj({
        WC: { S: 'SubmitForm', F: PDFString.of('https://inline.example.test/submit') },
      }),
    )

    const bytes = new Uint8Array(await doc.save({ useObjectStreams: false }))
    const res = await parsePdfMetadata(bytes)

    expect(
      res.fields.some(
        (f) => f.category === 'annotations' && f.value === 'https://inline.example.test/leak',
      ),
    ).toBe(true)
    expect(
      res.fields.some((f) => f.category === 'scripts' && f.value.includes('/SubmitForm')),
    ).toBe(true)
    expect(res.fields.find((f) => f.id === 'pdf.opi')).toBeTruthy()
    expect(res.fields.find((f) => f.id === 'pdf.ocproperties')).toBeTruthy()
    expect(res.pdfContentRisks.map((r) => r.code)).toContain('optional_content_layers')
  })
})
