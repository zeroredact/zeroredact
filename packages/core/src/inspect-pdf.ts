import type { InspectResult } from './types.js'
import { inspectImage } from './inspect-image.js'

// Byte-level allowlist verifier and stateful lexical splitter for PDFs.
// Accepts only a single-revision, unencrypted PDF without `/ObjStm` (object streams that hide
// dictionaries), without any forbidden metadata/action/annotation/attachment/layer/GeoPDF/OPI keys
// (decoding `#XX` hex escapes everywhere), without inline JPEG/JPX images, and whose embedded
// `/DCTDecode` / `/DCT` JPEG streams pass `inspectImage`.

const ok: InspectResult = { ok: true }
const malformed = (detail: string): InspectResult => ({ ok: false, reason: 'malformed', detail })
const metadata = (detail: string): InspectResult => ({ ok: false, reason: 'metadata', detail })

export const FORBIDDEN_NAMES = new Set([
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
  'SubmitForm',
  'GoToR',
  'GoToE',
  'EmbeddedFile',
  'EmbeddedFiles',
  'Filespec',
  'EF',
  'FFilter',
  'FDecodeParms',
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
  // Optional content layers, GeoPDF coordinates, prepress paths, alternates, and structure trees
  'OCProperties',
  'OC',
  'OCGs',
  'VP',
  'Measure',
  'GPTS',
  'LPTS',
  'PtData',
  'OPI',
  'Alternates',
  'StructTreeRoot',
  'StructParents',
  'SpiderInfo',
])

const NAME = /\/([^\s()<>[\]{}/%]*)/g
export const decodePdfName = (raw: string): string =>
  raw.replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))

const decodeAllPdfNamesInText = (s: string): string =>
  s.replace(/\/([^\s()<>[\]{}/%]*)/g, (_, body: string) => `/${decodePdfName(body)}`)

