import type {
  ImageDimensions,
  InspectResult,
  SupportedImageMime,
  SupportedMime,
} from '~/types/files'

// Byte-level allowlist inspector and zero-decode header dimension reader for JPEG, PNG, and WebP.
// Every segment or chunk must belong to the known-safe static pixel/color allowlist; any EXIF, GPS,
// XMP, IPTC, comment, timestamp, multi-frame animation chunk, unknown private chunk, or trailing
// data after EOF rejects the file.

const ok: InspectResult = { ok: true }
const malformed = (detail: string): InspectResult => ({ ok: false, reason: 'malformed', detail })
const metadata = (detail: string): InspectResult => ({ ok: false, reason: 'metadata', detail })

const ascii = (b: Uint8Array, start: number, end: number) => {
  const safeEnd = Math.min(b.length, Math.max(start, end))
  let out = ''
  for (let i = start; i < safeEnd; i++) out += String.fromCharCode(b[i]!)
  return out
}

const startsWith = (b: Uint8Array, prefix: number[], at = 0) =>
  b.length >= at + prefix.length && prefix.every((v, i) => b[at + i] === v)

/** Identifies a supported file strictly by magic bytes; never trusts `File.type` or extensions. */
export function sniffMime(bytes: Uint8Array): SupportedMime | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp'
  if (ascii(bytes, 0, 5) === '%PDF-') return 'application/pdf'
  return null
}

// --- Header Dimension Reader (Zero Pixel Decode) -------------------------------------------------

function readJpegDimensions(b: Uint8Array): ImageDimensions | null {
  if (!startsWith(b, [0xff, 0xd8])) return null
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let i = 2
  while (i < b.length) {
    if (b[i] !== 0xff) return null
    while (i < b.length && b[i] === 0xff) i++
    const marker = b[i++]
    if (marker === undefined || marker === 0xd9) return null
    if (marker === 0x01 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) continue
    if (i + 2 > b.length) return null
    const length = view.getUint16(i, false)
    if (length < 2 || i + length > b.length) return null
    if (JPEG_SOF.has(marker)) {
      if (length < 7) return null
      const height = view.getUint16(i + 3, false)
      const width = view.getUint16(i + 5, false)
      return width > 0 && height > 0 ? { width, height } : null
    }
    i += length
    if (marker === 0xda) return null
  }
  return null
}

function readPngDimensions(b: Uint8Array): ImageDimensions | null {
  if (!startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return null
  if (b.length < 24 || ascii(b, 12, 16) !== 'IHDR') return null
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const ihl = view.getUint32(8, false)
  if (ihl < 8) return null
  const width = view.getUint32(16, false)
  const height = view.getUint32(20, false)
  return width > 0 && height > 0 ? { width, height } : null
}

function readWebpDimensions(b: Uint8Array): ImageDimensions | null {
  if (b.length < 20 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 12) !== 'WEBP') return null
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const riffEnd = Math.min(b.length, 8 + view.getUint32(4, true))
  let i = 12
  while (i + 8 <= riffEnd) {
    const type = ascii(b, i, i + 4)
    const size = view.getUint32(i + 4, true)
    const dataStart = i + 8
    if (dataStart + size > riffEnd) return null

    if (type === 'VP8X' && size >= 10) {
      const width =
        1 + ((b[dataStart + 4]! | (b[dataStart + 5]! << 8) | (b[dataStart + 6]! << 16)) >>> 0)
      const height =
        1 + ((b[dataStart + 7]! | (b[dataStart + 8]! << 8) | (b[dataStart + 9]! << 16)) >>> 0)
      return width > 0 && height > 0 ? { width, height } : null
    }
    if (type === 'VP8 ' && size >= 10) {
      if (b[dataStart + 3] === 0x9d && b[dataStart + 4] === 0x01 && b[dataStart + 5] === 0x2a) {
        const width = view.getUint16(dataStart + 6, true) & 0x3fff
        const height = view.getUint16(dataStart + 8, true) & 0x3fff
        return width > 0 && height > 0 ? { width, height } : null
      }
      return null
    }
    if (type === 'VP8L' && size >= 5) {
      if (b[dataStart] === 0x2f) {
        const bits = view.getUint32(dataStart + 1, true)
        const width = (bits & 0x3fff) + 1
        const height = ((bits >>> 14) & 0x3fff) + 1
        return width > 0 && height > 0 ? { width, height } : null
      }
      return null
    }

    i = dataStart + size + (size % 2)
  }
  return null
}

/**
 * Reads pixel `width` and `height` directly from JPEG, PNG, or WebP container headers without
 * allocating a decoded bitmap in memory. Used to block decompression / pixel bombs up front.
 */
export function readImageDimensions(
  bytes: Uint8Array,
  mime: SupportedImageMime,
): ImageDimensions | null {
  switch (mime) {
    case 'image/jpeg':
      return readJpegDimensions(bytes)
    case 'image/png':
      return readPngDimensions(bytes)
    case 'image/webp':
      return readWebpDimensions(bytes)
  }
}

// --- JPEG ----------------------------------------------------------------------------------------

export const JPEG_SOF = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
])

