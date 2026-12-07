import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib'

// Synthetic binary fixtures for unit tests. Every name, URL, and GPS coordinate is fictional.

const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff]
const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
const le32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]
const text = (s: string) => Array.from(s, (c) => c.charCodeAt(0))

export const jpegSegment = (marker: number, payload: number[]) => [
  0xff,
  marker,
  ...u16(payload.length + 2),
  ...payload,
]

export function exifWithGps(): number[] {
  const rational = (n: number) => [...u32(n), ...u32(1)]
  const ifd0 = [...u16(1), ...u16(0x8825), ...u16(4), ...u32(1), ...u32(26), ...u32(0)]
  const gpsEntries = [
    [...u16(1), ...u16(2), ...u32(2), ...text('N'), 0, 0, 0],
    [...u16(2), ...u16(5), ...u32(3), ...u32(80)],
    [...u16(3), ...u16(2), ...u32(2), ...text('W'), 0, 0, 0],
    [...u16(4), ...u16(5), ...u32(3), ...u32(104)],
  ]
  const gps = [...u16(4), ...gpsEntries.flat(), ...u32(0)]
  const data = [10, 20, 30, 40, 50, 60].flatMap(rational)
  return [...text('Exif'), 0, 0, ...text('MM'), ...u16(42), ...u32(8), ...ifd0, ...gps, ...data]
}

export type JpegOptions = {
  jfif?: boolean
  exif?: boolean
  xmp?: boolean
  iptc?: boolean
  icc?: boolean
  comment?: boolean
  trailing?: number[]
}

