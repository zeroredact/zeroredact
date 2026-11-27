import { expect, type Download, type Locator, type Page } from '@playwright/test'
import { PDFDict, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib'

const u16be = (n: number): number[] => [(n >> 8) & 0xff, n & 0xff]
const u32be = (n: number): number[] => [
  (n >>> 24) & 0xff,
  (n >>> 16) & 0xff,
  (n >>> 8) & 0xff,
  n & 0xff,
]
const asciiBytes = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0))

function jpegSegment(marker: number, payload: number[]): number[] {
  return [0xff, marker, ...u16be(payload.length + 2), ...payload]
}

/**
 * Big-endian APP1 Exif payload with Make, Model, Artist, and GPS IFD (45°30'06" N, 73°34'02" W).
 */
export function buildExifGpsPayload(): number[] {
  const rational = (num: number, den = 1): number[] => [...u32be(num), ...u32be(den)]
  const makeBytes = [...asciiBytes('Canon'), 0] // 6 bytes
  const modelBytes = [...asciiBytes('EOS R5'), 0] // 7 bytes -> pad to 8
  const artistBytes = [...asciiBytes('Pat Example'), 0] // 12 bytes

  // TIFF header starts at offset 0 (after "Exif\0\0"): 8 bytes ("MM", 0x002a, IFD0 @ 8)
  // IFD0 has 4 entries: Make (0x010f), Model (0x0110), Artist (0x013b), GPSInfoIFDPointer (0x8825)
  // IFD0 size = 2 + 4 * 12 + 4 = 54 bytes -> ends at offset 62
  const makeOffset = 62 // 6 bytes -> 68
  const modelOffset = 68 // 8 bytes (padded) -> 76
  const artistOffset = 76 // 12 bytes -> 88
  const gpsIfdOffset = 88 // 2 + 4 * 12 + 4 = 54 bytes -> ends at 142
  const latOffset = 142 // 24 bytes -> 166
  const lonOffset = 166 // 24 bytes -> 190

  const ifdEntry = (
    tag: number,
    type: number,
    count: number,
    valueOrOffset: number[],
  ): number[] => [...u16be(tag), ...u16be(type), ...u32be(count), ...valueOrOffset]

  const ifd0 = [
    ...u16be(4),
    ...ifdEntry(0x010f, 2, makeBytes.length, u32be(makeOffset)),
    ...ifdEntry(0x0110, 2, 7, u32be(modelOffset)),
    ...ifdEntry(0x013b, 2, artistBytes.length, u32be(artistOffset)),
    ...ifdEntry(0x8825, 4, 1, u32be(gpsIfdOffset)),
    ...u32be(0),
  ]

  const gpsIfd = [
    ...u16be(4),
    ...ifdEntry(0x0001, 2, 2, [...asciiBytes('N'), 0, 0, 0]),
    ...ifdEntry(0x0002, 5, 3, u32be(latOffset)),
    ...ifdEntry(0x0003, 2, 2, [...asciiBytes('W'), 0, 0, 0]),
    ...ifdEntry(0x0004, 5, 3, u32be(lonOffset)),
    ...u32be(0),
  ]

  const gpsData = [
    ...rational(45),
    ...rational(30),
    ...rational(6),
    ...rational(73),
    ...rational(34),
    ...rational(2),
  ]

  return [
    ...asciiBytes('Exif'),
    0,
    0,
    ...asciiBytes('MM'),
    ...u16be(42),
    ...u32be(8),
    ...ifd0,
    ...makeBytes,
    ...modelBytes,
    0,
    ...artistBytes,
    ...gpsIfd,
    ...gpsData,
  ]
}

/**
 * Injects APP1 Exif+GPS, APP1 XMP, and a JPEG COM segment right after SOI (0xffd8).
 */
