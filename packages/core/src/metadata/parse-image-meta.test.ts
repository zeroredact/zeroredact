import { describe, expect, it } from 'vitest'
import { extractBeforeMetadata, formatExifTimestamp, parseImageMetadata } from './index.js'

const ascii = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0))
const utf8 = (s: string): number[] => Array.from(new TextEncoder().encode(s))

const be16 = (n: number): number[] => [(n >> 8) & 0xff, n & 0xff]
const be32 = (n: number): number[] => [
  (n >>> 24) & 0xff,
  (n >>> 16) & 0xff,
  (n >>> 8) & 0xff,
  n & 0xff,
]
const le16 = (n: number): number[] => [n & 0xff, (n >> 8) & 0xff]
const le32 = (n: number): number[] => [
  n & 0xff,
  (n >>> 8) & 0xff,
  (n >>> 16) & 0xff,
  (n >>> 24) & 0xff,
]

const jpegSegment = (marker: number, payload: number[]): number[] => [
  0xff,
  marker,
  ...be16(payload.length + 2),
  ...payload,
]

interface SyntheticExifOptions {
  littleEndian?: boolean
  includeExifHeader?: boolean
  make?: string
  model?: string
  software?: string
  artist?: string
  copyright?: string
  ownerName?: string
  lensModel?: string
  dateTimeOriginal?: string
  userComment?: string
  gps?: {
    latRef: 'N' | 'S'
    latDms: [number, number, number] // scaled by 100 for precision
    lonRef: 'E' | 'W'
    lonDms: [number, number, number]
    altRef?: 0 | 1
    altMeters?: number
  }
  includeIfd1Thumbnail?: boolean
}

