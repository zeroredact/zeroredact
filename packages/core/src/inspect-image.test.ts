import { describe, expect, it } from 'vitest'
import { inspectImage, readImageDimensions, sniffMime } from './inspect-image.js'
import {
  buildJpeg,
  buildPdf,
  buildPng,
  buildWebp,
  exifWithGps,
  jpegSegment,
} from './test-fixtures.js'

const reason = (r: ReturnType<typeof inspectImage>) => (r.ok ? 'ok' : `${r.reason}:${r.detail}`)

describe('sniffMime & readImageDimensions', () => {
  it('identifies each allowed type by magic bytes', () => {
    expect(sniffMime(buildJpeg())).toBe('image/jpeg')
    expect(sniffMime(buildPng())).toBe('image/png')
    expect(sniffMime(buildWebp())).toBe('image/webp')
    expect(sniffMime(buildPdf())).toBe('application/pdf')
  })

  it('returns null for unsupported formats, HEIC, or short input', () => {
    const heic = new Uint8Array(
      [0, 0, 0, 0x18, ...'ftypheic'].map((c) => (typeof c === 'string' ? c.charCodeAt(0) : c)),
    )
    expect(sniffMime(heic)).toBeNull()
    expect(sniffMime(new Uint8Array([1, 2]))).toBeNull()
    expect(sniffMime(new Uint8Array())).toBeNull()
  })

  it('reads dimensions directly from JPEG, PNG, and WebP headers without pixel decoding', () => {
    expect(readImageDimensions(buildJpeg(), 'image/jpeg')).toEqual({ width: 1, height: 1 })
    expect(readImageDimensions(buildPng(), 'image/png')).toEqual({ width: 1, height: 1 })
    expect(readImageDimensions(buildWebp(), 'image/webp')).toEqual({ width: 1, height: 1 })

    // 14,000 x 14,000 (~784 MB RGBA) PNG header
    const basePng = buildPng()
    const oversizedPng = new Uint8Array(basePng)
    const view = new DataView(oversizedPng.buffer)
    view.setUint32(16, 14_000, false)
    view.setUint32(20, 14_000, false)
    expect(readImageDimensions(oversizedPng, 'image/png')).toEqual({
      width: 14_000,
      height: 14_000,
    })

    // VP8X extended WebP header (3840 x 2160)
    const vp8xPayload = [0, 0, 0, 0, 0xff, 0x0e, 0x00, 0x6f, 0x08, 0x00]
    const vp8xWebp = buildWebp([['VP8X', vp8xPayload]])
    expect(readImageDimensions(vp8xWebp, 'image/webp')).toEqual({ width: 3840, height: 2160 })

    // Valid VP8L lossless WebP header (320 x 240)
    const vp8lBits = (320 - 1) | ((240 - 1) << 14)
    const vp8lChunk = [
      0x52,
      0x49,
      0x46,
      0x46, // RIFF
      25,
      0,
      0,
      0,
      0x57,
      0x45,
      0x42,
      0x50, // WEBP
      0x56,
      0x50,
      0x38,
      0x4c, // VP8L
      13,
      0,
      0,
      0,
      0x2f,
      vp8lBits & 0xff,
      (vp8lBits >>> 8) & 0xff,
      (vp8lBits >>> 16) & 0xff,
      (vp8lBits >>> 24) & 0xff,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ]
    expect(readImageDimensions(new Uint8Array(vp8lChunk), 'image/webp')).toEqual({
      width: 320,
      height: 240,
    })

    // Malformed VP8 / VP8L headers missing bitstream sync bytes fail closed with null
    const badVp8 = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 22, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, 10, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0,
    ])
    expect(readImageDimensions(badVp8, 'image/webp')).toBeNull()

    const badVp8l = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 18, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c, 5, 0, 0,
      0, 0x00, 0, 0, 0, 0, 0,
    ])
    expect(readImageDimensions(badVp8l, 'image/webp')).toBeNull()
  })
})

