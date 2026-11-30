import type {
  InspectResult,
  MetadataCategory,
  MetadataField,
  SupportedImageMime,
} from '~/types/files'
import { JPEG_SOF, PNG_ALLOWED, WEBP_ALLOWED, jpegAppSegment } from '~/lib/files/inspect-image'

export interface ParseImageMetadataOptions {
  /** Overrides `MetadataField.source` on every emitted field (e.g. `"Embedded JPEG #1"`). */
  sourceOverride?: string
  /** Prefix prepended to every emitted `MetadataField.id` for uniqueness across embedded streams. */
  idPrefix?: string
}

export interface ImageMetadataParseResult {
  fields: MetadataField[]
  rawInspection: InspectResult
  animatedImage?: boolean
}

const CLEAN_RESULT: InspectResult = { ok: true }
const malformed = (detail: string): InspectResult => ({ ok: false, reason: 'malformed', detail })
const dirty = (detail: string): InspectResult => ({ ok: false, reason: 'metadata', detail })

const utf8Decoder = new TextDecoder('utf-8', { fatal: false })
const latin1Decoder = new TextDecoder('latin1')

const asciiSlice = (b: Uint8Array, start: number, end: number): string => {
  const safeEnd = Math.min(b.byteLength, Math.max(start, end))
  let out = ''
  for (let i = start; i < safeEnd; i++) {
    out += String.fromCharCode(b[i]!)
  }
  return out
}

const startsWithBytes = (b: Uint8Array, prefix: readonly number[], at = 0): boolean =>
  b.byteLength >= at + prefix.length && prefix.every((v, idx) => b[at + idx] === v)

const cleanText = (raw: string): string =>
  raw
    .replace(/\0+$/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .trim()

const decodeXmlEntities = (s: string): string =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

/** Formats EXIF `"YYYY:MM:DD HH:MM:SS"` timestamps into ISO-like `"YYYY-MM-DD HH:MM:SS"`. */
export function formatExifTimestamp(raw: string): string {
  const trimmed = cleanText(raw)
  const match = /^(\d{4}):(\d{2}):(\d{2})(?:\s+(\d{2}:\d{2}:\d{2}(?:\.\d+)?))?$/.exec(trimmed)
  if (!match) return trimmed
  const [, y, m, d, time] = match
  return time ? `${y}-${m}-${d} ${time}` : `${y}-${m}-${d}`
}

/**
 * Safely inflates RFC 1950 zlib-wrapped streams (PNG `zTXt`, compressed `iTXt`, compressed XMP)
 * using the standard Web `DecompressionStream` API with a strict byte ceiling.
 */
export async function inflateZlibBounded(
  data: Uint8Array,
  maxBytes = 256 * 1024,
): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined' || data.byteLength === 0) return null
  try {
    const ds = new DecompressionStream('deflate')
    const writer = ds.writable.getWriter()
    const reader = ds.readable.getReader()
    const writeDone = writer
      .write(new Uint8Array(data))
      .then(() => writer.close())
      .catch(() => {})

    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        await writeDone
        return null
      }
      chunks.push(value)
    }
    await writeDone

    const out = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      out.set(chunk, offset)
      offset += chunk.byteLength
    }
    return out
  } catch {
    return null
  }
}

// --- XMP Packet Parser ------------------------------------------------------------------------------------

export function parseXmpPacket(
  rawBytes: Uint8Array,
  defaultSource: string,
  options: ParseImageMetadataOptions = {},
): MetadataField[] {
  const prefix = options.idPrefix ?? ''
  const source = options.sourceOverride ?? defaultSource
  let xml = utf8Decoder.decode(rawBytes)
  const xapHeader = 'http://ns.adobe.com/xap/1.0/\0'
  if (xml.startsWith(xapHeader)) {
    xml = xml.slice(xapHeader.length)
  } else {
    const nulIdx = xml.indexOf('\0')
    if (nulIdx !== -1 && nulIdx < 64 && xml.slice(0, nulIdx).includes('ns.adobe.com')) {
      xml = xml.slice(nulIdx + 1)
    }
  }

  const scanXml = xml.length > 256 * 1024 ? xml.slice(0, 256 * 1024) : xml

  const fields: MetadataField[] = []

  // Extract dc:creator (either nested <rdf:li> items or direct text / attribute)
  const creatorBlock = /<dc:creator\b[^>]*>([\s\S]*?)<\/dc:creator>/i.exec(scanXml)
  let creatorValue = ''
  if (creatorBlock?.[1]) {
    const liMatches = [...creatorBlock[1].matchAll(/<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/gi)]
    if (liMatches.length > 0) {
      creatorValue = liMatches
        .map((m) => cleanText(decodeXmlEntities(m[1] ?? '')))
        .filter(Boolean)
        .join(', ')
    } else {
      creatorValue = cleanText(decodeXmlEntities(creatorBlock[1].replace(/<[^>]+>/g, '')))
    }
  } else {
    const creatorAttr = /\bdc:creator="([^"]+)"/i.exec(scanXml)
    if (creatorAttr?.[1]) creatorValue = cleanText(decodeXmlEntities(creatorAttr[1]))
  }

  if (creatorValue) {
    fields.push({
      id: `${prefix}xmp.creator`,
      category: 'author',
      label: 'XMP Creator',
      value: creatorValue,
      source,
      sensitive: true,
    })
  }

  // Extract xmp:CreatorTool
  const toolElem = /<xmp:CreatorTool\b[^>]*>([\s\S]*?)<\/xmp:CreatorTool>/i.exec(scanXml)
  const toolAttr = /\bxmp:CreatorTool="([^"]+)"/i.exec(scanXml)
  const toolValue = cleanText(decodeXmlEntities(toolElem?.[1] ?? toolAttr?.[1] ?? ''))
  if (toolValue) {
    fields.push({
      id: `${prefix}xmp.creatorTool`,
      category: 'document',
      label: 'XMP Creator Tool',
      value: toolValue,
      source,
    })
  }

  const trimmedXml = xml.trim()
  fields.push({
    id: `${prefix}xmp.packet`,
    category: 'document',
    label: 'XMP Metadata Packet',
    value: `Present (${trimmedXml.length || rawBytes.byteLength} bytes XML)`,
    source,
    ...(creatorValue ? { sensitive: true } : {}),
  })

  return fields
}