/** Builds a valid binary TIFF/EXIF block in either `II` (LE) or `MM` (BE) byte order. */
function buildExifPayload(opts: SyntheticExifOptions): number[] {
  const le = Boolean(opts.littleEndian)
  const u16 = le ? le16 : be16
  const u32 = le ? le32 : be32

  type RawEntry = { tag: number; type: number; count: number; data: number[] }

  const asciiTag = (tag: number, str: string): RawEntry => {
    const bytes = [...utf8(str), 0]
    return { tag, type: 2, count: bytes.length, data: bytes }
  }

  const rationalTriplet = (dms: [number, number, number]): number[] =>
    dms.flatMap((val) => [...u32(Math.round(val * 100)), ...u32(100)])

  // Layout all IFDs sequentially after the 8-byte TIFF header
  const ifd0Entries: RawEntry[] = []
  if (opts.make) ifd0Entries.push(asciiTag(0x010f, opts.make))
  if (opts.model) ifd0Entries.push(asciiTag(0x0110, opts.model))
  if (opts.software) ifd0Entries.push(asciiTag(0x0131, opts.software))
  if (opts.artist) ifd0Entries.push(asciiTag(0x013b, opts.artist))
  if (opts.copyright) ifd0Entries.push(asciiTag(0x8298, opts.copyright))

  const subIfdEntries: RawEntry[] = []
  if (opts.dateTimeOriginal) subIfdEntries.push(asciiTag(0x9003, opts.dateTimeOriginal))
  if (opts.ownerName) subIfdEntries.push(asciiTag(0xa430, opts.ownerName))
  if (opts.lensModel) subIfdEntries.push(asciiTag(0xa434, opts.lensModel))
  if (opts.userComment) {
    const payload = [...ascii('ASCII\0\0\0'), ...utf8(opts.userComment)]
    subIfdEntries.push({ tag: 0x9286, type: 7, count: payload.length, data: payload })
  }

  const gpsEntries: RawEntry[] = []
  if (opts.gps) {
    gpsEntries.push(asciiTag(0x0001, opts.gps.latRef))
    gpsEntries.push({
      tag: 0x0002,
      type: 5,
      count: 3,
      data: rationalTriplet(opts.gps.latDms),
    })
    gpsEntries.push(asciiTag(0x0003, opts.gps.lonRef))
    gpsEntries.push({
      tag: 0x0004,
      type: 5,
      count: 3,
      data: rationalTriplet(opts.gps.lonDms),
    })
    if (opts.gps.altMeters !== undefined) {
      gpsEntries.push({
        tag: 0x0005,
        type: 1,
        count: 1,
        data: [opts.gps.altRef ?? 0],
      })
      gpsEntries.push({
        tag: 0x0006,
        type: 5,
        count: 1,
        data: [...u32(Math.round(opts.gps.altMeters * 10)), ...u32(10)],
      })
    }
  }

  const hasSub = subIfdEntries.length > 0
  const hasGps = gpsEntries.length > 0
  const hasIfd1 = Boolean(opts.includeIfd1Thumbnail)

  const totalIfd0Count = ifd0Entries.length + (hasSub ? 1 : 0) + (hasGps ? 1 : 0)
  const ifd0Offset = 8
  const ifd0Size = 2 + totalIfd0Count * 12 + 4

  let cursor = ifd0Offset + ifd0Size
  const subIfdOffset = hasSub ? cursor : 0
  if (hasSub) cursor += 2 + subIfdEntries.length * 12 + 4

  const gpsIfdOffset = hasGps ? cursor : 0
  if (hasGps) cursor += 2 + gpsEntries.length * 12 + 4

  const ifd1Entries: RawEntry[] = hasIfd1
    ? [
        { tag: 0x0103, type: 3, count: 1, data: u16(6) },
        { tag: 0x0202, type: 4, count: 1, data: u32(512) },
      ]
    : []
  const ifd1Offset = hasIfd1 ? cursor : 0
  if (hasIfd1) cursor += 2 + ifd1Entries.length * 12 + 4

  if (hasSub) {
    ifd0Entries.push({ tag: 0x8769, type: 4, count: 1, data: u32(subIfdOffset) })
  }
  if (hasGps) {
    ifd0Entries.push({ tag: 0x8825, type: 4, count: 1, data: u32(gpsIfdOffset) })
  }
  ifd0Entries.sort((a, b) => a.tag - b.tag)
  subIfdEntries.sort((a, b) => a.tag - b.tag)
  gpsEntries.sort((a, b) => a.tag - b.tag)

  const heap: number[] = []
  const serializeIfd = (entries: RawEntry[], nextOffset: number): number[] => {
    const out: number[] = [...u16(entries.length)]
    for (const e of entries) {
      out.push(...u16(e.tag), ...u16(e.type), ...u32(e.count))
      if (e.data.length <= 4) {
        const inline = [...e.data, 0, 0, 0, 0].slice(0, 4)
        out.push(...inline)
      } else {
        const dataOffset = cursor + heap.length
        out.push(...u32(dataOffset))
        heap.push(...e.data)
        if (heap.length % 2 === 1) heap.push(0)
      }
    }
    out.push(...u32(nextOffset))
    return out
  }

  const ifd0Bytes = serializeIfd(ifd0Entries, ifd1Offset)
  const subBytes = hasSub ? serializeIfd(subIfdEntries, 0) : []
  const gpsBytes = hasGps ? serializeIfd(gpsEntries, 0) : []
  const ifd1Bytes = hasIfd1 ? serializeIfd(ifd1Entries, 0) : []

  const tiff = [
    ...ascii(le ? 'II' : 'MM'),
    ...u16(42),
    ...u32(ifd0Offset),
    ...ifd0Bytes,
    ...subBytes,
    ...gpsBytes,
    ...ifd1Bytes,
    ...heap,
  ]

  return opts.includeExifHeader === false ? tiff : [...ascii('Exif\0\0'), ...tiff]
}

function buildSyntheticJpeg(extraSegments: number[][] = [], trailing: number[] = []): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    ...jpegSegment(0xe0, [...ascii('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...extraSegments.flat(),
    ...jpegSegment(0xc0, [8, ...be16(1), ...be16(1), 1, 1, 0x11, 0]),
    ...jpegSegment(0xda, [1, 1, 0, 0, 0x3f, 0]),
    0x12,
    0xff,
    0x00,
    0x34,
    0xff,
    0xd9,
    ...trailing,
  ])
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

const crc32 = (bytes: number[]): number => {
  let c = 0xffffffff
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const pngChunk = (type: string, data: number[]): number[] => [
  ...be32(data.length),
  ...ascii(type),
  ...data,
  ...be32(crc32([...ascii(type), ...data])),
]

function buildSyntheticPng(
  extraChunks: Array<[string, number[]]> = [],
  trailing: number[] = [],
): Uint8Array {
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...pngChunk('IHDR', [...be32(1), ...be32(1), 8, 0, 0, 0, 0]),
    ...extraChunks.flatMap(([t, d]) => pngChunk(t, d)),
    ...pngChunk('IDAT', [0x78, 0x01, 0x63, 0xf8, 0xff, 0xff, 0x3f, 0x00, 0x05, 0xfe, 0x02, 0xfe]),
    ...pngChunk('IEND', []),
    ...trailing,
  ])
}

