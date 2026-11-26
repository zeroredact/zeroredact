import type { InspectResult } from '~/types/files'
import { inspectImage } from './inspect-image'

// Byte-level allowlist verifier and structural helpers for PDFs.
// Accepts only a single-revision, unencrypted PDF without `/ObjStm` (object streams that hide
// dictionaries), without any forbidden metadata/action/annotation/attachment keys (decoding `#XX`
// hex escapes), and whose embedded `/DCTDecode` JPEG streams pass `inspectImage`.

const ok: InspectResult = { ok: true }
const malformed = (detail: string): InspectResult => ({ ok: false, reason: 'malformed', detail })
const metadata = (detail: string): InspectResult => ({ ok: false, reason: 'metadata', detail })

const FORBIDDEN_NAMES = new Set([
  'ObjStm',
  'Encrypt',
  'Info',
  'Metadata',
  'PieceInfo',
  'LastModified',
  'ID',
  'JavaScript',
  'JS',
  'OpenAction',
  'AA',
  'Launch',
  'EmbeddedFile',
  'EmbeddedFiles',
  'RichMedia',
  'XFA',
  'AcroForm',
  'Annots',
  'URI',
  'Names',
  'Outlines',
  'Author',
  'Producer',
  'Creator',
  'CreationDate',
  'ModDate',
  'Title',
  'Subject',
  'Keywords',
])

const NAME = /\/([^\s()<>[\]{}/%]*)/g
const decodeName = (raw: string) =>
  raw.replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))

const countOccurrences = (text: string, needle: string): number => {
  let n = 0
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) n++
  return n
}

const OBJ_HEADER = /\d+\s+\d+\s+obj\b/g

type StreamBody = { dict: string; start: number; end: number }

/** Splits a Latin-1 decoded PDF into outside-stream segments and raw stream ranges. */
function splitPdfStreams(text: string): { segments: string[]; streams: StreamBody[] } | null {
  const segments: string[] = []
  const streams: StreamBody[] = []
  let from = 0
  for (;;) {
    let at = text.indexOf('stream', from)
    let bodyStart = -1
    while (at !== -1) {
      const isEnd = at >= 3 && text.startsWith('endstream', at - 3)
      const afterDict = /(>>\s*)$/.test(text.slice(Math.max(0, at - 16), at))
      if (!isEnd && afterDict) {
        if (text.startsWith('\r\n', at + 6)) bodyStart = at + 8
        else if (text[at + 6] === '\n') bodyStart = at + 7
        if (bodyStart !== -1) break
      }
      at = text.indexOf('stream', at + 6)
    }
    if (at === -1) {
      segments.push(text.slice(from))
      return { segments, streams }
    }
    const before = text.slice(from, at)
    segments.push(before)
    let headerAt = 0
    for (const header of before.matchAll(OBJ_HEADER)) headerAt = header.index + header[0].length
    const dict = before.slice(headerAt)
    let end = -1
    const length = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict)
    if (length) {
      const candidate = bodyStart + Number(length[1])
      if (/^(\r\n|\n|\r)?endstream/.test(text.slice(candidate, candidate + 12))) end = candidate
    }
    if (end === -1) end = text.indexOf('endstream', bodyStart)
    if (end === -1) return null
    streams.push({ dict, start: bodyStart, end })
    from = text.indexOf('endstream', end) + 9
  }
}

/** Counts `startxref` revision markers outside PDF stream bodies (`> 1` indicates incremental saves). */
export function countPdfRevisions(bytes: Uint8Array): number {
  const text = new TextDecoder('latin1').decode(bytes)
  if (!text.startsWith('%PDF-')) return 0
  const parts = splitPdfStreams(text)
  const outside = parts ? parts.segments.join('\n') : text
  return countOccurrences(outside, 'startxref')
}

/**
 * Checks whether `/BaseFont` or `/Type /Font` appears in PDF objects/streams (accounting for
 * PDF `#XX` name hex escapes outside stream bodies as well).
 */
export function hasPdfTextLayer(bytes: Uint8Array): boolean {
  const text = new TextDecoder('latin1').decode(bytes)
  if (/\/BaseFont(?![A-Za-z0-9])/.test(text) || /\/Type\s*\/Font(?![A-Za-z0-9])/.test(text)) {
    return true
  }
  const parts = splitPdfStreams(text)
  if (!parts) return false
  for (const segment of parts.segments) {
    const decoded = segment.replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    if (
      /\/BaseFont(?![A-Za-z0-9])/.test(decoded) ||
      /\/Type\s*\/Font(?![A-Za-z0-9])/.test(decoded)
    ) {
      return true
    }
  }
  return false
}

export function inspectPdf(bytes: Uint8Array): InspectResult {
  const text = new TextDecoder('latin1').decode(bytes)
  if (!text.startsWith('%PDF-')) return malformed('not a PDF')
  if (!/%%EOF\s*$/.test(text.slice(-1024))) return malformed('no end-of-file marker')

  const parts = splitPdfStreams(text)
  if (!parts) return malformed('unterminated stream')

  const outside = parts.segments.join('\n')
  const revisions = countOccurrences(outside, 'startxref')
  if (revisions === 0) return malformed('no cross-reference')
  if (revisions > 1 || countOccurrences(outside, '%%EOF') > 1) {
    return metadata('earlier revisions')
  }

  for (const segment of parts.segments) {
    for (const match of segment.matchAll(NAME)) {
      const name = decodeName(match[1] ?? '')
      if (FORBIDDEN_NAMES.has(name)) return metadata(`/${name}`)
    }
  }

  for (const { dict, start, end } of parts.streams) {
    if (/\/JPXDecode(?![A-Za-z0-9])/.test(dict)) return metadata('jpeg2000 image')
    if (!/\/DCTDecode(?![A-Za-z0-9])/.test(dict)) continue
    if (!/\/Filter\s*(\[\s*)?\/DCTDecode\s*(\])?\s*(\/|>>)/.test(dict)) {
      return metadata('unscannable image')
    }
    let last = end
    while (last > start && (bytes[last - 1] === 0x0a || bytes[last - 1] === 0x0d)) last--
    const result = inspectImage(bytes.subarray(start, last), 'image/jpeg')
    if (!result.ok) return { ...result, detail: `pdf image: ${result.detail}` }
  }

  return ok
}
