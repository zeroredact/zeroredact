import { createSampleDirtyPhoto } from './sample-files'
import { describe, expect, it } from 'vitest'
import { inspectImage } from './inspect-image'
import { stripJpegMetadata } from './strip-jpeg'
import { buildJpeg, jpegSegment } from './test-fixtures'

describe('stripJpegMetadata', () => {
  it('removes Exif (with GPS), XMP, IPTC, comments, and trailing bytes so inspectImage passes', () => {
    const dirty = buildJpeg({
      exif: true,
      xmp: true,
      iptc: true,
      comment: true,
      trailing: [1, 2, 3],
    })
    expect(inspectImage(dirty, 'image/jpeg').ok).toBe(false)
    const clean = stripJpegMetadata(dirty)!
    expect(clean).not.toBeNull()
    expect(inspectImage(clean, 'image/jpeg')).toEqual({ ok: true })
    expect(Buffer.from(clean).includes('Exif')).toBe(false)
  })

  it('preserves entropy-coded scan data and ICC color profiles byte-for-byte', () => {
    const clean = buildJpeg({ icc: true })
    const stripped = stripJpegMetadata(clean)!
    expect(Buffer.from(stripped).equals(Buffer.from(clean))).toBe(true)

    const dirty = buildJpeg({ exif: true, icc: true })
    const result = stripJpegMetadata(dirty)!
    expect(Buffer.from(result).equals(Buffer.from(clean))).toBe(true)
  })

  it('strips JFIF thumbnails/trailing bytes and oversized APP14 Adobe segments', () => {
    const base = buildJpeg({ jfif: false })
    const jfifThumb = jpegSegment(
      0xe0,
      [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0xde, 0xad, 0xbe],
    )
    const jfifExtra = jpegSegment(
      0xe0,
      [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0x01, 0x02],
    )
    const adobeOversized = jpegSegment(
      0xee,
      [0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 0, 0x99],
    )
    const dirty = new Uint8Array([
      ...base.subarray(0, 2),
      ...jfifThumb,
      ...jfifExtra,
      ...adobeOversized,
      ...base.subarray(2),
    ])

    expect(inspectImage(dirty, 'image/jpeg').ok).toBe(false)
    const stripped = stripJpegMetadata(dirty)!
    expect(stripped).not.toBeNull()
    expect(inspectImage(stripped, 'image/jpeg')).toEqual({ ok: true })
    expect(Buffer.from(stripped).equals(Buffer.from(base))).toBe(true)
  })

  it('returns null on malformed or scanless JPEGs', () => {
    expect(stripJpegMetadata(new Uint8Array([1, 2, 3]))).toBeNull()
    const jpeg = buildJpeg()
    expect(stripJpegMetadata(jpeg.subarray(0, jpeg.length - 2))).toBeNull()
    expect(stripJpegMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull()
  })
})

describe('stripJpegMetadata on WebKit canvas output', () => {
  it('removes the Exif and Photoshop/IPTC segments Safari adds when encoding', async () => {
    const sample = new Uint8Array(await (await createSampleDirtyPhoto()).arrayBuffer())
    const clean = stripJpegMetadata(sample)!
    const segment = (marker: number, text: string) => {
      const payload = Array.from(text, (c) => c.charCodeAt(0))
      return [0xff, marker, 0, payload.length + 2, ...payload]
    }
    const webkitStyle = new Uint8Array([
      ...clean.subarray(0, 2),
      ...segment(0xe1, 'Exif\0\0MM\0*'),
      ...segment(0xed, 'Photoshop 3.0\0'),
      ...clean.subarray(2),
    ])
    expect(inspectImage(webkitStyle, 'image/jpeg').ok).toBe(false)
    const stripped = stripJpegMetadata(webkitStyle)!
    expect(inspectImage(stripped, 'image/jpeg')).toEqual({ ok: true })
    expect(stripped).toEqual(clean)
  })
})