const countKeywordOutsideTokens = (sanitizedText: string, keyword: string): number => {
  const re = new RegExp(
    `(?<![A-Za-z0-9_/${escapeRe(keyword[0] ?? '')}])${escapeRe(keyword)}(?![A-Za-z0-9_])`,
    'g',
  )
  let count = 0
  while (re.exec(sanitizedText) !== null) count++
  return count
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const isPdfWhitespace = (ch: number): boolean =>
  ch === 0x00 || ch === 0x09 || ch === 0x0a || ch === 0x0c || ch === 0x0d || ch === 0x20

const isPdfDelimiter = (ch: number): boolean =>
  isPdfWhitespace(ch) ||
  ch === 0x28 || // (
  ch === 0x29 || // )
  ch === 0x3c || // <
  ch === 0x3e || // >
  ch === 0x5b || // [
  ch === 0x5d || // ]
  ch === 0x7b || // {
  ch === 0x7d || // }
  ch === 0x2f || // /
  ch === 0x25 // %

export type PdfStreamBody = {
  /** Sanitized dictionary text (literal strings & comments blanked, `#XX` still decodable). */
  dict: string
  start: number
  end: number
}

/**
 * Stateful PDF lexical splitter that tracks `%` comments, `(...)` balanced/escaped literal strings,
 * `<...>` hex strings, and `<< ... >>` dictionaries.
 *
 * Unlike substring `indexOf('stream')`, literal strings containing `>>\nstream\n` or `/Author` or
 * `startxref` are blanked out in `sanitizedSegments` and can NEVER desynchronize stream boundaries.
 */
export function splitPdfStreams(text: string): {
  /** Outside-stream PDF syntax with literal strings `(...)` and `%` comments replaced by spaces. */
  segments: string[]
  streams: PdfStreamBody[]
} | null {
  const segments: string[] = []
  const streams: PdfStreamBody[] = []
  const len = text.length

  let segParts: string[] = []
  let chunkStart = 0
  const dictStack: number[] = []
  let lastClosedDictStart = -1
  let lastClosedDictEnd = -1
  let i = 0

  const pushPendingSlice = (end: number) => {
    if (end > chunkStart) segParts.push(text.slice(chunkStart, end))
  }

  const flushSegment = () => {
    pushPendingSlice(i)
    segments.push(segParts.join(''))
    segParts = []
  }

  while (i < len) {
    const ch = text.charCodeAt(i)

    // 1. PDF comment: `% ...` until CR or LF
    if (ch === 0x25 /* % */) {
      // Preserve `%%EOF` token outside comments for structural EOF counting
      if (text.startsWith('%%EOF', i)) {
        i += 5
        continue
      }
      pushPendingSlice(i)
      segParts.push(' ')
      i++
      while (i < len) {
        const c = text.charCodeAt(i)
        if (c === 0x0a || c === 0x0d) break
        i++
      }
      chunkStart = i
      continue
    }

    // 2. PDF literal string: `(...)` with `\` escapes and nested balanced parens
    if (ch === 0x28 /* ( */) {
      pushPendingSlice(i)
      segParts.push('()')
      i++
      let depth = 1
      while (i < len && depth > 0) {
        const c = text.charCodeAt(i)
        if (c === 0x5c /* \ */) {
          i += 2
          continue
        }
        if (c === 0x28) depth++
        else if (c === 0x29) depth--
        i++
      }
      if (depth !== 0) return null
      chunkStart = i
      continue
    }

    // 3. Dictionary `<<` vs hex string `<...>`
    if (ch === 0x3c /* < */) {
      pushPendingSlice(i)
      if (i + 1 < len && text.charCodeAt(i + 1) === 0x3c) {
        dictStack.push(segParts.length)
        segParts.push('<<')
        i += 2
        chunkStart = i
        continue
      }
      // Hex string `<...>`
      segParts.push('<>')
      i++
      while (i < len && text.charCodeAt(i) !== 0x3e /* > */) {
        i++
      }
      if (i >= len) return null
      i++ // consume '>'
      chunkStart = i
      continue
    }

    // 4. Dictionary close `>>`
    if (ch === 0x3e /* > */ && i + 1 < len && text.charCodeAt(i + 1) === 0x3e) {
      pushPendingSlice(i)
      const startIdx = dictStack.pop()
      segParts.push('>>')
      if (startIdx !== undefined && dictStack.length === 0) {
        lastClosedDictStart = startIdx
        lastClosedDictEnd = segParts.length
      }
      i += 2
      chunkStart = i

      // Check whether `>>` (at top dictionary level) is followed by optional whitespace/comments + `stream`
      if (dictStack.length === 0 && lastClosedDictStart !== -1) {
        let look = i
        while (look < len) {
          const lc = text.charCodeAt(look)
          if (isPdfWhitespace(lc)) {
            look++
            continue
          }
          if (lc === 0x25 /* % */ && !text.startsWith('%%EOF', look)) {
            while (look < len && text.charCodeAt(look) !== 0x0a && text.charCodeAt(look) !== 0x0d) {
              look++
            }
            continue
          }
          break
        }

        if (
          text.startsWith('stream', look) &&
          (look === 0 || isPdfDelimiter(text.charCodeAt(look - 1)))
        ) {
          let bodyStart = -1
          if (text.startsWith('\r\n', look + 6)) bodyStart = look + 8
          else if (text.charCodeAt(look + 6) === 0x0a) bodyStart = look + 7

          if (bodyStart !== -1) {
            const rawDict = segParts.slice(lastClosedDictStart, lastClosedDictEnd).join('')
            const decodedDict = decodeAllPdfNamesInText(rawDict)
            flushSegment()
            lastClosedDictStart = -1
            lastClosedDictEnd = -1

            // Resolve stream end via direct integer `/Length` (when not an indirect `N M R` ref)
            let end = -1
            const lengthMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(decodedDict)
            if (lengthMatch?.[1]) {
              const declaredLen = Number(lengthMatch[1])
              const candidate = bodyStart + declaredLen
              if (
                Number.isSafeInteger(candidate) &&
                candidate <= len &&
                /^(\r\n|\n|\r)?endstream(?![A-Za-z0-9])/.test(text.slice(candidate, candidate + 14))
              ) {
                end = candidate
              }
            }
            if (end === -1) {
              // Fallback for indirect `/Length N 0 R`
              let searchFrom = bodyStart
              while (searchFrom < len) {
                const idx = text.indexOf('endstream', searchFrom)
                if (idx === -1) return null
                const afterIdx = idx + 9
                if (afterIdx >= len || isPdfDelimiter(text.charCodeAt(afterIdx))) {
                  end = idx
                  break
                }
                searchFrom = idx + 9
              }
            }
            if (end === -1) return null

            // Trim optional single CR/LF preceding `endstream` when fallback scan was used
            const endstreamPos = text.indexOf('endstream', end)
            if (endstreamPos === -1) return null

            streams.push({ dict: rawDict, start: bodyStart, end })
            i = endstreamPos + 9
            chunkStart = i
            continue
          }
        }
      }
      continue
    }

    i++
  }

  flushSegment()
  return { segments, streams }
}

/** Counts `startxref` revision markers outside PDF stream bodies and strings. */
export function countPdfRevisions(bytes: Uint8Array): number {
  const text = new TextDecoder('latin1').decode(bytes)
  if (!text.startsWith('%PDF-')) return 0
  const parts = splitPdfStreams(text)
  if (!parts) {
    let n = 0
    for (let at = text.indexOf('startxref'); at !== -1; at = text.indexOf('startxref', at + 9)) n++
    return n
  }
  return countKeywordOutsideTokens(parts.segments.join('\n'), 'startxref')
}

/**
 * Checks whether `/BaseFont` or `/Type /Font` appears in PDF objects/streams (accounting for
 * PDF `#XX` name hex escapes).
 */
export function hasPdfTextLayer(bytes: Uint8Array): boolean {
  const text = new TextDecoder('latin1').decode(bytes)
  const parts = splitPdfStreams(text)
  const targets = parts ? [...parts.segments, ...parts.streams.map((s) => s.dict)] : [text]

  for (const segment of targets) {
    const decoded = decodeAllPdfNamesInText(segment)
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
  if (!parts) return malformed('unterminated stream or string')

  const outside = parts.segments.join('\n')
  const revisions = countKeywordOutsideTokens(outside, 'startxref')
  if (revisions === 0) return malformed('no cross-reference')
  const eofCount = (outside.match(/%%EOF/g) ?? []).length
  if (revisions > 1 || eofCount > 1) {
    return metadata('earlier revisions')
  }

  // Scan all outside-stream dictionaries AND all stream dictionaries with `#XX` name decoding
  const allDictSegments = [...parts.segments, ...parts.streams.map((s) => s.dict)]
  for (const segment of allDictSegments) {
    for (const match of segment.matchAll(NAME)) {
      const name = decodePdfName(match[1] ?? '')
      if (FORBIDDEN_NAMES.has(name)) return metadata(`/${name}`)
    }
  }

  for (const { dict, start, end } of parts.streams) {
    const decodedDict = decodeAllPdfNamesInText(dict)

    if (/\/(?:JPXDecode|JPX)(?![A-Za-z0-9])/.test(decodedDict)) {
      return metadata('jpeg2000 image')
    }

    const hasDct = /\/(?:DCTDecode|DCT)(?![A-Za-z0-9])/.test(decodedDict)
    if (!hasDct) {
      // Block inline JPEG/JPX images smuggled inside uncompressed content streams (`BI ... /DCT ... ID`)
      const bodySlice = decodeAllPdfNamesInText(text.slice(start, Math.min(end, start + 65_536)))
      if (/\bBI\b[\s\S]{0,512}\/(?:DCTDecode|DCT|JPXDecode|JPX)(?![A-Za-z0-9])/.test(bodySlice)) {
        return metadata('inline image')
      }
      continue
    }

    if (!/\/(?:Filter|F)\s*(\[\s*)?\/(?:DCTDecode|DCT)\s*(\])?\s*(\/|>>)/.test(decodedDict)) {
      return metadata('unscannable image')
    }

    let last = end
    while (last > start && (bytes[last - 1] === 0x0a || bytes[last - 1] === 0x0d)) last--
    const result = inspectImage(bytes.subarray(start, last), 'image/jpeg')
    if (!result.ok) return { ...result, detail: `pdf image: ${result.detail}` }
  }

  return ok
}