export function injectDirtyJpegMetadata(cleanJpeg: Uint8Array): Uint8Array<ArrayBuffer> {
  const exifSeg = jpegSegment(0xe1, buildExifGpsPayload())
  const xmpXml =
    '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Pat Example</dc:creator></rdf:Description>' +
    '</rdf:RDF></x:xmpmeta><?xpacket end="w"?>'
  const xmpSeg = jpegSegment(0xe1, [
    ...asciiBytes('http://ns.adobe.com/xap/1.0/'),
    0,
    ...asciiBytes(xmpXml),
  ])
  const comSeg = jpegSegment(0xfe, asciiBytes('Confidential camera note'))
  return new Uint8Array([
    ...cleanJpeg.subarray(0, 2),
    ...exifSeg,
    ...xmpSeg,
    ...comSeg,
    ...cleanJpeg.subarray(2),
  ])
}

/**
 * Structurally valid tiny 1x1 JPEG carrying EXIF+GPS for embedding inside dirty PDFs.
 */
export function buildTinyExifJpeg(): Uint8Array<ArrayBuffer> {
  const raw = new Uint8Array([
    0xff,
    0xd8,
    ...jpegSegment(0xe0, [...asciiBytes('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...jpegSegment(0xc0, [8, ...u16be(1), ...u16be(1), 1, 1, 0x11, 0]),
    ...jpegSegment(0xda, [1, 1, 0, 0, 0x3f, 0]),
    0x12,
    0xff,
    0x00,
    0x34,
    0xff,
    0xd9,
  ])
  return injectDirtyJpegMetadata(raw)
}

/**
 * Renders a 320x200 two-tone JPEG in-browser (left half bright gold #f5c542, right half bright cyan #38bdf8)
 * and injects EXIF + GPS + XMP + COM segments so pixel-burn redaction and metadata scrubbing can both be verified.
 */
export async function createTwoToneDirtyJpeg(page: Page): Promise<Uint8Array<ArrayBuffer>> {
  const base64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 200
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2d context unavailable')
    ctx.fillStyle = '#f5c542'
    ctx.fillRect(0, 0, 160, 200)
    ctx.fillStyle = '#38bdf8'
    ctx.fillRect(160, 0, 160, 200)
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.95),
    )
    canvas.width = 0
    canvas.height = 0
    if (!blob) throw new Error('toBlob failed')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let bin = ''
    for (const b of bytes) bin += String.fromCharCode(b)
    return btoa(bin)
  })
  const cleanBytes = new Uint8Array(Buffer.from(base64, 'base64'))
  return injectDirtyJpegMetadata(cleanBytes)
}

export const PLANTED_PDF_STRINGS = {
  author: 'Jordan SecretAuthor',
  title: 'Private Statement 2026',
  subject: 'Confidential Account Record',
  keyword: 'secret-account-9921',
  creator: 'HiddenCreatorApp 4.2',
  xmpEmail: 'jordan.secret@example.test',
  uri: 'https://tracker.example.test/leak-id-9921',
  script: 'app.alert("planted-js-payload")',
} as const

/**
 * Builds a real multi-feature dirty PDF containing /Info metadata, XMP stream, /OpenAction JS,
 * /URI link annotation, selectable Helvetica text, and an embedded EXIF+GPS /DCTDecode JPEG.
 */