// --- TIFF / EXIF Parser -----------------------------------------------------------------------------------

const TIFF_TYPE_SIZE: Record<number, number> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  6: 1, // SBYTE
  7: 1, // UNDEFINED
  8: 2, // SSHORT
  9: 4, // SLONG
  10: 8, // SRATIONAL
}

interface TiffEntry {
  tag: number
  type: number
  count: number
  valueOffset: number
  byteLength: number
}

function readIfdEntries(
  view: DataView,
  ifdOffset: number,
  le: boolean,
  visited: Set<number>,
): { entries: TiffEntry[]; nextIfdOffset: number } | null {
  if (visited.has(ifdOffset) || ifdOffset < 8 || ifdOffset + 2 > view.byteLength) return null
  visited.add(ifdOffset)

  const entryCount = view.getUint16(ifdOffset, le)
  const tableEnd = ifdOffset + 2 + entryCount * 12
  if (tableEnd > view.byteLength) return null

  const entries: TiffEntry[] = []
  for (let idx = 0; idx < entryCount; idx++) {
    const base = ifdOffset + 2 + idx * 12
    const tag = view.getUint16(base, le)
    const type = view.getUint16(base + 2, le)
    const count = view.getUint32(base + 4, le)
    const unitSize = TIFF_TYPE_SIZE[type]
    if (!unitSize || count === 0) continue

    const byteLength = count * unitSize
    if (!Number.isSafeInteger(byteLength) || byteLength < 0) continue

    const valueOffset = byteLength <= 4 ? base + 8 : view.getUint32(base + 8, le)
    if (valueOffset < 0 || valueOffset + byteLength > view.byteLength) continue

    entries.push({ tag, type, count, valueOffset, byteLength })
  }

  const nextIfdOffset = tableEnd + 4 <= view.byteLength ? view.getUint32(tableEnd, le) : 0
  return { entries, nextIfdOffset }
}

function readAsciiEntry(tiff: Uint8Array, entry: TiffEntry): string {
  const slice = tiff.subarray(entry.valueOffset, entry.valueOffset + entry.byteLength)
  const zeroAt = slice.indexOf(0)
  const trimmed = zeroAt === -1 ? slice : slice.subarray(0, zeroAt)
  return cleanText(utf8Decoder.decode(trimmed))
}

function readUintEntry(view: DataView, entry: TiffEntry, le: boolean): number | null {
  if (entry.count < 1) return null
  if (entry.type === 1) return view.getUint8(entry.valueOffset)
  if (entry.type === 3) return view.getUint16(entry.valueOffset, le)
  if (entry.type === 4) return view.getUint32(entry.valueOffset, le)
  return null
}

function readRationals(view: DataView, entry: TiffEntry, le: boolean): number[] {
  if (entry.type !== 5 && entry.type !== 10) return []
  const values: number[] = []
  for (let i = 0; i < entry.count; i++) {
    const pos = entry.valueOffset + i * 8
    if (pos + 8 > view.byteLength) break
    const num = entry.type === 10 ? view.getInt32(pos, le) : view.getUint32(pos, le)
    const den = entry.type === 10 ? view.getInt32(pos + 4, le) : view.getUint32(pos + 4, le)
    if (den === 0) {
      values.push(0)
    } else {
      values.push(num / den)
    }
  }
  return values
}

function decodeExifUserComment(tiff: Uint8Array, entry: TiffEntry, le: boolean): string {
  const raw = tiff.subarray(entry.valueOffset, entry.valueOffset + entry.byteLength)
  if (entry.type === 2) return readAsciiEntry(tiff, entry)
  if (raw.byteLength <= 8) return cleanText(utf8Decoder.decode(raw))

  const header = asciiSlice(raw, 0, 8)
  const payload = raw.subarray(8)
  if (header.startsWith('ASCII')) {
    return cleanText(utf8Decoder.decode(payload))
  }
  if (header.startsWith('UNICODE')) {
    const dec = new TextDecoder(le ? 'utf-16le' : 'utf-16be', { fatal: false })
    return cleanText(dec.decode(payload))
  }
  return cleanText(utf8Decoder.decode(payload))
}

