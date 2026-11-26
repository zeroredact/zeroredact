import type { PDFDict as PdfDictType } from 'pdf-lib'
import type { InspectResult, MetadataField } from '~/types/files'
import { inflateZlibBounded, parseImageMetadata, parseXmpPacket } from './parse-image-meta'

export interface PdfMetadataParseResult {
  pageCount: number
  fields: MetadataField[]
  rawInspection: InspectResult
  revisionCount: number
  dirtyEmbeddedJpegCount: number
  hasTextLayer: boolean
}

const CLEAN_RESULT: InspectResult = { ok: true }
const malformed = (detail: string): InspectResult => ({ ok: false, reason: 'malformed', detail })
const dirty = (detail: string): InspectResult => ({ ok: false, reason: 'metadata', detail })

const latin1Decoder = new TextDecoder('latin1')

const FORBIDDEN_PDF_NAMES = new Set([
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

const NAME_RE = /\/([^\s()<>[\]{}/%]*)/g
const OBJ_HEADER_RE = /\d+\s+\d+\s+obj\b/g

const decodePdfNameToken = (raw: string): string =>
  raw.replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))

const countSubstring = (haystack: string, needle: string): number => {
  let n = 0
  for (
    let at = haystack.indexOf(needle);
    at !== -1;
    at = haystack.indexOf(needle, at + needle.length)
  ) {
    n++
  }
  return n
}

/**
 * Formats PDF `D:YYYYMMDDHHmmSSOHH'mm'` strings into readable timestamps
 * (e.g. `"2026-11-14 09:42:18 UTC"` or `"2026-11-14 09:42:18 -05:00"`).
 */
export function formatPdfDate(raw: string): string {
  const trimmed = raw.trim()
  const match =
    /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([Zz]|[+-])(\d{2})?'?(\d{2})?'?)?$/.exec(
      trimmed,
    )
  if (!match) return trimmed

  const year = match[1]!
  const month = match[2] ?? '01'
  const day = match[3] ?? '01'
  const hasTime = Boolean(match[4] || match[5] || match[6])
  const hour = match[4] ?? '00'
  const minute = match[5] ?? '00'
  const second = match[6] ?? '00'
  const tzSign = match[7]
  const tzHour = match[8] ?? '00'
  const tzMin = match[9] ?? '00'

  const datePart = `${year}-${month}-${day}`
  if (!hasTime) return datePart

  let tzSuffix = ''
  if (tzSign === 'Z' || tzSign === 'z') {
    tzSuffix = ' UTC'
  } else if (tzSign === '+' || tzSign === '-') {
    tzSuffix = ` ${tzSign}${tzHour}:${tzMin}`
  }
  return `${datePart} ${hour}:${minute}:${second}${tzSuffix}`
}

interface PdfStreamSpan {
  dict: string
  start: number
  end: number
}

function splitPdfOutsideAndStreams(
  text: string,
): { segments: string[]; streams: PdfStreamSpan[] } | null {
  const segments: string[] = []
  const streams: PdfStreamSpan[] = []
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
    for (const header of before.matchAll(OBJ_HEADER_RE)) {
      headerAt = (header.index ?? 0) + header[0].length
    }
    const dict = before.slice(headerAt)

    let end = -1
    const lengthMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict)
    if (lengthMatch?.[1]) {
      const candidate = bodyStart + Number(lengthMatch[1])
      if (/^(\r\n|\n|\r)?endstream/.test(text.slice(candidate, candidate + 12))) {
        end = candidate
      }
    }
    if (end === -1) end = text.indexOf('endstream', bodyStart)
    if (end === -1) return null

    streams.push({ dict, start: bodyStart, end })
    from = text.indexOf('endstream', end) + 9
  }
}

interface RawPdfScan {
  rawInspection: InspectResult
  revisionCount: number
  rawHasTextLayer: boolean
}