export function buildJpeg(o: JpegOptions = {}): Uint8Array<ArrayBuffer> {
  const bytes = [
    0xff,
    0xd8,
    ...(o.jfif === false ? [] : jpegSegment(0xe0, [...text('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0])),
    ...(o.exif ? jpegSegment(0xe1, exifWithGps()) : []),
    ...(o.xmp
      ? jpegSegment(0xe1, [...text('http://ns.adobe.com/xap/1.0/'), 0, ...text('<x:xmpmeta/>')])
      : []),
    ...(o.iptc ? jpegSegment(0xed, [...text('Photoshop 3.0'), 0, ...text('8BIM')]) : []),
    ...(o.icc ? jpegSegment(0xe2, [...text('ICC_PROFILE'), 0, 1, 1, 0, 0, 0, 0]) : []),
    ...(o.comment ? jpegSegment(0xfe, text('written by someone')) : []),
    ...jpegSegment(0xc0, [8, ...u16(1), ...u16(1), 1, 1, 0x11, 0]),
    ...jpegSegment(0xda, [1, 1, 0, 0, 0x3f, 0]),
    0x12,
    0xff,
    0x00,
    0x34,
    0xff,
    0xd9,
    ...(o.trailing ?? []),
  ]
  return new Uint8Array(bytes)
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (data: number[]) => {
  let c = 0xffffffff
  for (const byte of data) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const pngChunk = (type: string, data: number[]) => [
  ...u32(data.length),
  ...text(type),
  ...data,
  ...u32(crc32([...text(type), ...data])),
]

export function buildPng(
  extraChunks: Array<[string, number[]]> = [],
  trailing: number[] = [],
): Uint8Array<ArrayBuffer> {
  const bytes = [
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...pngChunk('IHDR', [...u32(1), ...u32(1), 8, 0, 0, 0, 0]),
    ...extraChunks.flatMap(([type, data]) => pngChunk(type, data)),
    ...pngChunk('IDAT', [0x78, 0x01, 0x63, 0xf8, 0xff, 0xff, 0x3f, 0x00, 0x05, 0xfe, 0x02, 0xfe]),
    ...pngChunk('IEND', []),
    ...trailing,
  ]
  return new Uint8Array(bytes)
}

export function buildWebp(extraChunks: Array<[string, number[]]> = []): Uint8Array<ArrayBuffer> {
  const chunk = (type: string, data: number[]) => [
    ...text(type),
    ...le32(data.length),
    ...data,
    ...(data.length % 2 ? [0] : []),
  ]
  const body = [
    ...text('WEBP'),
    ...extraChunks.flatMap(([type, data]) => chunk(type, data)),
    ...chunk('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, 1, 0, 1, 0]),
  ]
  return new Uint8Array([...text('RIFF'), ...le32(body.length), ...body])
}

export function buildPdf(opts: { eof?: boolean } = {}): Uint8Array<ArrayBuffer> {
  const body = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n'
  return new Uint8Array(new TextEncoder().encode(body + (opts.eof === false ? '' : '%%EOF\n')))
}

export function injectExifGps(jpeg: Uint8Array): Uint8Array<ArrayBuffer> {
  const segment = jpegSegment(0xe1, exifWithGps())
  return new Uint8Array([...jpeg.subarray(0, 2), ...segment, ...jpeg.subarray(2)])
}

export const PLANTED = {
  author: 'Jane Example',
  title: 'Receipt for Jane Example',
  subject: 'private subject',
  keyword: 'private-keyword',
  email: 'jane@example.test',
  link: 'http://example.test/jane-link',
  script: 'app.alert("planted script")',
  attachment: 'jane-secret-notes.txt',
  pageDate: 'D:20230101000000Z',
}

export async function buildDirtyPdf(
  options: { pages?: number; text?: string; jpegWithExif?: boolean } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create()
  doc.setAuthor(PLANTED.author)
  doc.setTitle(PLANTED.title)
  doc.setSubject(PLANTED.subject)
  doc.setKeywords([PLANTED.keyword])
  doc.setCreator('Planted Creator 1.0')
  const xmp =
    '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/">' +
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description><dc:creator>${PLANTED.email}</dc:creator>` +
    '</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>'
  doc.catalog.set(
    PDFName.of('Metadata'),
    doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })),
  )
  doc.catalog.set(
    PDFName.of('OpenAction'),
    doc.context.obj({ S: 'JavaScript', JS: PDFString.of(PLANTED.script) }),
  )
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const count = options.pages ?? 1
  for (let n = 1; n <= count; n++) {
    const page = doc.addPage([300, 200])
    page.drawText(options.text ?? `Page ${n} of the sample receipt`, {
      x: 20,
      y: 100,
      size: 12,
      font,
    })
    const link = doc.context.register(
      doc.context.obj({
        Type: 'Annot',
        Subtype: 'Link',
        Rect: [0, 0, 100, 20],
        A: { S: 'URI', URI: PDFString.of(PLANTED.link) },
      }),
    )
    page.node.set(PDFName.of('Annots'), doc.context.obj([link]))
    page.node.set(PDFName.of('LastModified'), PDFString.of(PLANTED.pageDate))
    if (n === 1 && options.jpegWithExif) {
      const image = await doc.embedJpg(buildJpeg({ exif: true }))
      page.drawImage(image, { x: 10, y: 10, width: 20, height: 20 })
    }
  }
  await doc.attach(new TextEncoder().encode('private attachment'), PLANTED.attachment, {
    mimeType: 'text/plain',
  })
  return new Uint8Array(await doc.save())
}

export function pdfFromText(body: string): Uint8Array<ArrayBuffer> {
  const raw = `%PDF-1.4\n${body}\ntrailer\n<< /Root 1 0 R >>\nstartxref\n0\n%%EOF\n`
  return new Uint8Array(Buffer.from(raw, 'latin1'))
}

export async function buildEncryptedPdf(): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  doc.addPage([300, 200])
  const raw = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1')
  const marked = raw.replace(/\/Root (\d+) 0 R/, '/Root $1 0 R /Encrypt $1 0 R')
  return new Uint8Array(Buffer.from(marked, 'latin1'))
}