export function parseExifBlock(
  payload: Uint8Array,
  defaultSource: string,
  options: ParseImageMetadataOptions = {},
): MetadataField[] {
  const prefix = options.idPrefix ?? ''
  const source = options.sourceOverride ?? defaultSource

  // Strip optional 6-byte "Exif\0\0" header (standard in JPEG APP1; sometimes present in WebP/PNG)
  let tiffStart = 0
  if (
    payload.byteLength >= 6 &&
    asciiSlice(payload, 0, 4) === 'Exif' &&
    payload[4] === 0 &&
    payload[5] === 0
  ) {
    tiffStart = 6
  }

  const tiff = payload.subarray(tiffStart)
  if (tiff.byteLength < 8) {
    return [
      {
        id: `${prefix}exif.raw`,
        category: 'other',
        label: 'EXIF Metadata Segment',
        value: `${payload.byteLength} bytes`,
        source,
      },
    ]
  }

  const byteOrder = asciiSlice(tiff, 0, 2)
  if (byteOrder !== 'II' && byteOrder !== 'MM') {
    return [
      {
        id: `${prefix}exif.raw`,
        category: 'other',
        label: 'EXIF Metadata Segment',
        value: `${payload.byteLength} bytes`,
        source,
      },
    ]
  }

  const le = byteOrder === 'II'
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
  if (view.getUint16(2, le) !== 42) {
    return [
      {
        id: `${prefix}exif.raw`,
        category: 'other',
        label: 'EXIF Metadata Segment',
        value: `${payload.byteLength} bytes`,
        source,
      },
    ]
  }

  const ifd0Offset = view.getUint32(4, le)
  const visited = new Set<number>()
  const ifd0 = readIfdEntries(view, ifd0Offset, le, visited)
  if (!ifd0) {
    return [
      {
        id: `${prefix}exif.raw`,
        category: 'other',
        label: 'EXIF Metadata Segment',
        value: `${payload.byteLength} bytes`,
        source,
      },
    ]
  }

  let exifSubIfdOffset: number | null = null
  let gpsIfdOffset: number | null = null
  const fields: MetadataField[] = []
  const seenIds = new Set<string>()

  const pushField = (field: MetadataField) => {
    if (!field.value || seenIds.has(field.id)) return
    seenIds.add(field.id)
    fields.push(field)
  }

  const handleStandardEntries = (entries: TiffEntry[]) => {
    for (const entry of entries) {
      switch (entry.tag) {
        case 0x8769: {
          const ptr = readUintEntry(view, entry, le)
          if (ptr !== null) exifSubIfdOffset = ptr
          break
        }
        case 0x8825: {
          const ptr = readUintEntry(view, entry, le)
          if (ptr !== null) gpsIfdOffset = ptr
          break
        }
        case 0x010f: {
          pushField({
            id: `${prefix}exif.Make`,
            category: 'device',
            label: 'Camera Make',
            value: readAsciiEntry(tiff, entry),
            source,
          })
          break
        }
        case 0x0110: {
          pushField({
            id: `${prefix}exif.Model`,
            category: 'device',
            label: 'Camera Model',
            value: readAsciiEntry(tiff, entry),
            source,
          })
          break
        }
        case 0xa433: {
          pushField({
            id: `${prefix}exif.LensMake`,
            category: 'device',
            label: 'Lens Make',
            value: readAsciiEntry(tiff, entry),
            source,
          })
          break
        }
        case 0xa434: {
          pushField({
            id: `${prefix}exif.LensModel`,
            category: 'device',
            label: 'Lens Model',
            value: readAsciiEntry(tiff, entry),
            source,
          })
          break
        }
        case 0xa431: {
          pushField({
            id: `${prefix}exif.BodySerialNumber`,
            category: 'device',
            label: 'Camera Serial Number',
            value: readAsciiEntry(tiff, entry),
            source,
            sensitive: true,
          })
          break
        }
        case 0x013c: {
          pushField({
            id: `${prefix}exif.HostComputer`,
            category: 'device',
            label: 'Host Computer',
            value: readAsciiEntry(tiff, entry),
            source,
            sensitive: true,
          })
          break
        }
        case 0x013b: {
          pushField({
            id: `${prefix}exif.Artist`,
            category: 'author',
            label: 'Artist / Author',
            value: readAsciiEntry(tiff, entry),
            source,
            sensitive: true,
          })
          break
        }
        case 0x8298: {
          pushField({
            id: `${prefix}exif.Copyright`,
            category: 'author',
            label: 'Copyright',
            value: readAsciiEntry(tiff, entry),
            source,
            sensitive: true,
          })
          break
        }
        case 0xa430: {
          pushField({
            id: `${prefix}exif.CameraOwnerName`,
            category: 'author',
            label: 'Camera Owner',
            value: readAsciiEntry(tiff, entry),
            source,
            sensitive: true,
          })
          break
        }
        case 0x0131: {
          pushField({
            id: `${prefix}exif.Software`,
            category: 'document',
            label: 'Software',
            value: readAsciiEntry(tiff, entry),
            source,
          })
          break
        }
        case 0x010e: {
          pushField({
            id: `${prefix}exif.ImageDescription`,
            category: 'document',
            label: 'Image Description',
            value: readAsciiEntry(tiff, entry),
            source,
          })
          break
        }
        case 0x0132: {
          pushField({
            id: `${prefix}exif.DateTime`,
            category: 'timestamps',
            label: 'Modify Date',
            value: formatExifTimestamp(readAsciiEntry(tiff, entry)),
            source,
          })
          break
        }
        case 0x9003: {
          pushField({
            id: `${prefix}exif.DateTimeOriginal`,
            category: 'timestamps',
            label: 'Date Taken',
            value: formatExifTimestamp(readAsciiEntry(tiff, entry)),
            source,
          })
          break
        }
        case 0x9004: {
          pushField({
            id: `${prefix}exif.DateTimeDigitized`,
            category: 'timestamps',
            label: 'Date Digitized',
            value: formatExifTimestamp(readAsciiEntry(tiff, entry)),
            source,
          })
          break
        }
        case 0x9286: {
          const comment = decodeExifUserComment(tiff, entry, le)
          if (comment) {
            pushField({
              id: `${prefix}exif.UserComment`,
              category: 'other',
              label: 'EXIF User Comment',
              value: comment,
              source,
              sensitive: true,
            })
          }
          break
        }
      }
    }
  }

  handleStandardEntries(ifd0.entries)

  if (exifSubIfdOffset !== null) {
    const subIfd = readIfdEntries(view, exifSubIfdOffset, le, visited)
    if (subIfd) handleStandardEntries(subIfd.entries)
  }

  // GPS IFD (0x8825) — place GPS at the top of discovered EXIF fields for high visibility
  if (gpsIfdOffset !== null) {
    const gpsIfd = readIfdEntries(view, gpsIfdOffset, le, visited)
    if (gpsIfd) {
      let latRef = ''
      let lonRef = ''
      let latParts: number[] = []
      let lonParts: number[] = []
      let altRef = 0
      let altMeters: number | null = null
      let gpsDate = ''

      for (const entry of gpsIfd.entries) {
        switch (entry.tag) {
          case 0x0001:
            latRef = readAsciiEntry(tiff, entry).toUpperCase()
            break
          case 0x0002:
            latParts = readRationals(view, entry, le)
            break
          case 0x0003:
            lonRef = readAsciiEntry(tiff, entry).toUpperCase()
            break
          case 0x0004:
            lonParts = readRationals(view, entry, le)
            break
          case 0x0005: {
            const refVal = readUintEntry(view, entry, le)
            if (refVal !== null) altRef = refVal
            break
          }
          case 0x0006: {
            const alts = readRationals(view, entry, le)
            if (alts.length > 0 && Number.isFinite(alts[0])) altMeters = alts[0]!
            break
          }
          case 0x001d:
            gpsDate = formatExifTimestamp(readAsciiEntry(tiff, entry))
            break
        }
      }

      if (latParts.length >= 2 && lonParts.length >= 2) {
        const latDeg = Math.abs(latParts[0] ?? 0)
        const latMin = Math.abs(latParts[1] ?? 0)
        const latSec = Math.abs(latParts[2] ?? 0)
        const lonDeg = Math.abs(lonParts[0] ?? 0)
        const lonMin = Math.abs(lonParts[1] ?? 0)
        const lonSec = Math.abs(lonParts[2] ?? 0)

        const latDec = latDeg + latMin / 60 + latSec / 3600
        const lonDec = lonDeg + lonMin / 60 + lonSec / 3600
        const ns = latRef === 'S' || (latRef === '' && (latParts[0] ?? 0) < 0) ? 'S' : 'N'
        const ew = lonRef === 'W' || (lonRef === '' && (lonParts[0] ?? 0) < 0) ? 'W' : 'E'

        let altSuffix = ''
        if (altMeters !== null && Number.isFinite(altMeters)) {
          const signedAlt = altRef === 1 ? -Math.abs(altMeters) : Math.abs(altMeters)
          const formattedAlt = Number.isInteger(signedAlt)
            ? String(signedAlt)
            : signedAlt.toFixed(1).replace(/\.0$/, '')
          altSuffix = ` (${formattedAlt} m)`
        }

        fields.unshift({
          id: `${prefix}exif.gps`,
          category: 'location',
          label: 'GPS Coordinates',
          value: `${latDec.toFixed(4)}° ${ns}, ${lonDec.toFixed(4)}° ${ew}${altSuffix}`,
          source,
          sensitive: true,
        })
      }

      if (gpsDate) {
        pushField({
          id: `${prefix}exif.GPSDateStamp`,
          category: 'timestamps',
          label: 'GPS Date',
          value: gpsDate,
          source,
          sensitive: true,
        })
      }
    }
  }

  // IFD1 (Embedded Thumbnail)
  if (ifd0.nextIfdOffset > 0) {
    const ifd1 = readIfdEntries(view, ifd0.nextIfdOffset, le, visited)
    if (ifd1 && ifd1.entries.length > 0) {
      let thumbLength: number | null = null
      for (const entry of ifd1.entries) {
        if (entry.tag === 0x0202) {
          thumbLength = readUintEntry(view, entry, le)
        }
      }
      pushField({
        id: `${prefix}exif.thumbnail`,
        category: 'embedded',
        label: 'Embedded EXIF Thumbnail',
        value:
          thumbLength !== null && thumbLength > 0
            ? `Preview image (${thumbLength} bytes)`
            : 'Preview image present in IFD1',
        source,
        sensitive: true,
      })
    }
  }

  if (fields.length === 0) {
    fields.push({
      id: `${prefix}exif.present`,
      category: 'other',
      label: 'EXIF Metadata Segment',
      value: `${ifd0.entries.length} TIFF tag(s) present`,
      source,
    })
  }

  return fields
}