function scanRawPdfStructure(bytes: Uint8Array, text: string): RawPdfScan {
  if (!text.startsWith('%PDF-')) {
    return { rawInspection: malformed('not a PDF'), revisionCount: 0, rawHasTextLayer: false }
  }

  const rawHasTextLayer = /\/BaseFont\b/.test(text) || /\/Type\s*\/Font\b/.test(text)
  const hasValidEof = /%%EOF\s*$/.test(text.slice(-1024))
  const parts = splitPdfOutsideAndStreams(text)

  if (!parts) {
    return {
      rawInspection: malformed('unterminated stream'),
      revisionCount: Math.max(1, countSubstring(text, 'startxref')),
      rawHasTextLayer,
    }
  }

  const outside = parts.segments.join('\n')
  const startxrefCount = countSubstring(outside, 'startxref')
  const revisionCount = Math.max(1, startxrefCount)

  if (!hasValidEof) {
    return { rawInspection: malformed('no end-of-file marker'), revisionCount, rawHasTextLayer }
  }
  if (startxrefCount === 0) {
    return { rawInspection: malformed('no cross-reference'), revisionCount: 0, rawHasTextLayer }
  }
  if (startxrefCount > 1) {
    return {
      rawInspection: dirty(`${startxrefCount} revisions`),
      revisionCount: startxrefCount,
      rawHasTextLayer,
    }
  }

  const outsideTextLayer = /\/BaseFont\b/.test(outside) || /\/Type\s*\/Font\b/.test(outside)

  for (const match of outside.matchAll(NAME_RE)) {
    const name = decodePdfNameToken(match[1] ?? '')
    if (FORBIDDEN_PDF_NAMES.has(name)) {
      return {
        rawInspection: dirty(name),
        revisionCount: 1,
        rawHasTextLayer: rawHasTextLayer || outsideTextLayer,
      }
    }
  }

  for (const stream of parts.streams) {
    const names: string[] = []
    for (const match of stream.dict.matchAll(NAME_RE)) {
      const name = decodePdfNameToken(match[1] ?? '')
      if (FORBIDDEN_PDF_NAMES.has(name)) {
        return {
          rawInspection: dirty(name),
          revisionCount: 1,
          rawHasTextLayer: rawHasTextLayer || outsideTextLayer,
        }
      }
      names.push(name)
    }
    if (names.includes('JPXDecode')) {
      return {
        rawInspection: dirty('JPXDecode'),
        revisionCount: 1,
        rawHasTextLayer: rawHasTextLayer || outsideTextLayer,
      }
    }
    if (names.includes('DCTDecode')) {
      const filterMatch = /\/Filter\s*(\[[^\]]*\]|\/[^\s()<>[\]{}/%]+)/.exec(stream.dict)
      const filters = filterMatch?.[1]
        ? [...filterMatch[1].matchAll(NAME_RE)].map((m) => decodePdfNameToken(m[1] ?? ''))
        : ['DCTDecode']
      if (filters.length !== 1) {
        return {
          rawInspection: dirty('multi-filter DCTDecode'),
          revisionCount: 1,
          rawHasTextLayer: rawHasTextLayer || outsideTextLayer,
        }
      }
    }
  }

  void bytes
  return {
    rawInspection: CLEAN_RESULT,
    revisionCount: 1,
    rawHasTextLayer: rawHasTextLayer || outsideTextLayer,
  }
}

const INFO_FIELD_CONFIG: Record<
  string,
  { label: string; category: MetadataField['category']; sensitive?: boolean; isDate?: boolean }
> = {
  Author: { label: 'Author', category: 'author', sensitive: true },
  Title: { label: 'Title', category: 'document' },
  Subject: { label: 'Subject', category: 'document' },
  Keywords: { label: 'Keywords', category: 'document' },
  Creator: { label: 'Creator Application', category: 'document' },
  Producer: { label: 'PDF Producer', category: 'document' },
  CreationDate: { label: 'Creation Date', category: 'timestamps', isDate: true },
  ModDate: { label: 'Modification Date', category: 'timestamps', isDate: true },
}

const INFO_ORDER = [
  'Author',
  'Title',
  'Subject',
  'Keywords',
  'Creator',
  'Producer',
  'CreationDate',
  'ModDate',
]