export async function createDirtyTestPdf(
  options: { pages?: number; embedDirtyJpeg?: boolean } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const pageCount = options.pages ?? 2
  const embedDirtyJpeg = options.embedDirtyJpeg ?? true
  const doc = await PDFDocument.create()
  doc.setAuthor(PLANTED_PDF_STRINGS.author)
  doc.setTitle(PLANTED_PDF_STRINGS.title)
  doc.setSubject(PLANTED_PDF_STRINGS.subject)
  doc.setKeywords([PLANTED_PDF_STRINGS.keyword])
  doc.setCreator(PLANTED_PDF_STRINGS.creator)

  const xmp =
    '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    `<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>${PLANTED_PDF_STRINGS.xmpEmail}</dc:creator></rdf:Description>` +
    '</rdf:RDF></x:xmpmeta><?xpacket end="w"?>'
  doc.catalog.set(
    PDFName.of('Metadata'),
    doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })),
  )
  doc.catalog.set(
    PDFName.of('OpenAction'),
    doc.context.obj({ S: 'JavaScript', JS: PDFString.of(PLANTED_PDF_STRINGS.script) }),
  )

  const font = await doc.embedFont(StandardFonts.Helvetica)
  const embeddedJpeg = embedDirtyJpeg ? await doc.embedJpg(buildTinyExifJpeg()) : null

  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([400, 300])
    page.drawText(`CONFIDENTIAL ACCOUNT #0049-882${i + 1} — PAGE ${i + 1}`, {
      x: 28,
      y: 220,
      size: 14,
      font,
    })
    page.drawText('Unredacted body copy for vector preservation test.', {
      x: 28,
      y: 170,
      size: 11,
      font,
    })
    const linkAnnot = doc.context.register(
      doc.context.obj({
        Type: 'Annot',
        Subtype: 'Link',
        Rect: [28, 40, 220, 65],
        A: { S: 'URI', URI: PDFString.of(PLANTED_PDF_STRINGS.uri) },
      }),
    )
    page.node.set(PDFName.of('Annots'), doc.context.obj([linkAnnot]))
    if (i === 0 && embeddedJpeg) {
      page.drawImage(embeddedJpeg, { x: 320, y: 220, width: 40, height: 40 })
    }
  }

  return new Uint8Array(await doc.save())
}

/**
 * Builds a 26-page PDF exceeding FREE_MAX_PDF_PAGES (25).
 */
export async function createOverLimitPagePdf(): Promise<Uint8Array<ArrayBuffer>> {
  return createDirtyTestPdf({ pages: 26, embedDirtyJpeg: false })
}

/**
 * Builds a trailer-marked encrypted PDF (/Encrypt) to verify fail-closed encrypted PDF guardrails.
 */
export async function createEncryptedTestPdf(): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  doc.addPage([300, 200])
  const latin1 = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1')
  const marked = latin1.replace(/\/Root (\d+) 0 R/, '/Root $1 0 R /Encrypt $1 0 R')
  return new Uint8Array(Buffer.from(marked, 'latin1'))
}

/**
 * Builds a PDF containing:
 * 1. A switched-off Optional Content Layer (`/OCProperties` with `/OFF`) hiding `OFF_LAYER_SECRET_9912`
 * 2. A non-destructive `CropBox` smaller than `MediaBox` with off-crop text `OFF_CROP_SECRET_4410`
 * 3. Invisible OCR text (`3 Tr`) `INVISIBLE_OCR_SECRET_7781`
 */
export async function createHiddenLayerAndCroppedPdf(): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([400, 300])
  page.setCropBox(0, 0, 400, 220) // crops out y = 220..300

  // Text outside visible CropBox (y = 260)
  page.drawText('OFF_CROP_SECRET_4410', { x: 24, y: 260, size: 12, font })
  // Visible text inside CropBox
  page.drawText('Visible Statement Summary', { x: 24, y: 150, size: 14, font })

  const ocgRef = doc.context.register(doc.context.obj({ Type: 'OCG', Name: 'SwitchedOffLayer' }))
  doc.catalog.set(
    PDFName.of('OCProperties'),
    doc.context.obj({
      OCGs: [ocgRef],
      D: { BaseState: PDFName.of('ON'), OFF: [ocgRef] },
    }),
  )

  const resources = page.node.lookupMaybe(PDFName.of('Resources'), PDFDict)
  if (resources) {
    resources.set(PDFName.of('Properties'), doc.context.obj({ MC0: ocgRef }))
  }

  const extraStream = doc.context.register(
    doc.context.flateStream(
      [
        '/OC /MC0 BDC',
        'BT /F0 12 Tf 24 100 Td (OFF_LAYER_SECRET_9912) Tj ET',
        'EMC',
        'BT /F0 10 Tf 3 Tr 24 60 Td (INVISIBLE_OCR_SECRET_7781) Tj ET',
      ].join('\n'),
    ),
  )
  const existing = page.node.get(PDFName.of('Contents'))!
  page.node.set(PDFName.of('Contents'), doc.context.obj([existing, extraStream]))

  return new Uint8Array(await doc.save({ useObjectStreams: false }))
}