// --- JPEG IPTC (APP13) Parser -----------------------------------------------------------------------------

function parseIptcApp13(
  payload: Uint8Array,
  defaultSource: string,
  options: ParseImageMetadataOptions = {},
): MetadataField[] {
  const prefix = options.idPrefix ?? ''
  const source = options.sourceOverride ?? defaultSource
  const fields: MetadataField[] = []

  // Scan Photoshop 3.0\0 -> 8BIM blocks -> resource 0x0404 (IPTC-NAA)
  let pos = asciiSlice(payload, 0, 14) === 'Photoshop 3.0\0' ? 14 : 0
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)

  while (pos + 12 <= payload.byteLength) {
    if (asciiSlice(payload, pos, pos + 4) !== '8BIM') break
    const resourceId = view.getUint16(pos + 4, false)
    const nameLen = payload[pos + 6]!
    // Pascal string (1 length byte + nameLen) padded to even byte count
    const paddedNameLen = (1 + nameLen + 1) & ~1
    const sizeOffset = pos + 6 + paddedNameLen
    if (sizeOffset + 4 > payload.byteLength) break
    const dataSize = view.getUint32(sizeOffset, false)
    const dataStart = sizeOffset + 4
    if (dataStart + dataSize > payload.byteLength) break

    if (resourceId === 0x0404 && dataSize >= 5) {
      const iptc = payload.subarray(dataStart, dataStart + dataSize)
      const iptcView = new DataView(iptc.buffer, iptc.byteOffset, iptc.byteLength)
      let idx = 0
      let iptcIndex = 0
      while (idx + 5 <= iptc.byteLength) {
        if (iptc[idx] !== 0x1c) break
        const record = iptc[idx + 1]!
        const dataset = iptc[idx + 2]!
        const len = iptcView.getUint16(idx + 3, false)
        const valStart = idx + 5
        if (valStart + len > iptc.byteLength) break
        if (record === 2 && len > 0) {
          const val = cleanText(utf8Decoder.decode(iptc.subarray(valStart, valStart + len)))
          if (val) {
            if (dataset === 80) {
              fields.push({
                id: `${prefix}iptc.byline.${iptcIndex++}`,
                category: 'author',
                label: 'IPTC Author / By-line',
                value: val,
                source,
                sensitive: true,
              })
            } else if (dataset === 116) {
              fields.push({
                id: `${prefix}iptc.copyright.${iptcIndex++}`,
                category: 'author',
                label: 'IPTC Copyright',
                value: val,
                source,
                sensitive: true,
              })
            } else if (dataset === 120) {
              fields.push({
                id: `${prefix}iptc.caption.${iptcIndex++}`,
                category: 'document',
                label: 'IPTC Caption',
                value: val,
                source,
              })
            }
          }
        }
        idx = valStart + len
      }
    }

    pos = dataStart + ((dataSize + 1) & ~1)
  }

  fields.push({
    id: `${prefix}iptc.block`,
    category: 'document',
    label: 'IPTC / Photoshop Metadata',
    value: `Present (${payload.byteLength} bytes APP13)`,
    source,
  })

  return fields
}

