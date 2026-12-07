import { JPEG_SOF, jpegAppSegment } from './inspect-image.js'

// Lossless byte-slice metadata scrubber for JPEGs (such as `/DCTDecode` image streams inside PDFs).
// Drops every segment `inspectImage` would reject (Exif/GPS, XMP, IPTC, other APPn, comments) and
// any trailing data after EOI (`0xFFD9`), copying the entropy-coded image scan byte-for-byte.
// Returns `null` if the input is not a structurally valid JPEG.

export function stripJpegMetadata(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  const kept: Uint8Array[] = [bytes.subarray(0, 2)]
  let length = 2
  const keep = (start: number, end: number) => {
    kept.push(bytes.subarray(start, end))
    length += end - start
  }
  const finish = (): Uint8Array<ArrayBuffer> => {
    const out = new Uint8Array(length)
    let at = 0
    for (const part of kept) {
      out.set(part, at)
      at += part.length
    }
    return out
  }

  let i = 2
  let sawFrame = false
  let sawScan = false
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return null
    const markerStart = i
    while (bytes[i] === 0xff) i++ // fill bytes
    const marker = bytes[i++]
    if (marker === undefined) return null
    if (marker === 0xd9) {
      if (!sawFrame || !sawScan) return null
      kept.push(Uint8Array.of(0xff, 0xd9))
      length += 2
      return finish()
    }
    if (marker === 0x01 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      keep(markerStart, i)
      continue
    }
    if (i + 2 > bytes.length) return null
    const segmentLength = (bytes[i]! << 8) | bytes[i + 1]!
    if (segmentLength < 2 || i + segmentLength > bytes.length) return null
    const segmentEnd = i + segmentLength
    const payload = bytes.subarray(i + 2, segmentEnd)

    let keepSegment = true
    if (marker >= 0xe0 && marker <= 0xef) keepSegment = jpegAppSegment(marker, payload).ok
    else if (marker === 0xfe) keepSegment = false
    else if (JPEG_SOF.has(marker)) sawFrame = true

    if (keepSegment) keep(markerStart, segmentEnd)
    i = segmentEnd

    if (marker === 0xda) {
      sawScan = true
      const dataStart = i
      while (i < bytes.length) {
        if (bytes[i] === 0xff) {
          const next = bytes[i + 1]
          if (next === undefined) return null
          if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) break
        }
        i++
      }
      keep(dataStart, i)
    }
  }
  return null
}
