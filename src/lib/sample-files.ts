import { loadPdfLib } from '@zeroredact/core'

// Built-in in-memory dirty sample generators for instant one-click evaluation without uploading
// or selecting personal files. Every name, number, and GPS coordinate is fictional.

export const SAMPLE_DIRTY_PHOTO_NAME = 'sample-receipt-with-gps.jpg'
export const SAMPLE_DIRTY_PDF_NAME = 'sample-statement-dirty.pdf'

const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff]
const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
const asciiBytes = (s: string) => Array.from(s, (c) => c.charCodeAt(0))

const jpegSegment = (marker: number, payload: number[]) => [
  0xff,
  marker,
  ...u16(payload.length + 2),
  ...payload,
]

type IfdRawEntry = {
  tag: number
  type: 2 | 4 | 5 // 2 = ASCII, 4 = LONG, 5 = RATIONAL
  count: number
  inlineOrData:
    { inline: true; bytes: [number, number, number, number] } | { inline: false; data: number[] }
}

function asciiEntry(tag: number, value: string): IfdRawEntry {
  const bytes = [...asciiBytes(value), 0]
  if (bytes.length <= 4) {
    const padded: [number, number, number, number] = [
      bytes[0] ?? 0,
      bytes[1] ?? 0,
      bytes[2] ?? 0,
      bytes[3] ?? 0,
    ]
    return { tag, type: 2, count: bytes.length, inlineOrData: { inline: true, bytes: padded } }
  }
  return { tag, type: 2, count: bytes.length, inlineOrData: { inline: false, data: bytes } }
}

function longEntry(tag: number, value: number): IfdRawEntry {
  const b = u32(value)
  return {
    tag,
    type: 4,
    count: 1,
    inlineOrData: { inline: true, bytes: [b[0]!, b[1]!, b[2]!, b[3]!] },
  }
}

function rationalEntry(tag: number, pairs: Array<[number, number]>): IfdRawEntry {
  return {
    tag,
    type: 5,
    count: pairs.length,
    inlineOrData: {
      inline: false,
      data: pairs.flatMap(([num, den]) => [...u32(num), ...u32(den)]),
    },
  }
}

function serializeIfd(
  entries: IfdRawEntry[],
  ifdOffset: number,
): { bytes: number[]; endOffset: number } {
  const sorted = [...entries].sort((a, b) => a.tag - b.tag)
  const headerAndTableLen = 2 + sorted.length * 12 + 4
  let dataOffset = ifdOffset + headerAndTableLen
  const table: number[] = [...u16(sorted.length)]
  const heap: number[] = []

  for (const entry of sorted) {
    table.push(...u16(entry.tag), ...u16(entry.type), ...u32(entry.count))
    if (entry.inlineOrData.inline) {
      table.push(...entry.inlineOrData.bytes)
    } else {
      table.push(...u32(dataOffset))
      const padded =
        entry.inlineOrData.data.length % 2 === 1
          ? [...entry.inlineOrData.data, 0]
          : entry.inlineOrData.data
      heap.push(...padded)
      dataOffset += padded.length
    }
  }
  table.push(...u32(0)) // next IFD pointer = 0
  return { bytes: [...table, ...heap], endOffset: dataOffset }
}

/**
 * Builds a complete big-endian (`MM`) APP1 Exif payload with:
 * - Make: `"Apple"`, Model: `"iPhone 16 Pro"`, Software: `"iOS 19.2"`, Artist: `"Jane Sample"`
 * - DateTime / DateTimeOriginal: `"2026:11:14 09:42:18"`
 * - GPS: `37.7749° N, 122.4194° W` (`37° 46' 29.64" N`, `122° 25' 9.84" W`)
 */