// --- JPEG Container Scanner -------------------------------------------------------------------------------

function parseJpegMetadata(
  b: Uint8Array,
  options: ParseImageMetadataOptions = {},
): ImageMetadataParseResult {
  if (!startsWithBytes(b, [0xff, 0xd8, 0xff])) {
    return { fields: [], rawInspection: malformed('invalid JPEG SOI header') }
  }

  const prefix = options.idPrefix ?? ''
  const fields: MetadataField[] = []
  let firstDirty: InspectResult | null = null
  const recordDirty = (detail: string) => {
    if (!firstDirty) firstDirty = dirty(detail)
  }

  let i = 2
  let sawFrame = false
  let sawScan = false
  let commentCount = 0
  let appSegmentCount = 0

  while (i < b.byteLength) {
    if (b[i] !== 0xff) {
      return { fields, rawInspection: malformed('expected a marker') }
    }
    while (i < b.byteLength && b[i] === 0xff) i++
    const marker = b[i++]
    if (marker === undefined) {
      return { fields, rawInspection: malformed('truncated marker') }
    }

    if (marker === 0xd9) {
      if (!sawFrame || !sawScan) {
        return { fields, rawInspection: malformed('no image data') }
      }
      if (i < b.byteLength) {
        recordDirty('trailing data')
        fields.push({
          id: `${prefix}jpeg.trailing`,
          category: 'embedded',
          label: 'Trailing Bytes After EOI',
          value: `${b.byteLength - i} hidden byte(s) appended after image end`,
          source: options.sourceOverride ?? 'JPEG Post-EOI',
          sensitive: true,
        })
      }
      return { fields, rawInspection: firstDirty ?? CLEAN_RESULT }
    }

    if (marker === 0x01 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue
    }

    if (i + 2 > b.byteLength) {
      return { fields, rawInspection: malformed('truncated segment') }
    }
    const segLength = (b[i]! << 8) | b[i + 1]!
    if (segLength < 2 || i + segLength > b.byteLength) {
      return { fields, rawInspection: malformed('bad segment length') }
    }
    const payload = b.subarray(i + 2, i + segLength)
    i += segLength

    if (marker >= 0xe0 && marker <= 0xef) {
      const appCheck = jpegAppSegment(marker, payload)
      if (!appCheck.ok) {
        const label = asciiSlice(payload, 0, Math.min(payload.byteLength, 32))
        const segIdx = appSegmentCount++
        if (marker === 0xe1 && label.startsWith('Exif')) {
          recordDirty('exif')
          fields.push(
            ...parseExifBlock(payload, 'JPEG APP1 Exif', {
              ...options,
              idPrefix: segIdx === 0 ? prefix : `${prefix}s${segIdx}.`,
            }),
          )
        } else if (
          marker === 0xe1 &&
          (label.startsWith('http://ns.adobe.com/xap/1.0/') ||
            label.startsWith('<?xpacket') ||
            label.startsWith('<x:xmpmeta'))
        ) {
          recordDirty('xmp')
          fields.push(
            ...parseXmpPacket(payload, 'JPEG APP1 XMP', {
              ...options,
              idPrefix: segIdx === 0 ? prefix : `${prefix}s${segIdx}.`,
            }),
          )
        } else if (marker === 0xe1) {
          recordDirty('xmp')
          fields.push({
            id: `${prefix}jpeg.app1.${segIdx}`,
            category: 'other',
            label: 'JPEG APP1 Metadata',
            value: `${payload.byteLength} bytes`,
            source: options.sourceOverride ?? 'JPEG APP1',
          })
        } else if (marker === 0xed) {
          recordDirty('iptc')
          fields.push(
            ...parseIptcApp13(payload, 'JPEG APP13 IPTC', {
              ...options,
              idPrefix: segIdx === 0 ? prefix : `${prefix}s${segIdx}.`,
            }),
          )
        } else if (marker === 0xe0 && label.startsWith('JFIF\0')) {
          recordDirty(appCheck.detail)
          fields.push({
            id: `${prefix}jpeg.jfif.thumb.${segIdx}`,
            category: 'embedded',
            label: 'JFIF Embedded Thumbnail',
            value: `${payload.byteLength} bytes`,
            source: options.sourceOverride ?? 'JPEG APP0',
            sensitive: true,
          })
        } else {
          const appNum = marker - 0xe0
          recordDirty(appCheck.detail)
          const isJfxx = marker === 0xe0 && label.startsWith('JFXX\0')
          fields.push({
            id: `${prefix}jpeg.app${appNum}.${segIdx}`,
            category: isJfxx ? 'embedded' : 'other',
            label: isJfxx ? 'JFXX Thumbnail Extension' : `JPEG APP${appNum} Segment`,
            value: `${payload.byteLength} bytes`,
            source: options.sourceOverride ?? `JPEG APP${appNum}`,
            ...(isJfxx ? { sensitive: true } : {}),
          })
        }
      }
    } else if (marker === 0xfe) {
      recordDirty('comment')
      const commentText = cleanText(utf8Decoder.decode(payload)) || '(empty comment)'
      fields.push({
        id: `${prefix}jpeg.com.${commentCount++}`,
        category: 'other',
        label: 'JPEG Comment',
        value: commentText,
        source: options.sourceOverride ?? 'JPEG COM',
        sensitive: true,
      })
    } else if (JPEG_SOF.has(marker)) {
      sawFrame = true
    } else if (marker === 0xda) {
      sawScan = true
      while (i < b.byteLength) {
        if (b[i] === 0xff) {
          const next = b[i + 1]
          if (next === undefined) {
            return { fields, rawInspection: malformed('truncated scan') }
          }
          if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) break
        }
        i++
      }
    }
  }

  return { fields, rawInspection: malformed('missing end of image') }
}