describe('inspectImage: JPEG', () => {
  it('accepts a clean JPEG with or without JFIF, with ICC color profile, or 12-byte Adobe APP14', () => {
    expect(inspectImage(buildJpeg(), 'image/jpeg')).toEqual({ ok: true })
    expect(inspectImage(buildJpeg({ jfif: false }), 'image/jpeg')).toEqual({ ok: true })
    expect(inspectImage(buildJpeg({ icc: true }), 'image/jpeg')).toEqual({ ok: true })

    const base = buildJpeg({ jfif: false })
    const adobe12 = jpegSegment(0xee, [0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 0])
    const withAdobe = new Uint8Array([...base.subarray(0, 2), ...adobe12, ...base.subarray(2)])
    expect(inspectImage(withAdobe, 'image/jpeg')).toEqual({ ok: true })
  })

  it('rejects JFIF with thumbnails or trailing bytes and oversized APP14 Adobe segments', () => {
    const base = buildJpeg({ jfif: false })
    const jfifThumb = jpegSegment(
      0xe0,
      [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0xff, 0x00, 0xaa],
    )
    const withJfifThumb = new Uint8Array([
      ...base.subarray(0, 2),
      ...jfifThumb,
      ...base.subarray(2),
    ])
    expect(reason(inspectImage(withJfifThumb, 'image/jpeg'))).toBe('metadata:jfif thumbnail')

    const jfifExtra = jpegSegment(
      0xe0,
      [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xde, 0xad],
    )
    const withJfifExtra = new Uint8Array([
      ...base.subarray(0, 2),
      ...jfifExtra,
      ...base.subarray(2),
    ])
    expect(reason(inspectImage(withJfifExtra, 'image/jpeg'))).toBe('metadata:app0')

    const adobeOversized = jpegSegment(
      0xee,
      [0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 0, 0x42, 0x43],
    )
    const withOversizedAdobe = new Uint8Array([
      ...base.subarray(0, 2),
      ...adobeOversized,
      ...base.subarray(2),
    ])
    expect(reason(inspectImage(withOversizedAdobe, 'image/jpeg'))).toBe('metadata:app14')
  })

  it('rejects Exif with GPS', () => {
    expect(new TextDecoder('latin1').decode(Uint8Array.from(exifWithGps()))).toContain('Exif')
    expect(reason(inspectImage(buildJpeg({ exif: true }), 'image/jpeg'))).toBe('metadata:exif')
  })

  it('rejects XMP, IPTC, and comments', () => {
    expect(reason(inspectImage(buildJpeg({ xmp: true }), 'image/jpeg'))).toBe('metadata:xmp')
    expect(reason(inspectImage(buildJpeg({ iptc: true }), 'image/jpeg'))).toBe('metadata:iptc')
    expect(reason(inspectImage(buildJpeg({ comment: true }), 'image/jpeg'))).toBe(
      'metadata:comment',
    )
  })

  it('rejects trailing bytes appended after EOI', () => {
    expect(reason(inspectImage(buildJpeg({ trailing: [1, 2, 3] }), 'image/jpeg'))).toBe(
      'metadata:trailing data',
    )
  })

  it('rejects truncated or structureless JPEGs', () => {
    const jpeg = buildJpeg()
    expect(inspectImage(jpeg.subarray(0, jpeg.length - 2), 'image/jpeg')).toMatchObject({
      ok: false,
      reason: 'malformed',
    })
    expect(inspectImage(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg')).toMatchObject({
      ok: false,
      reason: 'malformed',
    })
  })

  it('detects metadata placed after scan data before EOI', () => {
    const jpeg = buildJpeg()
    const exif = buildJpeg({ exif: true }).subarray(2, 2 + 4 + exifWithGps().length)
    const spliced = new Uint8Array([...jpeg.subarray(0, jpeg.length - 2), ...exif, 0xff, 0xd9])
    expect(inspectImage(spliced, 'image/jpeg').ok).toBe(false)
  })
})

describe('inspectImage: PNG', () => {
  it('accepts clean PNGs including standard color chunks', () => {
    expect(inspectImage(buildPng(), 'image/png')).toEqual({ ok: true })
    expect(
      inspectImage(
        buildPng([
          ['gAMA', [0, 0, 0xb1, 0x8f]],
          ['sRGB', [0]],
        ]),
        'image/png',
      ),
    ).toEqual({ ok: true })
  })

  it.each(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME', 'acTL', 'fcTL', 'fdAT', 'prVt'])(
    'rejects %s chunk',
    (type) => {
      expect(reason(inspectImage(buildPng([[type, [1, 2, 3, 4]]]), 'image/png'))).toBe(
        `metadata:${type}`,
      )
    },
  )

  it('rejects trailing data and truncation', () => {
    expect(inspectImage(buildPng([], [1, 2]), 'image/png')).toMatchObject({
      ok: false,
      reason: 'metadata',
    })
    const png = buildPng()
    expect(inspectImage(png.subarray(0, png.length - 8), 'image/png')).toMatchObject({
      ok: false,
      reason: 'malformed',
    })
  })
})

describe('inspectImage: WebP', () => {
  it('accepts clean WebP files including ICCP', () => {
    expect(inspectImage(buildWebp(), 'image/webp')).toEqual({ ok: true })
    expect(inspectImage(buildWebp([['ICCP', [1, 2, 3, 4]]]), 'image/webp')).toEqual({ ok: true })
  })

  it('rejects EXIF, XMP, and multi-frame ANIM/ANMF chunks', () => {
    expect(reason(inspectImage(buildWebp([['EXIF', exifWithGps()]]), 'image/webp'))).toBe(
      'metadata:exif',
    )
    expect(reason(inspectImage(buildWebp([['XMP ', [60, 120, 62]]]), 'image/webp'))).toBe(
      'metadata:xmp',
    )
    expect(reason(inspectImage(buildWebp([['ANIM', [0, 0, 0, 0, 0, 0]]]), 'image/webp'))).toBe(
      'metadata:anim',
    )
    expect(reason(inspectImage(buildWebp([['ANMF', [0, 0, 0, 0]]]), 'image/webp'))).toBe(
      'metadata:anmf',
    )
  })

  it('rejects mismatched RIFF size', () => {
    const webp = buildWebp()
    expect(inspectImage(new Uint8Array([...webp, 0, 0]), 'image/webp')).toMatchObject({
      ok: false,
      reason: 'malformed',
    })
  })
})