export function buildSampleExifPayload(): number[] {
  const ifd0Offset = 8

  const exifSubEntries: IfdRawEntry[] = [
    asciiEntry(0x9003, '2026:11:14 09:42:18'), // DateTimeOriginal
    asciiEntry(0x9004, '2026:11:14 09:42:18'), // DateTimeDigitized
    asciiEntry(0xa434, 'iPhone 16 Pro back triple camera 6.765mm f/1.78'), // LensModel
  ]

  const gpsEntries: IfdRawEntry[] = [
    asciiEntry(0x0001, 'N'), // GPSLatitudeRef
    rationalEntry(0x0002, [
      [37, 1],
      [46, 1],
      [2964, 100],
    ]), // 37 + 46/60 + 29.64/3600 = 37.7749
    asciiEntry(0x0003, 'W'), // GPSLongitudeRef
    rationalEntry(0x0004, [
      [122, 1],
      [25, 1],
      [984, 100],
    ]), // 122 + 25/60 + 9.84/3600 = 122.4194
    rationalEntry(0x0006, [[16, 1]]), // GPSAltitude = 16m
  ]

  // Pass 1 to measure IFD0 exact byte length so pointers to SubIFD and GPS IFD are exact.
  const dummyIfd0 = serializeIfd(
    [
      asciiEntry(0x010f, 'Apple'),
      asciiEntry(0x0110, 'iPhone 16 Pro'),
      asciiEntry(0x0131, 'iOS 19.2'),
      asciiEntry(0x0132, '2026:11:14 09:42:18'),
      asciiEntry(0x013b, 'Jane Sample'),
      longEntry(0x8769, 0),
      longEntry(0x8825, 0),
    ],
    ifd0Offset,
  )

  const exifSubOffset = dummyIfd0.endOffset
  const serializedExifSub = serializeIfd(exifSubEntries, exifSubOffset)
  const gpsOffset = serializedExifSub.endOffset
  const serializedGps = serializeIfd(gpsEntries, gpsOffset)

  const serializedIfd0 = serializeIfd(
    [
      asciiEntry(0x010f, 'Apple'),
      asciiEntry(0x0110, 'iPhone 16 Pro'),
      asciiEntry(0x0131, 'iOS 19.2'),
      asciiEntry(0x0132, '2026:11:14 09:42:18'),
      asciiEntry(0x013b, 'Jane Sample'),
      longEntry(0x8769, exifSubOffset),
      longEntry(0x8825, gpsOffset),
    ],
    ifd0Offset,
  )

  return [
    ...asciiBytes('Exif'),
    0,
    0,
    ...asciiBytes('MM'),
    ...u16(0x002a),
    ...u32(ifd0Offset),
    ...serializedIfd0.bytes,
    ...serializedExifSub.bytes,
    ...serializedGps.bytes,
  ]
}