// --- PNG Container Scanner --------------------------------------------------------------------------------

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

function classifyPngTextKeyword(keyword: string): {
  category: MetadataCategory
  sensitive: boolean
} {
  const lower = keyword.toLowerCase()
  if (
    lower.includes('author') ||
    lower.includes('artist') ||
    lower.includes('creator') ||
    lower.includes('copyright') ||
    lower.includes('owner')
  ) {
    return { category: 'author', sensitive: true }
  }
  if (lower.includes('gps') || lower.includes('location')) {
    return { category: 'location', sensitive: true }
  }
  if (lower.includes('date') || lower.includes('time') || lower.includes('create')) {
    return { category: 'timestamps', sensitive: false }
  }
  if (lower.includes('comment') || lower.includes('source') || lower.includes('host')) {
    return { category: 'other', sensitive: true }
  }
  if (
    lower.includes('software') ||
    lower.includes('title') ||
    lower.includes('description') ||
    lower.includes('disclaimer')
  ) {
    return { category: 'document', sensitive: false }
  }
  return { category: 'other', sensitive: false }
}

async function parsePngMetadata(
  b: Uint8Array,
  options: ParseImageMetadataOptions = {},
): Promise<ImageMetadataParseResult> {
  if (!startsWithBytes(b, PNG_SIGNATURE)) {
    return { fields: [], rawInspection: malformed('invalid PNG signature') }
  }

  const prefix = options.idPrefix ?? ''
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const fields: MetadataField[] = []
  let firstDirty: InspectResult | null = null
  const recordDirty = (detail: string) => {
    if (!firstDirty) firstDirty = dirty(detail)
  }

  let i = 8
  let first = true
  let chunkCounter = 0

  while (i + 12 <= b.byteLength) {
    const length = view.getUint32(i, false)
    const type = asciiSlice(b, i + 4, i + 8)
    const dataStart = i + 8
    const chunkEnd = dataStart + length + 4 // includes 4-byte CRC
    if (chunkEnd > b.byteLength) {
      return { fields, rawInspection: malformed('truncated PNG chunk') }
    }
    if (first && type !== 'IHDR') {
      return { fields, rawInspection: malformed('missing IHDR') }
    }
    first = false

    const data = b.subarray(dataStart, dataStart + length)
    i = chunkEnd

    if (type === 'IEND') {
      if (i < b.byteLength) {
        recordDirty('trailing data')
        fields.push({
          id: `${prefix}png.trailing`,
          category: 'embedded',
          label: 'Trailing Bytes After IEND',
          value: `${b.byteLength - i} hidden byte(s) appended after PNG end`,
          source: options.sourceOverride ?? 'PNG Post-IEND',
          sensitive: true,
        })
      }
      return { fields, rawInspection: firstDirty ?? CLEAN_RESULT }
    }

    if (PNG_ALLOWED.has(type)) continue

    recordDirty(type)
    const idx = chunkCounter++

    if (type === 'tEXt') {
      const nul = data.indexOf(0)
      const keyword = nul !== -1 ? cleanText(latin1Decoder.decode(data.subarray(0, nul))) : 'Text'
      const textVal =
        nul !== -1
          ? cleanText(latin1Decoder.decode(data.subarray(nul + 1)))
          : cleanText(latin1Decoder.decode(data))
      const { category, sensitive } = classifyPngTextKeyword(keyword)
      fields.push({
        id: `${prefix}png.tEXt.${idx}`,
        category,
        label: keyword ? `PNG ${keyword}` : 'PNG Text',
        value: textVal || '(empty)',
        source: options.sourceOverride ?? 'PNG tEXt',
        ...(sensitive ? { sensitive: true } : {}),
      })
    } else if (type === 'zTXt') {
      const nul = data.indexOf(0)
      const keyword =
        nul !== -1 ? cleanText(latin1Decoder.decode(data.subarray(0, nul))) : 'Compressed Text'
      let decodedVal: string
      if (nul !== -1 && nul + 2 <= data.byteLength) {
        const compressed = data.subarray(nul + 2) // skip nul + 1-byte compression method
        const inflated = await inflateZlibBounded(compressed)
        decodedVal =
          inflated !== null
            ? cleanText(latin1Decoder.decode(inflated))
            : `(compressed text, ${compressed.byteLength} bytes)`
      } else {
        decodedVal = `(compressed text, ${data.byteLength} bytes)`
      }
      const { category, sensitive } = classifyPngTextKeyword(keyword)
      fields.push({
        id: `${prefix}png.zTXt.${idx}`,
        category,
        label: keyword ? `PNG ${keyword}` : 'PNG Compressed Text',
        value: decodedVal || '(empty)',
        source: options.sourceOverride ?? 'PNG zTXt',
        ...(sensitive ? { sensitive: true } : {}),
      })
    } else if (type === 'iTXt') {
      const nul = data.indexOf(0)
      const keyword =
        nul !== -1 ? cleanText(utf8Decoder.decode(data.subarray(0, nul))) : 'International Text'

      if (keyword === 'XML:com.adobe.xmp' && nul !== -1 && nul + 3 <= data.byteLength) {
        const compFlag = data[nul + 1]!
        // Skip languageTag\0 and translatedKeyword\0
        const langEnd = data.indexOf(0, nul + 3)
        const transEnd = langEnd !== -1 ? data.indexOf(0, langEnd + 1) : -1
        if (transEnd !== -1) {
          const rawBody = data.subarray(transEnd + 1)
          const xmlBytes = compFlag === 1 ? await inflateZlibBounded(rawBody) : rawBody
          if (xmlBytes) {
            fields.push(
              ...parseXmpPacket(xmlBytes, 'PNG iTXt XMP', {
                ...options,
                idPrefix: `${prefix}png.${idx}.`,
              }),
            )
            continue
          }
        }
      }

      let textVal = ''
      if (nul !== -1 && nul + 3 <= data.byteLength) {
        const compFlag = data[nul + 1]!
        const langEnd = data.indexOf(0, nul + 3)
        const transEnd = langEnd !== -1 ? data.indexOf(0, langEnd + 1) : -1
        if (transEnd !== -1) {
          const body = data.subarray(transEnd + 1)
          if (compFlag === 1) {
            const inflated = await inflateZlibBounded(body)
            textVal =
              inflated !== null
                ? cleanText(utf8Decoder.decode(inflated))
                : `(compressed UTF-8 text, ${body.byteLength} bytes)`
          } else {
            textVal = cleanText(utf8Decoder.decode(body))
          }
        }
      }
      const { category, sensitive } = classifyPngTextKeyword(keyword)
      fields.push({
        id: `${prefix}png.iTXt.${idx}`,
        category,
        label: keyword ? `PNG ${keyword}` : 'PNG iTXt',
        value: textVal || `Present (${data.byteLength} bytes)`,
        source: options.sourceOverride ?? 'PNG iTXt',
        ...(sensitive ? { sensitive: true } : {}),
      })
    } else if (type === 'tIME') {
      let formatted = `${data.byteLength} bytes`
      if (data.byteLength >= 7) {
        const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
        const year = dv.getUint16(0, false)
        const month = String(data[2]!).padStart(2, '0')
        const day = String(data[3]!).padStart(2, '0')
        const hour = String(data[4]!).padStart(2, '0')
        const minute = String(data[5]!).padStart(2, '0')
        const second = String(data[6]!).padStart(2, '0')
        formatted = `${year}-${month}-${day} ${hour}:${minute}:${second} UTC`
      }
      fields.push({
        id: `${prefix}png.tIME.${idx}`,
        category: 'timestamps',
        label: 'Last Modified (tIME)',
        value: formatted,
        source: options.sourceOverride ?? 'PNG tIME',
      })
    } else if (type === 'eXIf') {
      fields.push(
        ...parseExifBlock(data, 'PNG eXIf', {
          ...options,
          idPrefix: `${prefix}png.${idx}.`,
        }),
      )
    } else if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') {
      if (!fields.some((f) => f.id === `${prefix}png.animation`)) {
        fields.push({
          id: `${prefix}png.animation`,
          category: 'embedded',
          label: 'Animated PNG Frames (APNG)',
          value: 'Multi-frame animation present (export flattens to Frame 1)',
          source: options.sourceOverride ?? 'PNG acTL',
          sensitive: true,
        })
      }
    } else {
      fields.push({
        id: `${prefix}png.chunk.${idx}`,
        category: 'other',
        label: `PNG ${type} Chunk`,
        value: `${data.byteLength} bytes`,
        source: options.sourceOverride ?? 'PNG Chunk',
      })
    }
  }

  return { fields, rawInspection: malformed('missing IEND') }
}