function buildSyntheticWebp(
  extraChunks: Array<[string, number[]]> = [],
  trailing: number[] = [],
): Uint8Array {
  const riffChunk = (fourCC: string, data: number[]): number[] => [
    ...ascii(fourCC),
    ...le32(data.length),
    ...data,
    ...(data.length % 2 === 1 ? [0] : []),
  ]
  const body = [
    ...ascii('WEBP'),
    ...extraChunks.flatMap(([t, d]) => riffChunk(t, d)),
    ...riffChunk('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, 1, 0, 1, 0]),
  ]
  return new Uint8Array([...ascii('RIFF'), ...le32(body.length), ...body, ...trailing])
}

async function compressZlib(text: string): Promise<number[]> {
  const cs = new CompressionStream('deflate')
  const writer = cs.writable.getWriter()
  const reader = cs.readable.getReader()
  void writer.write(new TextEncoder().encode(text)).then(() => writer.close())
  const out: number[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    out.push(...value)
  }
  return out
}

describe('parse-image-meta', () => {
  it('passes clean JPEG, PNG, and WebP containers with zero metadata fields', async () => {
    const cleanJpeg = buildSyntheticJpeg([
      jpegSegment(0xe2, [...ascii('ICC_PROFILE\0'), 1, 1, 0, 0]),
      jpegSegment(0xee, [...ascii('Adobe'), 0, 100, 0, 0, 0, 0, 0]),
    ])
    const jpegRes = await parseImageMetadata(cleanJpeg, 'image/jpeg')
    expect(jpegRes.rawInspection).toEqual({ ok: true })
    expect(jpegRes.fields).toEqual([])

    const cleanPng = buildSyntheticPng([['sRGB', [0]]])
    const pngRes = await parseImageMetadata(cleanPng, 'image/png')
    expect(pngRes.rawInspection).toEqual({ ok: true })
    expect(pngRes.fields).toEqual([])

    const cleanWebp = buildSyntheticWebp([['ICCP', [1, 2, 3, 4]]])
    const webpRes = await parseImageMetadata(cleanWebp, 'image/webp')
    expect(webpRes.rawInspection).toEqual({ ok: true })
    expect(webpRes.fields).toEqual([])
  })

  it('parses big-endian (MM) JPEG EXIF + GPS + altitude + IFD1 thumbnail', async () => {
    const exif = buildExifPayload({
      littleEndian: false,
      make: 'Apple',
      model: 'iPhone 16 Pro',
      lensModel: 'iPhone 16 Pro back triple camera 6.765mm f/1.78',
      software: 'iOS 19.2',
      artist: 'Alex Rivera',
      copyright: '© 2026 Alex Rivera',
      dateTimeOriginal: '2026:11:14 09:42:18',
      gps: {
        latRef: 'N',
        latDms: [37, 46, 29.64], // 37.7749° N
        lonRef: 'W',
        lonDms: [122, 25, 9.84], // 122.4194° W
        altRef: 0,
        altMeters: 42.5,
      },
      includeIfd1Thumbnail: true,
    })

    const jpeg = buildSyntheticJpeg([jpegSegment(0xe1, exif)])
    const summary = await extractBeforeMetadata(jpeg, {
      mime: 'image/jpeg',
      fileName: 'receipt.jpg',
    })

    expect(summary.rawInspection).toEqual({ ok: false, reason: 'metadata', detail: 'exif' })
    expect(summary.pageCount).toBe(1)

    const gps = summary.fields.find((f) => f.id === 'exif.gps')
    expect(gps).toEqual({
      id: 'exif.gps',
      category: 'location',
      label: 'GPS Coordinates',
      value: '37.7749° N, 122.4194° W (42.5 m)',
      source: 'JPEG APP1 Exif',
      sensitive: true,
    })

    expect(summary.fields.find((f) => f.id === 'exif.Make')?.value).toBe('Apple')
    expect(summary.fields.find((f) => f.id === 'exif.Model')?.value).toBe('iPhone 16 Pro')
    expect(summary.fields.find((f) => f.id === 'exif.Software')?.value).toBe('iOS 19.2')
    expect(summary.fields.find((f) => f.id === 'exif.Artist')).toMatchObject({
      category: 'author',
      value: 'Alex Rivera',
      sensitive: true,
    })
    expect(summary.fields.find((f) => f.id === 'exif.DateTimeOriginal')?.value).toBe(
      '2026-11-14 09:42:18',
    )
    expect(summary.fields.find((f) => f.id === 'exif.thumbnail')).toMatchObject({
      category: 'embedded',
      value: 'Preview image (512 bytes)',
      sensitive: true,
    })
  })

  it('parses little-endian (II) JPEG EXIF with Southern/Eastern GPS, negative altitude, and UserComment', async () => {
    const exif = buildExifPayload({
      littleEndian: true,
      make: 'Sony',
      model: 'ILCE-7RM5',
      ownerName: 'Samir Patel',
      userComment: 'Private studio shoot',
      gps: {
        latRef: 'S',
        latDms: [33, 52, 7.68], // 33.8688° S
        lonRef: 'E',
        lonDms: [151, 12, 33.48], // 151.2093° E
        altRef: 1,
        altMeters: 15,
      },
    })

    const jpeg = buildSyntheticJpeg([jpegSegment(0xe1, exif)])
    const res = await parseImageMetadata(jpeg, 'image/jpeg')

    expect(res.rawInspection).toEqual({ ok: false, reason: 'metadata', detail: 'exif' })
    expect(res.fields.find((f) => f.id === 'exif.gps')?.value).toBe(
      '33.8688° S, 151.2093° E (-15 m)',
    )
    expect(res.fields.find((f) => f.id === 'exif.CameraOwnerName')).toMatchObject({
      category: 'author',
      value: 'Samir Patel',
      sensitive: true,
    })
    expect(res.fields.find((f) => f.id === 'exif.UserComment')?.value).toBe('Private studio shoot')
  })

  it('parses JPEG XMP (dc:creator + xmp:CreatorTool), IPTC APP13, COM comment, and trailing post-EOI bytes', async () => {
    const xmpXml =
      'http://ns.adobe.com/xap/1.0/\0' +
      '<x:xmpmeta xmlns:x="adobe:ns:meta/" xmp:CreatorTool="Adobe Lightroom Classic 14.0">' +
      '<rdf:RDF><rdf:Description><dc:creator><rdf:Seq><rdf:li>Clara Oswald</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF>' +
      '</x:xmpmeta>'

    // IPTC IIM dataset 2:80 (By-line = "Clara Oswald") inside Photoshop 3.0 8BIM 0x0404
    const byline = utf8('Clara Oswald')
    const iptcRecord = [0x1c, 0x02, 80, ...be16(byline.length), ...byline]
    const app13Payload = [
      ...ascii('Photoshop 3.0\0'),
      ...ascii('8BIM'),
      ...be16(0x0404),
      0,
      0, // empty Pascal string (2 bytes)
      ...be32(iptcRecord.length),
      ...iptcRecord,
      ...(iptcRecord.length % 2 === 1 ? [0] : []),
    ]

    const jpeg = buildSyntheticJpeg(
      [
        jpegSegment(0xe1, utf8(xmpXml)),
        jpegSegment(0xed, app13Payload),
        jpegSegment(0xfe, utf8('Desk scan — account #8891')),
      ],
      [0xde, 0xad, 0xbe, 0xef],
    )

    const res = await parseImageMetadata(jpeg, 'image/jpeg')
    expect(res.rawInspection).toEqual({ ok: false, reason: 'metadata', detail: 'xmp' })

    expect(res.fields.find((f) => f.id === 'xmp.creator')).toMatchObject({
      category: 'author',
      value: 'Clara Oswald',
      sensitive: true,
    })
    expect(res.fields.find((f) => f.id === 'xmp.creatorTool')?.value).toBe(
      'Adobe Lightroom Classic 14.0',
    )
    expect(
      res.fields.some((f) => f.label === 'IPTC Author / By-line' && f.value === 'Clara Oswald'),
    ).toBe(true)
    expect(res.fields.find((f) => f.id === 'jpeg.com.0')).toMatchObject({
      label: 'JPEG Comment',
      value: 'Desk scan — account #8891',
      sensitive: true,
    })
    expect(res.fields.find((f) => f.id === 'jpeg.trailing')).toMatchObject({
      category: 'embedded',
      sensitive: true,
    })
  })

  it('parses PNG tEXt, compressed zTXt, iTXt, tIME, and raw-TIFF eXIf chunks', async () => {
    const compressedDesc = await compressZlib('Scanned lease page 1')
    const rawTiffExif = buildExifPayload({
      littleEndian: true,
      includeExifHeader: false,
      make: 'Fujifilm',
      model: 'X100VI',
      gps: {
        latRef: 'N',
        latDms: [45, 30, 6.12], // 45.5017° N
        lonRef: 'W',
        lonDms: [73, 34, 2.28], // 73.5673° W
      },
    })

    const png = buildSyntheticPng(
      [
        ['tEXt', [...ascii('Author'), 0, ...ascii('SteveExample')]],
        ['zTXt', [...ascii('Description'), 0, 0, ...compressedDesc]],
        ['iTXt', [...utf8('Comment'), 0, 0, 0, 0, 0, ...utf8('Confidentiel — Montréal')]],
        ['tIME', [...be16(2026), 11, 25, 14, 5, 9]],
        ['eXIf', rawTiffExif],
      ],
      [0x99, 0x88],
    )

    const res = await parseImageMetadata(png, 'image/png')
    expect(res.rawInspection).toEqual({ ok: false, reason: 'metadata', detail: 'tEXt' })

    expect(res.fields.find((f) => f.label === 'PNG Author')).toMatchObject({
      category: 'author',
      value: 'SteveExample',
      sensitive: true,
    })
    expect(res.fields.find((f) => f.label === 'PNG Description')?.value).toBe(
      'Scanned lease page 1',
    )
    expect(res.fields.find((f) => f.label === 'PNG Comment')?.value).toBe('Confidentiel — Montréal')
    expect(res.fields.find((f) => f.label === 'Last Modified (tIME)')?.value).toBe(
      '2026-11-25 14:05:09 UTC',
    )
    expect(res.fields.find((f) => f.label === 'GPS Coordinates')?.value).toBe(
      '45.5017° N, 73.5673° W',
    )
    expect(res.fields.find((f) => f.label === 'Camera Model')?.value).toBe('X100VI')
    expect(res.fields.find((f) => f.id === 'png.trailing')?.sensitive).toBe(true)
  })

  it('parses WebP EXIF (both raw TIFF and Exif\\0\\0 prefix) and XMP chunks', async () => {
    const rawTiff = buildExifPayload({
      littleEndian: false,
      includeExifHeader: false,
      make: 'Google',
      model: 'Pixel 9 Pro',
    })
    const xmpBytes = utf8(
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description dc:creator="PixelOwner" xmp:CreatorTool="Google Camera"/></rdf:RDF></x:xmpmeta>',
    )

    const webp = buildSyntheticWebp([
      ['EXIF', rawTiff],
      ['XMP ', xmpBytes],
    ])
    const res = await parseImageMetadata(webp, 'image/webp')
    expect(res.rawInspection).toEqual({ ok: false, reason: 'metadata', detail: 'EXIF' })
    expect(res.fields.find((f) => f.label === 'Camera Model')?.value).toBe('Pixel 9 Pro')
    expect(res.fields.find((f) => f.label === 'XMP Creator')?.value).toBe('PixelOwner')
    expect(res.fields.find((f) => f.label === 'XMP Creator Tool')?.value).toBe('Google Camera')

    const prefixedExif = buildExifPayload({
      littleEndian: true,
      includeExifHeader: true,
      artist: 'PrefixedWebpAuthor',
    })
    const webp2 = buildSyntheticWebp([['EXIF', prefixedExif]])
    const res2 = await parseImageMetadata(webp2, 'image/webp')
    expect(res2.fields.find((f) => f.label === 'Artist / Author')?.value).toBe('PrefixedWebpAuthor')
  })

  it('formats EXIF timestamps cleanly while leaving custom strings intact', () => {
    expect(formatExifTimestamp('2026:11:14 09:42:18')).toBe('2026-11-14 09:42:18')
    expect(formatExifTimestamp('2026:03:01')).toBe('2026-03-01')
    expect(formatExifTimestamp('custom timestamp')).toBe('custom timestamp')
  })

  it('reports JFIF thumbnails/extra bytes and oversized APP14 Adobe segments', async () => {
    const jfifThumb = jpegSegment(0xe0, [
      ...ascii('JFIF\0'),
      1,
      1,
      0,
      0,
      1,
      0,
      1,
      1,
      1,
      0xde,
      0xad,
      0xbe,
    ])
    const adobeOversized = jpegSegment(0xee, [...ascii('Adobe'), 0, 100, 0, 0, 0, 0, 0, 0x01, 0x02])
    const jpeg = new Uint8Array([
      0xff,
      0xd8,
      ...jfifThumb,
      ...adobeOversized,
      ...jpegSegment(0xc0, [8, ...be16(1), ...be16(1), 1, 1, 0x11, 0]),
      ...jpegSegment(0xda, [1, 1, 0, 0, 0x3f, 0]),
      0x12,
      0xff,
      0xd9,
    ])

    const res = await parseImageMetadata(jpeg, 'image/jpeg')
    expect(res.rawInspection).toEqual({ ok: false, reason: 'metadata', detail: 'jfif thumbnail' })
    expect(res.fields.find((f) => f.id === 'jpeg.jfif.thumb.0')).toMatchObject({
      category: 'embedded',
      label: 'JFIF Embedded Thumbnail',
      sensitive: true,
    })
    expect(res.fields.find((f) => f.id === 'jpeg.app14.1')).toMatchObject({
      category: 'other',
      label: 'JPEG APP14 Segment',
    })
  })
})