/** Valid decodable minimal 1x1 baseline JPEG for non-DOM environments (e.g. Vitest in Node). */
function buildFallbackCleanJpeg(): Uint8Array<ArrayBuffer> {
  // Standard minimal valid 1x1 grayscale JPEG with DQT, SOF0, DHT, SOS, and scan byte.
  const dqt = [
    0x00, 16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57,
    69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81,
    104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
  ]
  const dhtDc = [
    0x00, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
  ]
  const dhtAc = [0x10, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x00]
  return new Uint8Array([
    0xff,
    0xd8,
    ...jpegSegment(0xe0, [...asciiBytes('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...jpegSegment(0xdb, dqt),
    ...jpegSegment(0xc0, [8, ...u16(1), ...u16(1), 1, 1, 0x11, 0]),
    ...jpegSegment(0xc4, dhtDc),
    ...jpegSegment(0xc4, dhtAc),
    ...jpegSegment(0xda, [1, 1, 0x00, 0, 63, 0]),
    0x7f,
    0xff,
    0xd9,
  ])
}

async function renderSampleReceiptJpeg(): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof document === 'undefined') return buildFallbackCleanJpeg()
  const canvas = document.createElement('canvas')
  try {
    canvas.width = 720
    canvas.height = 900
    const ctx = canvas.getContext('2d')
    if (!ctx) return buildFallbackCleanJpeg()

    // Warm desk backdrop + crisp paper receipt
    ctx.fillStyle = '#e7e5e4'
    ctx.fillRect(0, 0, 720, 900)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(48, 40, 624, 820)
    ctx.strokeStyle = '#d6d3d1'
    ctx.lineWidth = 2
    ctx.strokeRect(48, 40, 624, 820)

    // Header bar
    ctx.fillStyle = '#1c1917'
    ctx.fillRect(48, 40, 624, 88)
    ctx.fillStyle = '#fafaf9'
    ctx.font = 'bold 22px ui-sans-serif, system-ui, sans-serif'
    ctx.fillText('HARBORVIEW CLINIC — PATIENT RECEIPT', 84, 82)
    ctx.fillStyle = '#fdba74'
    ctx.font = '14px ui-monospace, monospace'
    ctx.fillText('SAMPLE PHOTO WITH GPS + CAMERA EXIF EMBEDDED', 84, 108)

    // Mock sensitive block (ideal target for drawing black redaction boxes)
    ctx.fillStyle = '#fef2f2'
    ctx.fillRect(84, 156, 552, 186)
    ctx.strokeStyle = '#fca5a5'
    ctx.lineWidth = 1.5
    ctx.strokeRect(84, 156, 552, 186)

    ctx.fillStyle = '#991b1b'
    ctx.font = 'bold 13px ui-sans-serif, system-ui, sans-serif'
    ctx.fillText('PATIENT & BILLING IDENTIFIERS (DRAG OVER TO REDACT)', 104, 184)

    ctx.fillStyle = '#1c1917'
    ctx.font = '16px ui-monospace, monospace'
    const identifiers: Array<[string, string]> = [
      ['Patient Name:', 'Jane Sample'],
      ['Member ID:', 'FAKE-0000-1234'],
      ['Home Address:', '123 Fake Street, Sampletown, ZZ 00000'],
      ['Payment Card:', 'VISA •••• 0000 (Auth 000000)'],
    ]
    identifiers.forEach(([label, value], idx) => {
      const y = 218 + idx * 30
      ctx.fillText(label, 104, y)
      // maxWidth keeps text inside the box even when the fallback monospace font is wider.
      ctx.fillText(value, 244, y, 372)
    })

    // Line items
    ctx.fillStyle = '#57534e'
    ctx.font = 'bold 14px ui-sans-serif, system-ui, sans-serif'
    ctx.fillText('DESCRIPTION', 84, 392)
    ctx.fillText('AMOUNT', 556, 392)
    ctx.strokeStyle = '#e7e5e4'
    ctx.beginPath()
    ctx.moveTo(84, 404)
    ctx.lineTo(636, 404)
    ctx.stroke()

    const rows: Array<[string, string]> = [
      ['Outpatient Consultation (CPT 99214)', '$165.00'],
      ['Diagnostic Lab Panel — Comprehensive', '$55.00'],
      ['Facility & Records Fee', '$25.00'],
    ]
    ctx.fillStyle = '#1c1917'
    ctx.font = '16px ui-sans-serif, system-ui, sans-serif'
    rows.forEach(([label, price], idx) => {
      const y = 442 + idx * 42
      ctx.fillText(label, 84, y)
      ctx.fillText(price, 556, y)
    })

    ctx.strokeStyle = '#1c1917'
    ctx.beginPath()
    ctx.moveTo(84, 576)
    ctx.lineTo(636, 576)
    ctx.stroke()

    ctx.font = 'bold 20px ui-sans-serif, system-ui, sans-serif'
    ctx.fillText('TOTAL PAID (2026-11-14)', 84, 612)
    ctx.fillText('$245.00', 546, 612)

    ctx.fillStyle = '#78716c'
    ctx.font = '14px ui-sans-serif, system-ui, sans-serif'
    ctx.fillText(
      'Fictional sample generated locally in memory. Hidden APP1 Exif carries GPS',
      84,
      790,
    )
    ctx.fillText('37.7749° N, 122.4194° W and iPhone 16 Pro camera tags.', 84, 814)

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.92),
    )
    if (!blob) return buildFallbackCleanJpeg()
    return new Uint8Array(await blob.arrayBuffer())
  } catch {
    return buildFallbackCleanJpeg()
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

/** Splices APP1 Exif (with GPS + camera + artist tags) and a JPEG COM comment after SOI (`0xFFD8`). */
function injectSampleJpegMetadata(cleanJpeg: Uint8Array): Uint8Array<ArrayBuffer> {
  const exifSeg = jpegSegment(0xe1, buildSampleExifPayload())
  const commentSeg = jpegSegment(
    0xfe,
    asciiBytes('Captured via iPhone Continuity Camera - Jane Sample personal device'),
  )
  const out = new Uint8Array(cleanJpeg.length + exifSeg.length + commentSeg.length)
  out.set(cleanJpeg.subarray(0, 2), 0)
  out.set(exifSeg, 2)
  out.set(commentSeg, 2 + exifSeg.length)
  out.set(cleanJpeg.subarray(2), 2 + exifSeg.length + commentSeg.length)
  return out
}

/** Generates `sample-receipt-with-gps.jpg` in memory with APP1 EXIF+GPS and JPEG comment segments. */
export async function createSampleDirtyPhoto(): Promise<File> {
  const base = await renderSampleReceiptJpeg()
  const dirty = injectSampleJpegMetadata(base)
  return new File([dirty], SAMPLE_DIRTY_PHOTO_NAME, { type: 'image/jpeg' })
}

/**
 * Generates `sample-statement-dirty.pdf` (2 pages) in memory with:
 * - Visible mock account/tax numbers to test redaction vs scrub-only
 * - `/Info` (`Author`, `Creator`, `Producer`, `Title`, `Subject`, `Keywords`, dates)
 * - Catalog XMP `/Metadata` XML stream
 * - Clickable `/URI` link annotation
 * - Embedded `/DCTDecode` JPEG carrying EXIF + GPS (`37.7749° N, 122.4194° W`)
 */
export async function createSampleDirtyPdf(): Promise<File> {
  const { PDFDocument, PDFName, PDFString, StandardFonts, rgb } = await loadPdfLib()

  const doc = await PDFDocument.create()
  doc.setAuthor('Jane Sample')
  doc.setTitle('PCFCU Monthly Statement - Account 4491-8820-3917')
  doc.setSubject('Confidential Personal Banking & Wire Summary')
  doc.setKeywords(['statement', 'account-4491', 'jane-sample', 'sampletown'])
  doc.setCreator('macOS Version 15.2 (Build 24C101) Quartz PDFContext')
  doc.setProducer('Acrobat Distiller 24.0 (Macintosh)')
  doc.setCreationDate(new Date('2026-11-15T14:22:10Z'))
  doc.setModificationDate(new Date('2026-11-15T14:25:44Z'))

  const xmp =
    '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/">' +
    '<dc:creator><rdf:Seq><rdf:li>Jane Sample (jane.sample@example.test)</rdf:li></rdf:Seq></dc:creator>' +
    '<xmp:CreatorTool>Quartz PDFContext</xmp:CreatorTool>' +
    '</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>'
  doc.catalog.set(
    PDFName.of('Metadata'),
    doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })),
  )

  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold)
  const fontBody = await doc.embedFont(StandardFonts.Helvetica)
  const fontMono = await doc.embedFont(StandardFonts.Courier)
  const fontMonoBold = await doc.embedFont(StandardFonts.CourierBold)

  // --- Page 1 ---
  const p1 = doc.addPage([612, 792])
  p1.drawRectangle({ x: 40, y: 700, width: 532, height: 56, color: rgb(0.11, 0.1, 0.09) })
  p1.drawText('PACIFIC COAST CREDIT UNION — ACCOUNT STATEMENT', {
    x: 56,
    y: 730,
    size: 14,
    font: fontBold,
    color: rgb(0.98, 0.98, 0.97),
  })
  p1.drawText('Page 1 of 2 · Statement Period: 2026-10-15 to 2026-11-14 (Fictional Sample)', {
    x: 56,
    y: 712,
    size: 9.5,
    font: fontBody,
    color: rgb(0.99, 0.73, 0.45),
  })

  p1.drawRectangle({
    x: 40,
    y: 560,
    width: 532,
    height: 120,
    color: rgb(1, 0.95, 0.95),
    borderColor: rgb(0.95, 0.65, 0.65),
    borderWidth: 1,
  })
  p1.drawText('ACCOUNT HOLDER & SENSITIVE NUMBERS (DRAW REDACTION BOXES HERE)', {
    x: 56,
    y: 660,
    size: 9.5,
    font: fontBold,
    color: rgb(0.6, 0.1, 0.1),
  })
  p1.drawText('Account Holder:  Jane Sample', { x: 56, y: 638, size: 11, font: fontMono })
  p1.drawText('Account Number:  4491-8820-3917   |   Tax ID: ***-**-6742', {
    x: 56,
    y: 618,
    size: 11,
    font: fontMono,
  })
  p1.drawText('Mailing Address: 123 Fake Street, Sampletown, ZZ 00000', {
    x: 56,
    y: 598,
    size: 11,
    font: fontMono,
  })
  p1.drawText('Online Portal:   https://banking.example.test/statements/4491-8820-3917', {
    x: 56,
    y: 578,
    size: 10,
    font: fontMono,
    color: rgb(0.76, 0.25, 0.05),
  })

  const activities: Array<[string, string, string, string]> = [
    ['2026-11-01', 'Direct Deposit — Payroll #88412', '+$4,280.00', '$12,940.50'],
    ['2026-11-04', 'ACH Rent Transfer — Unit 4B', '-$2,450.00', '$10,490.50'],
    ['2026-11-11', 'Mobile Check Deposit (Embedded Photo Below)', '+$620.00', '$11,110.50'],
    ['2026-11-14', 'Harborview Clinic Card #0000', '-$245.00', '$10,865.50'],
  ]
  const tableRow = (date: string, desc: string, amt: string, bal: string) =>
    `${date.padEnd(10)}   ${desc.padEnd(45)} ${amt.padStart(10)}   ${bal.padStart(10)}`
  p1.drawText(tableRow('DATE', 'DESCRIPTION', 'AMOUNT', 'BALANCE'), {
    x: 40,
    y: 525,
    size: 9.5,
    font: fontMonoBold,
    color: rgb(0.34, 0.32, 0.3),
  })
  activities.forEach(([date, desc, amt, bal], idx) => {
    const y = 500 - idx * 24
    p1.drawText(tableRow(date, desc, amt, bal), { x: 40, y, size: 9.5, font: fontMono })
  })

  // Embed a `/DCTDecode` JPEG carrying GPS + iPhone EXIF inside Page 1
  const dirtyEmbeddedJpeg = injectSampleJpegMetadata(buildFallbackCleanJpeg())
  const embeddedImg = await doc.embedJpg(dirtyEmbeddedJpeg)
  p1.drawImage(embeddedImg, { x: 40, y: 340, width: 36, height: 36 })
  // The embedded JPEG is a blank pixel, so outline it to show where it sits.
  p1.drawRectangle({
    x: 40,
    y: 340,
    width: 36,
    height: 36,
    borderColor: rgb(0.47, 0.44, 0.42),
    borderWidth: 1,
  })
  p1.drawText(
    'Embedded check scan JPEG (carries hidden APP1 Exif GPS 37.7749° N, 122.4194° W inside stream)',
    {
      x: 86,
      y: 354,
      size: 9,
      font: fontBody,
      color: rgb(0.45, 0.42, 0.4),
    },
  )

  const linkAnnot = doc.context.register(
    doc.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [56, 572, 500, 590],
      A: {
        S: 'URI',
        URI: PDFString.of(
          'https://banking.example.test/statements/4491-8820-3917?user=jane.sample',
        ),
      },
    }),
  )
  p1.node.set(PDFName.of('Annots'), doc.context.obj([linkAnnot]))

  // --- Page 2 ---
  const p2 = doc.addPage([612, 792])
  p2.drawRectangle({ x: 40, y: 700, width: 532, height: 56, color: rgb(0.11, 0.1, 0.09) })
  p2.drawText('PACIFIC COAST CREDIT UNION — WIRE & YEAR-TO-DATE SUMMARY', {
    x: 56,
    y: 730,
    size: 14,
    font: fontBold,
    color: rgb(0.98, 0.98, 0.97),
  })
  p2.drawText('Page 2 of 2 · Account 4491-8820-3917', {
    x: 56,
    y: 712,
    size: 9.5,
    font: fontBody,
    color: rgb(0.99, 0.73, 0.45),
  })

  p2.drawText('ABA Routing Number:      121000358', { x: 56, y: 650, size: 11, font: fontMono })
  p2.drawText('SWIFT / BIC Code:        PCFCUS6SXXX', { x: 56, y: 628, size: 11, font: fontMono })
  p2.drawText('Beneficiary Reference:   SAMPLE-ESCROW-2026-09', {
    x: 56,
    y: 606,
    size: 11,
    font: fontMono,
  })
  p2.drawText('YTD Dividend Interest:   $412.88 (Form 1099-INT reportable)', {
    x: 56,
    y: 584,
    size: 11,
    font: fontMono,
  })
  p2.drawText(
    'Tip: With 0 redaction boxes, ZeroRedact strips metadata while keeping selectable vector text.',
    { x: 56, y: 520, size: 10, font: fontBody, color: rgb(0.34, 0.32, 0.3) },
  )
  p2.drawText(
    'With 1 or more redaction boxes, every page is rasterized and rebuilt with zero text layer.',
    { x: 56, y: 502, size: 10, font: fontBody, color: rgb(0.34, 0.32, 0.3) },
  )

  const pdfBytes = new Uint8Array(await doc.save({ useObjectStreams: false }))
  return new File([pdfBytes], SAMPLE_DIRTY_PDF_NAME, { type: 'application/pdf' })
}