/**
 * Builds a minimal valid PNG whose IHDR header declares `14,000 x 14,000` (~784 MB decoded RGBA).
 */
export function createOversizedDimensionPng(): Uint8Array<ArrayBuffer> {
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crcTable[n] = c
  }
  const crc32 = (buf: number[]) => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: number[]) => {
    const typeAndData = [...asciiBytes(type), ...data]
    return [...u32be(data.length), ...typeAndData, ...u32be(crc32(typeAndData))]
  }
  const ihdr = [...u32be(14_000), ...u32be(14_000), 8, 6, 0, 0, 0]
  const idat = [0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01]
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk('IHDR', ihdr),
    ...chunk('IDAT', idat),
    ...chunk('IEND', []),
  ])
}

/**
 * Formats an in-memory Uint8Array for Playwright's `setInputFiles`.
 */
export function toFilePayload(
  name: string,
  mimeType: string,
  bytes: Uint8Array,
): { name: string; mimeType: string; buffer: Buffer } {
  return { name, mimeType, buffer: Buffer.from(bytes) }
}

/**
 * Drags a normalized [0..1] rectangle across the redaction canvas.
 */
export async function drawRedactionBox(
  page: Page,
  canvas: Locator,
  from: [number, number],
  to: [number, number],
): Promise<void> {
  await expect(canvas).toBeVisible()
  await canvas.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }))
  const box = await canvas.boundingBox()
  expect(box).not.toBeNull()
  if (!box) return
  const startX = box.x + box.width * from[0]
  const startY = box.y + box.height * from[1]
  const endX = box.x + box.width * to[0]
  const endY = box.y + box.height * to[1]

  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(endX, endY, { steps: 8 })
  await page.mouse.up()
}

/**
 * Reads all bytes from a Playwright Download without touching external resources.
 */
export async function readDownloadBytes(
  download: Download,
): Promise<{ fileName: string; bytes: Uint8Array<ArrayBuffer> }> {
  const stream = await download.createReadStream()
  expect(stream).not.toBeNull()
  const chunks: Buffer[] = []
  if (stream) {
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array))
    }
  }
  return {
    fileName: download.suggestedFilename(),
    bytes: new Uint8Array(Buffer.concat(chunks)),
  }
}

/**
 * Decodes JPEG bytes inside the browser using `createImageBitmap(new Blob(...))` (strictly `connect-src 'none'` safe)
 * and samples `[R, G, B]` values at normalized `[fx, fy]` coordinates.
 */
export async function sampleDecodedImagePixels(
  page: Page,
  jpegBytes: Uint8Array,
  points: Record<string, [number, number]>,
): Promise<{ width: number; height: number; samples: Record<string, [number, number, number]> }> {
  const byteList = Array.from(jpegBytes)
  return page.evaluate(
    async ({ rawBytes, samplePoints }) => {
      const blob = new Blob([new Uint8Array(rawBytes)], { type: 'image/jpeg' })
      const bitmap = await createImageBitmap(blob)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        bitmap.close()
        throw new Error('2d context unavailable')
      }
      ctx.drawImage(bitmap, 0, 0)
      const samples: Record<string, [number, number, number]> = {}
      for (const [key, [fx, fy]] of Object.entries(samplePoints)) {
        const px = Math.min(bitmap.width - 1, Math.max(0, Math.floor(fx * bitmap.width)))
        const py = Math.min(bitmap.height - 1, Math.max(0, Math.floor(fy * bitmap.height)))
        const data = ctx.getImageData(px, py, 1, 1).data
        samples[key] = [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0]
      }
      const result = { width: bitmap.width, height: bitmap.height, samples }
      bitmap.close()
      canvas.width = 0
      canvas.height = 0
      return result
    },
    { rawBytes: byteList, samplePoints: points },
  )
}

/**
 * Waits until `/sw.js` is registered, activated, and actively controlling the page.
 */
export async function waitForServiceWorkerControlled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) {
      throw new Error('Service Worker API unavailable')
    }
    await navigator.serviceWorker.ready
    if (navigator.serviceWorker.controller) return
    await new Promise<void>((resolve) => {
      navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true })
    })
  })
}