// --- WebP Container Scanner -------------------------------------------------------------------------------

function parseWebpMetadata(
  b: Uint8Array,
  options: ParseImageMetadataOptions = {},
): ImageMetadataParseResult {
  if (b.byteLength < 12 || asciiSlice(b, 0, 4) !== 'RIFF' || asciiSlice(b, 8, 12) !== 'WEBP') {
    return { fields: [], rawInspection: malformed('invalid WebP RIFF header') }
  }

  const prefix = options.idPrefix ?? ''
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const riffSize = view.getUint32(4, true)
  const riffEnd = 8 + riffSize
  if (riffEnd > b.byteLength) {
    return { fields: [], rawInspection: malformed('truncated RIFF container') }
  }

  const fields: MetadataField[] = []
  let firstDirty: InspectResult | null = null
  const recordDirty = (detail: string) => {
    if (!firstDirty) firstDirty = dirty(detail)
  }

  let i = 12
  let sawImageChunk = false
  let chunkIndex = 0

  while (i + 8 <= riffEnd) {
    const fourCC = asciiSlice(b, i, i + 4)
    const size = view.getUint32(i + 4, true)
    const dataStart = i + 8
    const paddedEnd = dataStart + size + (size % 2)
    if (dataStart + size > riffEnd) {
      return { fields, rawInspection: malformed('bad WebP chunk size') }
    }

    const payload = b.subarray(dataStart, dataStart + size)
    i = Math.min(riffEnd, paddedEnd)

    if (fourCC === 'VP8 ' || fourCC === 'VP8L') sawImageChunk = true
    if (WEBP_ALLOWED.has(fourCC)) continue

    recordDirty(fourCC.trim() || fourCC)
    const idx = chunkIndex++

    if (fourCC === 'EXIF') {
      fields.push(
        ...parseExifBlock(payload, 'WebP EXIF', {
          ...options,
          idPrefix: `${prefix}webp.${idx}.`,
        }),
      )
    } else if (fourCC === 'XMP ' || fourCC === 'XMP\0') {
      fields.push(
        ...parseXmpPacket(payload, 'WebP XMP', {
          ...options,
          idPrefix: `${prefix}webp.${idx}.`,
        }),
      )
    } else if (fourCC === 'ANIM' || fourCC === 'ANMF') {
      if (fourCC === 'ANMF') sawImageChunk = true
      if (!fields.some((f) => f.id === `${prefix}webp.animation`)) {
        fields.push({
          id: `${prefix}webp.animation`,
          category: 'embedded',
          label: 'Animated WebP Frames',
          value: 'Multi-frame animation present (export flattens to Frame 1)',
          source: options.sourceOverride ?? 'WebP ANIM',
          sensitive: true,
        })
      }
    } else {
      fields.push({
        id: `${prefix}webp.chunk.${idx}`,
        category: 'other',
        label: `WebP ${fourCC.trim()} Chunk`,
        value: `${payload.byteLength} bytes`,
        source: options.sourceOverride ?? 'WebP RIFF',
      })
    }
  }

  if (i !== riffEnd || !sawImageChunk) {
    return { fields, rawInspection: malformed('incomplete WebP image') }
  }

  if (riffEnd < b.byteLength) {
    recordDirty('trailing data')
    fields.push({
      id: `${prefix}webp.trailing`,
      category: 'embedded',
      label: 'Trailing Bytes After RIFF',
      value: `${b.byteLength - riffEnd} hidden byte(s) appended after WebP container`,
      source: options.sourceOverride ?? 'WebP Post-RIFF',
      sensitive: true,
    })
  }

  return { fields, rawInspection: firstDirty ?? CLEAN_RESULT }
}

// --- Public Entrypoint ------------------------------------------------------------------------------------

/**
 * Extracts human-readable metadata fields and performs a byte-level allowlist check
 * across JPEG, PNG, and WebP containers using pure Web binary APIs.
 */
export async function parseImageMetadata(
  bytes: Uint8Array,
  mime: SupportedImageMime,
  options: ParseImageMetadataOptions = {},
): Promise<ImageMetadataParseResult> {
  if (mime === 'image/jpeg') return parseJpegMetadata(bytes, options)
  if (mime === 'image/png') return parsePngMetadata(bytes, options)
  return parseWebpMetadata(bytes, options)
}