/** Shared APPn allowlist predicate used by `inspectImage`, `stripJpegMetadata`, and `parseImageMetadata`. */
export function jpegAppSegment(marker: number, payload: Uint8Array): InspectResult {
  const label = ascii(payload, 0, Math.min(payload.length, 12))
  // Allow only plain 14-byte JFIF with 0x0 thumbnails (never JFXX or embedded JFIF thumbnails),
  // ICC color profile, and fixed 12-byte Adobe color-transform marker.
  if (marker === 0xe0 && label.startsWith('JFIF\0')) {
    if (payload.length === 14 && payload[12] === 0 && payload[13] === 0) return ok
    if (payload.length > 14 && (payload[12] !== 0 || payload[13] !== 0)) {
      return metadata('jfif thumbnail')
    }
    return metadata('app0')
  }
  if (marker === 0xe2 && label.startsWith('ICC_PROFILE\0')) return ok
  if (marker === 0xee && label.startsWith('Adobe')) {
    return payload.length === 12 ? ok : metadata('app14')
  }
  if (marker === 0xe1) return metadata(label.startsWith('Exif') ? 'exif' : 'xmp')
  if (marker === 0xed) return metadata('iptc')
  return metadata(`app${marker - 0xe0}`)
}

function inspectJpeg(b: Uint8Array): InspectResult {
  if (!startsWith(b, [0xff, 0xd8])) return malformed('missing SOI marker')
  let i = 2
  let sawFrame = false
  let sawScan = false
  while (i < b.length) {
    if (b[i] !== 0xff) return malformed('expected a marker')
    while (b[i] === 0xff) i++ // fill bytes
    const marker = b[i++]
    if (marker === undefined) return malformed('truncated marker')
    if (marker === 0xd9) {
      if (!sawFrame || !sawScan) return malformed('no image data')
      return i === b.length ? ok : metadata('trailing data')
    }
    if (marker === 0x01 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) continue
    if (i + 2 > b.length) return malformed('truncated segment')
    const length = (b[i]! << 8) | b[i + 1]!
    if (length < 2 || i + length > b.length) return malformed('bad segment length')
    const payload = b.subarray(i + 2, i + length)
    i += length

    if (marker >= 0xe0 && marker <= 0xef) {
      const result = jpegAppSegment(marker, payload)
      if (!result.ok) return result
    } else if (marker === 0xfe) {
      return metadata('comment')
    } else if (JPEG_SOF.has(marker)) {
      sawFrame = true
    } else if (marker === 0xda) {
      sawScan = true
      while (i < b.length) {
        if (b[i] === 0xff) {
          const next = b[i + 1]
          if (next === undefined) return malformed('truncated scan')
          if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) break
        }
        i++
      }
    }
  }
  return malformed('missing end of image')
}

// --- PNG -----------------------------------------------------------------------------------------

// Static single-frame pixel/color chunks only (APNG `acTL`/`fcTL`/`fdAT` rejected so uninspected
// secondary animation frames can never pass standalone verification).
export const PNG_ALLOWED = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'iCCP',
  'sBIT',
  'bKGD',
  'hIST',
  'pHYs',
  'sPLT',
])

function inspectPng(b: Uint8Array): InspectResult {
  if (!startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return malformed('not a PNG')
  }
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let i = 8
  let first = true
  while (i + 12 <= b.length) {
    const length = view.getUint32(i)
    const type = ascii(b, i + 4, i + 8)
    if (first && type !== 'IHDR') return malformed('IHDR must come first')
    first = false
    if (!PNG_ALLOWED.has(type)) return metadata(type)
    const next = i + 12 + length
    if (next > b.length) return malformed('truncated chunk')
    i = next
    if (type === 'IEND') return i === b.length ? ok : metadata('trailing data')
  }
  return malformed('missing IEND')
}

// --- WebP ----------------------------------------------------------------------------------------

// Static single-frame chunks only (`ANIM`/`ANMF` multi-frame animation rejected).
export const WEBP_ALLOWED = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ICCP'])

function inspectWebp(b: Uint8Array): InspectResult {
  if (b.length < 12 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 12) !== 'WEBP') {
    return malformed('not a WebP')
  }
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  if (view.getUint32(4, true) + 8 !== b.length) return malformed('RIFF size mismatch')
  let i = 12
  let sawImage = false
  while (i + 8 <= b.length) {
    const type = ascii(b, i, i + 4)
    const size = view.getUint32(i + 4, true)
    if (!WEBP_ALLOWED.has(type)) return metadata(type.trim().toLowerCase())
    if (type === 'VP8 ' || type === 'VP8L') sawImage = true
    const next = i + 8 + size + (size % 2)
    if (next > b.length) return malformed('truncated chunk')
    i = next
  }
  if (i !== b.length) return malformed('trailing bytes')
  return sawImage ? ok : malformed('no image data')
}

/** Verifies that an image of the given magic-byte MIME contains zero metadata or trailing bytes. */
export function inspectImage(bytes: Uint8Array, mime: SupportedImageMime): InspectResult {
  switch (mime) {
    case 'image/jpeg':
      return inspectJpeg(bytes)
    case 'image/png':
      return inspectPng(bytes)
    case 'image/webp':
      return inspectWebp(bytes)
  }
}