/**
 * Inspects a PDF using `pdf-lib` + structural byte scanning to surface `/Info` metadata,
 * incremental-save revisions, XMP streams, external `/URI` links, scripts/actions,
 * form fields, embedded attachments, embedded JPEG EXIF/GPS, and font/text layers.
 */
export async function parsePdfMetadata(bytes: Uint8Array): Promise<PdfMetadataParseResult> {
  const rawText = latin1Decoder.decode(bytes)
  const rawScan = scanRawPdfStructure(bytes, rawText)
  let rawInspection = rawScan.rawInspection
  const revisionCount = rawScan.revisionCount
  let hasTextLayer = rawScan.rawHasTextLayer
  let dirtyEmbeddedJpegCount = 0
  let pageCount = 1

  const fields: MetadataField[] = []
  const seenIds = new Set<string>()
  const pushField = (field: MetadataField) => {
    const trimmed = field.value.trim()
    if (!trimmed || seenIds.has(field.id)) return
    seenIds.add(field.id)
    fields.push({ ...field, value: trimmed })
  }

  if (revisionCount > 1) {
    pushField({
      id: 'pdf.revisions',
      category: 'revisions',
      label: 'Incremental Revisions',
      value: `${revisionCount} incremental-save revisions (may retain deleted objects)`,
      source: 'PDF Cross-Reference',
      sensitive: true,
    })
  }

  const pdfLib = await import('pdf-lib')
  const {
    PDFDocument,
    PDFName,
    PDFDict,
    PDFArray,
    PDFStream,
    PDFRawStream,
    PDFString,
    PDFHexString,
  } = pdfLib

  const decodeTextObj = (obj: unknown): string | null => {
    const resolved = doc ? doc.context.lookup(obj as never) : obj
    if (resolved instanceof PDFString || resolved instanceof PDFHexString) {
      return resolved.decodeText().replace(/\0+$/g, '').trim()
    }
    return null
  }

  let doc: Awaited<ReturnType<typeof PDFDocument.load>> | null = null
  try {
    doc = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
    })
    pageCount = Math.max(1, doc.getPageCount())
  } catch {
    doc = null
  }

  if (doc) {
    // 1. Extract /Info dictionary fields (preserving exact strings and custom keys)
    const infoRef = doc.context.trailerInfo.Info
    const infoDict = infoRef ? doc.context.lookupMaybe(infoRef, PDFDict) : undefined
    if (infoDict) {
      const entriesMap = new Map<string, string>()
      for (const [keyName, valObj] of infoDict.entries()) {
        const key = keyName.decodeText()
        const textVal = decodeTextObj(valObj)
        if (textVal) entriesMap.set(key, textVal)
      }

      for (const key of INFO_ORDER) {
        const val = entriesMap.get(key)
        if (!val) continue
        const cfg = INFO_FIELD_CONFIG[key]!
        pushField({
          id: `pdf.info.${key}`,
          category: cfg.category,
          label: cfg.label,
          value: cfg.isDate ? formatPdfDate(val) : val,
          source: 'PDF /Info',
          ...(cfg.sensitive ? { sensitive: true } : {}),
        })
        entriesMap.delete(key)
      }

      for (const [customKey, val] of entriesMap.entries()) {
        if (customKey === 'Trapped') continue
        pushField({
          id: `pdf.info.${customKey}`,
          category: 'document',
          label: `Document /${customKey}`,
          value: val,
          source: 'PDF /Info',
        })
      }
    }

    // 2. Walk indirect objects to inspect XMP, URIs/Annots, Actions/JS, Forms, EmbeddedFiles, Fonts, and JPEGs
    const discoveredUris = new Set<string>()
    const scriptFindings = new Set<string>()
    const attachmentNames = new Set<string>()
    let sawAnnotWithoutUri = false
    let sawAcroForm = false
    let sawXfa = false
    let sawEmbeddedFilesTree = false
    let xmpIndex = 0
    let jpegStreamNumber = 0
    let lastModifiedValue: string | null = null
    let sawPieceInfo = false

    const inspectActionDict = (dict: PdfDictType, where: string) => {
      const subtype = dict.lookupMaybe(PDFName.of('S'), PDFName)?.decodeText()
      const jsVal = decodeTextObj(dict.get(PDFName.of('JS')) ?? dict.get(PDFName.of('JavaScript')))
      if (subtype === 'JavaScript' || jsVal !== null) {
        const preview = jsVal ? `: ${jsVal.slice(0, 80)}` : ''
        scriptFindings.add(`${where} JavaScript${preview}`)
      } else if (subtype === 'Launch' || dict.has(PDFName.of('Launch'))) {
        scriptFindings.add(`${where} Launch action`)
      } else if (subtype === 'URI') {
        const uri = decodeTextObj(dict.get(PDFName.of('URI')))
        if (uri) discoveredUris.add(uri)
      } else if (subtype) {
        scriptFindings.add(`${where} /${subtype} action`)
      }
    }

    if (doc.catalog.has(PDFName.of('OpenAction'))) {
      const openAct = doc.catalog.lookup(PDFName.of('OpenAction'))
      if (openAct instanceof PDFDict) {
        inspectActionDict(openAct, 'Catalog /OpenAction')
      } else {
        scriptFindings.add('Catalog /OpenAction')
      }
    }
    if (doc.catalog.has(PDFName.of('AA'))) {
      scriptFindings.add('Catalog additional actions (/AA)')
    }
    if (doc.catalog.has(PDFName.of('AcroForm'))) {
      sawAcroForm = true
      const acro = doc.catalog.lookup(PDFName.of('AcroForm'))
      if (acro instanceof PDFDict && acro.has(PDFName.of('XFA'))) sawXfa = true
    }

    for (const [, object] of doc.context.enumerateIndirectObjects()) {
      const dict =
        object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : undefined
      if (!dict) continue

      const typeName = dict.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText()
      const subtypeName = dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText()

      // Font / text layer detection (catches fonts stored inside compressed /ObjStm too!)
      if (
        typeName === 'Font' ||
        dict.has(PDFName.of('BaseFont')) ||
        dict.has(PDFName.of('FontDescriptor'))
      ) {
        hasTextLayer = true
      }
      const resources = dict.lookupMaybe(PDFName.of('Resources'), PDFDict)
      if (resources?.has(PDFName.of('Font'))) {
        const fontDict = resources.lookup(PDFName.of('Font'))
        if (fontDict instanceof PDFDict && fontDict.entries().length > 0) {
          hasTextLayer = true
        }
      }

      // Page / object /LastModified & /PieceInfo
      if (lastModifiedValue === null && dict.has(PDFName.of('LastModified'))) {
        const lm = decodeTextObj(dict.get(PDFName.of('LastModified')))
        if (lm) lastModifiedValue = formatPdfDate(lm)
      }
      if (dict.has(PDFName.of('PieceInfo'))) {
        sawPieceInfo = true
      }

      // Annotations & external /URI targets
      if (dict.has(PDFName.of('Annots'))) {
        const annots = dict.lookup(PDFName.of('Annots'))
        if (annots instanceof PDFArray && annots.size() > 0) {
          sawAnnotWithoutUri = true
        }
      }
      if (typeName === 'Annot' || subtypeName === 'Link') {
        sawAnnotWithoutUri = true
        const action = dict.lookup(PDFName.of('A'))
        if (action instanceof PDFDict) {
          inspectActionDict(action, 'Annotation')
        }
      }
      if (dict.has(PDFName.of('URI'))) {
        const uri = decodeTextObj(dict.get(PDFName.of('URI')))
        if (uri) discoveredUris.add(uri)
      }

      // Scripts & actions anywhere in indirect dicts
      if (dict.has(PDFName.of('OpenAction'))) {
        const oa = dict.lookup(PDFName.of('OpenAction'))
        if (oa instanceof PDFDict) inspectActionDict(oa, 'OpenAction')
        else scriptFindings.add('OpenAction')
      }
      if (dict.has(PDFName.of('AA'))) {
        scriptFindings.add('Additional actions (/AA)')
      }
      if (
        subtypeName === 'JavaScript' ||
        dict.has(PDFName.of('JS')) ||
        dict.has(PDFName.of('JavaScript'))
      ) {
        inspectActionDict(dict, 'Document')
      }
      if (subtypeName === 'Launch' || dict.has(PDFName.of('Launch'))) {
        scriptFindings.add('Launch action (/Launch)')
      }

      // AcroForm / XFA
      if (dict.has(PDFName.of('AcroForm'))) sawAcroForm = true
      if (dict.has(PDFName.of('XFA'))) sawXfa = true

      // Embedded file attachments (/Filespec, /EmbeddedFiles, /EmbeddedFile)
      if (dict.has(PDFName.of('EmbeddedFiles'))) sawEmbeddedFilesTree = true
      if (typeName === 'Filespec' || dict.has(PDFName.of('EF'))) {
        const fileName =
          decodeTextObj(dict.get(PDFName.of('UF'))) ?? decodeTextObj(dict.get(PDFName.of('F')))
        if (fileName) attachmentNames.add(fileName)
        else sawEmbeddedFilesTree = true
      }
      if (typeName === 'EmbeddedFile' || subtypeName === 'EmbeddedFile') {
        sawEmbeddedFilesTree = true
      }

      // Stream inspection: XMP /Metadata & Embedded /DCTDecode JPEGs
      if (object instanceof PDFRawStream) {
        const filterObj = dict.lookup(PDFName.of('Filter'))
        const filterNames =
          filterObj instanceof PDFName
            ? [filterObj.decodeText()]
            : filterObj instanceof PDFArray
              ? filterObj
                  .asArray()
                  .map((entry) =>
                    entry instanceof PDFName
                      ? entry.decodeText()
                      : entry.toString().replace(/^\//, ''),
                  )
              : []

        if (typeName === 'Metadata' || subtypeName === 'XML') {
          const rawContents = object.getContents()
          const xmlBytes =
            filterNames.length === 1 && filterNames[0] === 'FlateDecode'
              ? ((await inflateZlibBounded(rawContents)) ?? rawContents)
              : rawContents
          const xmpFields = parseXmpPacket(xmlBytes, 'PDF XMP /Metadata', {
            idPrefix: xmpIndex === 0 ? 'pdf.' : `pdf.xmp${xmpIndex}.`,
          })
          xmpIndex++
          for (const xf of xmpFields) pushField(xf)
        } else if (filterNames.some((n) => n === 'DCTDecode')) {
          jpegStreamNumber++
          const sourceLabel = `Embedded JPEG #${jpegStreamNumber}`
          if (filterNames.length === 1) {
            const jpegBytes = object.getContents()
            const jpegMeta = await parseImageMetadata(jpegBytes, 'image/jpeg', {
              sourceOverride: sourceLabel,
              idPrefix: `pdf.jpeg.${jpegStreamNumber}.`,
            })
            if (!jpegMeta.rawInspection.ok) {
              dirtyEmbeddedJpegCount++
              if (rawInspection.ok) {
                rawInspection = dirty(`embedded JPEG: ${jpegMeta.rawInspection.detail}`)
              }
            }
            for (const jf of jpegMeta.fields) {
              pushField(jf)
            }
          } else {
            dirtyEmbeddedJpegCount++
            if (rawInspection.ok) rawInspection = dirty('multi-filter DCTDecode')
            pushField({
              id: `pdf.jpeg.${jpegStreamNumber}.wrapped`,
              category: 'embedded',
              label: 'Wrapped Embedded JPEG Stream',
              value: `Filters: ${filterNames.join(' -> ')}`,
              source: sourceLabel,
              sensitive: true,
            })
          }
        }
      }
    }

    // Emit collected structural findings
    let uriIdx = 0
    for (const uri of discoveredUris) {
      pushField({
        id: `pdf.uri.${uriIdx++}`,
        category: 'annotations',
        label: 'External Link (/URI)',
        value: uri,
        source: 'PDF Annotation',
        sensitive: true,
      })
    }
    if (sawAnnotWithoutUri && discoveredUris.size === 0) {
      pushField({
        id: 'pdf.annots',
        category: 'annotations',
        label: 'Page Annotations (/Annots)',
        value: 'Interactive or markup annotations present',
        source: 'PDF Page',
        sensitive: true,
      })
    }

    let scriptIdx = 0
    for (const scriptDesc of scriptFindings) {
      pushField({
        id: `pdf.script.${scriptIdx++}`,
        category: 'scripts',
        label: 'Embedded Action / Script',
        value: scriptDesc,
        source: 'PDF Action',
        sensitive: true,
      })
    }

    if (sawAcroForm || sawXfa) {
      pushField({
        id: 'pdf.acroform',
        category: 'document',
        label: sawXfa ? 'Interactive XFA Form (/XFA)' : 'Interactive Form (/AcroForm)',
        value: 'Form fields and widget dictionary present',
        source: 'PDF Catalog',
      })
    }

    let attachIdx = 0
    for (const fileName of attachmentNames) {
      pushField({
        id: `pdf.attachment.${attachIdx++}`,
        category: 'embedded',
        label: 'Embedded File Attachment',
        value: fileName,
        source: 'PDF /EmbeddedFiles',
        sensitive: true,
      })
    }
    if (sawEmbeddedFilesTree && attachmentNames.size === 0) {
      pushField({
        id: 'pdf.embeddedFiles',
        category: 'embedded',
        label: 'Embedded Files (/EmbeddedFiles)',
        value: 'Attached file stream(s) present',
        source: 'PDF Catalog',
        sensitive: true,
      })
    }

    if (lastModifiedValue) {
      pushField({
        id: 'pdf.lastModified',
        category: 'timestamps',
        label: 'Page Last Modified',
        value: lastModifiedValue,
        source: 'PDF Page /LastModified',
      })
    }

    if (sawPieceInfo) {
      pushField({
        id: 'pdf.pieceInfo',
        category: 'document',
        label: 'Application Private Data (/PieceInfo)',
        value: 'Editor-specific private dictionary present',
        source: 'PDF Object',
      })
    }
  } else {
    // Fallback raw scan if pdf-lib could not parse a hand-crafted or damaged PDF
    const outside = splitPdfOutsideAndStreams(rawText)?.segments.join('\n') ?? rawText
    for (const key of INFO_ORDER) {
      const m = new RegExp(`\\/${key}\\s*\\(([^)]*)\\)`).exec(outside)
      if (m?.[1]) {
        const cfg = INFO_FIELD_CONFIG[key]!
        pushField({
          id: `pdf.info.${key}`,
          category: cfg.category,
          label: cfg.label,
          value: cfg.isDate ? formatPdfDate(m[1]) : m[1],
          source: 'PDF /Info',
          ...(cfg.sensitive ? { sensitive: true } : {}),
        })
      }
    }
    if (/\/URI\s*\(([^)]+)\)/.test(outside)) {
      const m = /\/URI\s*\(([^)]+)\)/.exec(outside)
      if (m?.[1]) {
        pushField({
          id: 'pdf.uri.0',
          category: 'annotations',
          label: 'External Link (/URI)',
          value: m[1],
          source: 'PDF Annotation',
          sensitive: true,
        })
      }
    }
    if (/\/(JavaScript|JS|OpenAction|AA|Launch)\b/.test(outside)) {
      pushField({
        id: 'pdf.script.0',
        category: 'scripts',
        label: 'Embedded Action / Script',
        value: 'Action or script dictionary present',
        source: 'PDF Action',
        sensitive: true,
      })
    }
  }

  // Ensure rawInspection reflects any metadata discovered inside compressed object streams
  if (rawInspection.ok && fields.length > 0) {
    rawInspection = dirty(fields[0]!.label)
  }

  return {
    pageCount,
    fields,
    rawInspection,
    revisionCount,
    dirtyEmbeddedJpegCount,
    hasTextLayer,
  }
}
