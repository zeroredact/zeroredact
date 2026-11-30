import type { PDFDict as PdfDictType } from 'pdf-lib'
import { hasVisibleAnnotations, isEncryptedPdfBytes } from '../files/scrub-pdf'
import type { InspectResult, MetadataField, PdfContentRisk } from '~/types/files'
import {
  FORBIDDEN_NAMES,
  countPdfRevisions,
  decodePdfName,
  hasPdfTextLayer,
  inspectPdf,
  splitPdfStreams,
} from '~/lib/files/inspect-pdf'
import { inflateZlibBounded, parseImageMetadata, parseXmpPacket } from './parse-image-meta'

export interface PdfMetadataParseResult {
  pageCount: number
  fields: MetadataField[]
  rawInspection: InspectResult
  revisionCount: number
  dirtyEmbeddedJpegCount: number
  hasTextLayer: boolean
  pdfContentRisks: PdfContentRisk[]
}

const dirty = (detail: string): InspectResult => ({ ok: false, reason: 'metadata', detail })

const latin1Decoder = new TextDecoder('latin1')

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

function boxesDiffer(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    Math.abs(a.x - b.x) > 0.5 ||
    Math.abs(a.y - b.y) > 0.5 ||
    Math.abs(a.width - b.width) > 0.5 ||
    Math.abs(a.height - b.height) > 0.5
  )
}

/**
 * Inspects a PDF using `pdf-lib` + stateful lexical byte scanning to surface `/Info` metadata,
 * incremental-save revisions, XMP streams, external `/URI` links, scripts/actions, form fields,
 * embedded attachments, GeoPDF coordinates, `/OPI` paths, embedded JPEG EXIF/GPS, font/text layers,
 * AND hidden-content risks (`/OCProperties` layers, cropped pages, invisible `3 Tr` OCR text,
 * masked/alternate images).
 */
export async function parsePdfMetadata(bytes: Uint8Array): Promise<PdfMetadataParseResult> {
  const rawText = latin1Decoder.decode(bytes)
  let rawInspection = inspectPdf(bytes)
  const rawRevisions = countPdfRevisions(bytes)
  const revisionCount = rawText.startsWith('%PDF-') ? Math.max(1, rawRevisions) : 0
  let hasTextLayer = hasPdfTextLayer(bytes)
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

  const pdfContentRisks: PdfContentRisk[] = []
  const seenRiskCodes = new Set<PdfContentRisk['code']>()
  const pushRisk = (risk: PdfContentRisk) => {
    if (seenRiskCodes.has(risk.code)) return
    seenRiskCodes.add(risk.code)
    pdfContentRisks.push(risk)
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

  // Encrypted strings and object streams are unreadable without decrypting, so report that
  // honestly instead of listing garbage. Only flattening (via pdf.js) can process such a file.
  if (isEncryptedPdfBytes(bytes)) {
    pushRisk({
      code: 'encrypted',
      title: 'Encrypted PDF (permissions restrictions)',
      detail:
        'Hidden metadata cannot be listed while the file is encrypted. Flatten Pages mode rebuilds it from page images only.',
      requiresFlatten: true,
    })
    pushField({
      id: 'pdf.encrypted',
      category: 'other',
      label: 'Encryption (/Encrypt)',
      value: 'Present: other hidden metadata cannot be read, and is discarded by flattening',
      source: 'PDF Trailer',
    })
    return {
      pageCount,
      fields,
      rawInspection: rawInspection.ok ? dirty('Encryption') : rawInspection,
      revisionCount,
      dirtyEmbeddedJpegCount,
      hasTextLayer,
      pdfContentRisks,
    }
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

  let doc: Awaited<ReturnType<typeof PDFDocument.load>> | null = null
  const decodeTextObj = (obj: unknown): string | null => {
    const resolved = doc ? doc.context.lookup(obj as never) : obj
    if (resolved instanceof PDFString || resolved instanceof PDFHexString) {
      return resolved.decodeText().replace(/\0+$/g, '').trim()
    }
    return null
  }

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
    if (hasVisibleAnnotations(doc, pdfLib)) {
      pushRisk({
        code: 'visible_annotations',
        title: 'Form fields, signatures or markup on the page',
        detail:
          'Scrubbing alone would erase this visible content. Flatten Pages mode keeps it as part of the page image.',
        requiresFlatten: true,
      })
    }

    // 1. Check page crop/trim/bleed/art boxes against MediaBox for non-destructive cropping
    const pages = doc.getPages()
    const croppedPageNumbers: number[] = []
    for (let idx = 0; idx < pages.length; idx++) {
      const p = pages[idx]!
      const media = p.getMediaBox()
      const crop = p.getCropBox()
      const trim = p.getTrimBox()
      const bleed = p.getBleedBox()
      const art = p.getArtBox()
      if (
        boxesDiffer(media, crop) ||
        boxesDiffer(media, trim) ||
        boxesDiffer(media, bleed) ||
        boxesDiffer(media, art)
      ) {
        croppedPageNumbers.push(idx + 1)
      }
    }
    if (croppedPageNumbers.length > 0) {
      pushRisk({
        code: 'cropped_pages',
        title: 'Non-destructive page crop detected',
        detail: `Page ${croppedPageNumbers.join(', ')} defines a CropBox/TrimBox different from MediaBox. Content outside the visible crop stays inside the PDF unless flattened to pixels.`,
        pages: croppedPageNumbers,
      })
    }

    // 2. Extract /Info dictionary fields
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

    // 3. Walk catalog & indirect objects
    const discoveredUris = new Set<string>()
    const scriptFindings = new Set<string>()
    const attachmentNames = new Set<string>()
    let sawAnnotWithoutUri = false
    let sawAcroForm = false
    let sawXfa = false
    let sawEmbeddedFilesTree = false
    let sawOptionalContentLayers = false
    let sawGeoPdf = false
    let sawOpi = false
    let sawStructTree = false
    let sawAlternates = false
    let sawMaskedImages = false
    let sawInvisibleText = false
    let xmpIndex = 0
    let jpegStreamNumber = 0
    let lastModifiedValue: string | null = null
    let sawPieceInfo = false

    const dictHasDecodedKey = (dict: PdfDictType, target: string): boolean => {
      for (const [k] of dict.entries()) {
        if (k.decodeText() === target) return true
      }
      return false
    }

    const inspectActionDict = (dict: PdfDictType, where: string) => {
      const subtype = dict.lookupMaybe(PDFName.of('S'), PDFName)?.decodeText()
      const jsVal = decodeTextObj(dict.get(PDFName.of('JS')) ?? dict.get(PDFName.of('JavaScript')))
      if (subtype === 'JavaScript' || jsVal !== null) {
        const preview = jsVal ? `: ${jsVal.slice(0, 80)}` : ''
        scriptFindings.add(`${where} JavaScript${preview}`)
      } else if (subtype === 'Launch' || dictHasDecodedKey(dict, 'Launch')) {
        scriptFindings.add(`${where} Launch action`)
      } else if (subtype === 'URI') {
        const uri = decodeTextObj(dict.get(PDFName.of('URI')))
        if (uri) discoveredUris.add(uri)
      } else if (subtype) {
        scriptFindings.add(`${where} /${subtype} action`)
      }
    }

    if (
      dictHasDecodedKey(doc.catalog, 'OCProperties') ||
      dictHasDecodedKey(doc.catalog, 'OC') ||
      dictHasDecodedKey(doc.catalog, 'OCGs')
    ) {
      sawOptionalContentLayers = true
    }
    if (dictHasDecodedKey(doc.catalog, 'OpenAction')) {
      const openAct = doc.catalog.lookup(PDFName.of('OpenAction'))
      if (openAct instanceof PDFDict) {
        inspectActionDict(openAct, 'Catalog /OpenAction')
      } else {
        scriptFindings.add('Catalog /OpenAction')
      }
    }
    if (dictHasDecodedKey(doc.catalog, 'AA')) {
      scriptFindings.add('Catalog additional actions (/AA)')
    }
    if (dictHasDecodedKey(doc.catalog, 'AcroForm')) {
      sawAcroForm = true
      const acro = doc.catalog.lookup(PDFName.of('AcroForm'))
      if (acro instanceof PDFDict && dictHasDecodedKey(acro, 'XFA')) sawXfa = true
    }
    if (dictHasDecodedKey(doc.catalog, 'StructTreeRoot')) {
      sawStructTree = true
    }

    // Collect page content stream refs so we can scan for invisible OCR text (`3 Tr`)
    const contentStreamRefs = new Set<string>()
    for (const p of pages) {
      const contentsObj = p.node.get(PDFName.of('Contents'))
      if (contentsObj) {
        const resolved = doc.context.lookup(contentsObj)
        if (resolved instanceof PDFArray) {
          for (const item of resolved.asArray()) contentStreamRefs.add(item.toString())
        } else {
          contentStreamRefs.add(contentsObj.toString())
        }
      }
    }

    const seenDirect = new Set<unknown>()
    const walkDirectDicts = (node: unknown, visit: (d: PdfDictType) => void) => {
      if (!node || typeof node !== 'object' || seenDirect.has(node)) return
      seenDirect.add(node)
      if (node instanceof PDFDict) {
        visit(node)
        for (const [, val] of node.entries()) {
          walkDirectDicts(val, visit)
        }
      } else if (node instanceof PDFArray) {
        for (const item of node.asArray()) {
          walkDirectDicts(item, visit)
        }
      }
    }

    const inspectDict = (dict: PdfDictType) => {
      const decodedKeys = new Set<string>()
      for (const [k] of dict.entries()) decodedKeys.add(k.decodeText())

      const typeName = dict.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText()
      const subtypeName = dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText()
      const actionType = dict.lookupMaybe(PDFName.of('S'), PDFName)?.decodeText()

      if (
        decodedKeys.has('OCProperties') ||
        decodedKeys.has('OC') ||
        decodedKeys.has('OCGs') ||
        typeName === 'OCG'
      ) {
        sawOptionalContentLayers = true
      }

      if (
        decodedKeys.has('VP') ||
        decodedKeys.has('Measure') ||
        decodedKeys.has('GPTS') ||
        decodedKeys.has('LPTS') ||
        decodedKeys.has('PtData') ||
        typeName === 'Measure' ||
        typeName === 'Viewport'
      ) {
        sawGeoPdf = true
      }

      if (decodedKeys.has('OPI')) sawOpi = true
      if (decodedKeys.has('StructTreeRoot') || decodedKeys.has('StructParents'))
        sawStructTree = true
      if (decodedKeys.has('Alternates')) {
        sawAlternates = true
        sawMaskedImages = true
      }
      if (subtypeName === 'Image' && (decodedKeys.has('SMask') || decodedKeys.has('Mask'))) {
        sawMaskedImages = true
      }

      // Font / text layer detection (catches fonts stored inside compressed /ObjStm too)
      if (typeName === 'Font' || decodedKeys.has('BaseFont') || decodedKeys.has('FontDescriptor')) {
        hasTextLayer = true
      }
      const resources = dict.lookupMaybe(PDFName.of('Resources'), PDFDict)
      if (resources?.has(PDFName.of('Font'))) {
        const fontDict = resources.lookup(PDFName.of('Font'))
        if (fontDict instanceof PDFDict && fontDict.entries().length > 0) {
          hasTextLayer = true
        }
      }

      if (lastModifiedValue === null && decodedKeys.has('LastModified')) {
        const lm = decodeTextObj(dict.get(PDFName.of('LastModified')))
        if (lm) lastModifiedValue = formatPdfDate(lm)
      }
      if (decodedKeys.has('PieceInfo')) {
        sawPieceInfo = true
      }

      if (decodedKeys.has('Annots')) {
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
      if (decodedKeys.has('URI')) {
        const uri = decodeTextObj(dict.get(PDFName.of('URI')))
        if (uri) discoveredUris.add(uri)
      }

      if (decodedKeys.has('OpenAction')) {
        const oa = dict.lookup(PDFName.of('OpenAction'))
        if (oa instanceof PDFDict) inspectActionDict(oa, 'OpenAction')
        else scriptFindings.add('OpenAction')
      }
      if (decodedKeys.has('AA')) {
        scriptFindings.add('Additional actions (/AA)')
      }
      if (subtypeName === 'JavaScript' || decodedKeys.has('JS') || decodedKeys.has('JavaScript')) {
        inspectActionDict(dict, 'Document')
      }
      if (subtypeName === 'Launch' || actionType === 'Launch' || decodedKeys.has('Launch')) {
        scriptFindings.add('Launch action (/Launch)')
      }
      if (
        actionType === 'SubmitForm' ||
        actionType === 'GoToR' ||
        actionType === 'GoToE' ||
        decodedKeys.has('SubmitForm') ||
        decodedKeys.has('GoToR') ||
        decodedKeys.has('GoToE')
      ) {
        inspectActionDict(dict, 'Document')
      }

      if (decodedKeys.has('AcroForm')) sawAcroForm = true
      if (decodedKeys.has('XFA')) sawXfa = true

      if (
        decodedKeys.has('EmbeddedFiles') ||
        decodedKeys.has('FFilter') ||
        decodedKeys.has('FDecodeParms')
      ) {
        sawEmbeddedFilesTree = true
      }
      if (typeName === 'Filespec' || decodedKeys.has('EF') || decodedKeys.has('Filespec')) {
        const fileName =
          decodeTextObj(dict.get(PDFName.of('UF'))) ?? decodeTextObj(dict.get(PDFName.of('F')))
        if (fileName) attachmentNames.add(fileName)
        else sawEmbeddedFilesTree = true
      }
      if (typeName === 'EmbeddedFile' || subtypeName === 'EmbeddedFile') {
        sawEmbeddedFilesTree = true
      }
    }

    for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
      const dict =
        object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : undefined
      if (!dict) continue

      walkDirectDicts(dict, inspectDict)

      if (object instanceof PDFRawStream) {
        const typeName = dict.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText()
        const subtypeName = dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText()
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
                      : decodePdfName(entry.toString().replace(/^\//, '')),
                  )
              : []

        if (typeName === 'Metadata' || subtypeName === 'XML') {
          const rawContents = object.getContents()
          const xmlBytes =
            filterNames.length === 1 &&
            (filterNames[0] === 'FlateDecode' || filterNames[0] === 'Fl')
              ? ((await inflateZlibBounded(rawContents)) ?? rawContents)
              : rawContents
          const xmpFields = parseXmpPacket(xmlBytes, 'PDF XMP /Metadata', {
            idPrefix: xmpIndex === 0 ? 'pdf.' : `pdf.xmp${xmpIndex}.`,
          })
          xmpIndex++
          for (const xf of xmpFields) pushField(xf)
        } else if (filterNames.some((n) => n === 'DCTDecode' || n === 'DCT')) {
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
        } else if (!sawInvisibleText && contentStreamRefs.has(ref.toString())) {
          const rawContents = object.getContents()
          const streamBytes =
            filterNames.length === 1 &&
            (filterNames[0] === 'FlateDecode' || filterNames[0] === 'Fl')
              ? await inflateZlibBounded(rawContents, 512 * 1024)
              : filterNames.length === 0
                ? rawContents
                : null
          if (streamBytes) {
            const contentText = latin1Decoder.decode(streamBytes)
            if (/(?:^|[\s[\]()<>])3\s+Tr(?=[\s[\]()<>/]|$)/.test(contentText)) {
              sawInvisibleText = true
            }
          }
        }
      }
    }

    if (sawOptionalContentLayers) {
      pushRisk({
        code: 'optional_content_layers',
        title: 'Switched-off / toggleable PDF layers (/OCProperties) detected',
        detail:
          'Stripping layer metadata without flattening causes PDF viewers to display content inside switched-off layers. Flatten Pages mode is required.',
        requiresFlatten: true,
      })
      pushField({
        id: 'pdf.ocproperties',
        category: 'embedded',
        label: 'Optional Content Layers (/OCProperties)',
        value: 'Toggleable / hidden PDF layers present (flattening required)',
        source: 'PDF Catalog / Layers',
        sensitive: true,
      })
    }

    if (sawInvisibleText) {
      pushRisk({
        code: 'invisible_text_layer',
        title: 'Invisible text layer (OCR / 3 Tr) detected',
        detail:
          'Hidden searchable text exists underneath page graphics and remains copyable unless pages are flattened to pixels.',
      })
    }

    if (sawMaskedImages) {
      pushRisk({
        code: 'masked_or_alternate_images',
        title: 'Masked or alternate embedded images detected',
        detail:
          'Images using /SMask, /Mask, or /Alternates may retain cropped or unmasked source pixels unless pages are flattened.',
      })
    }

    if (sawAlternates) {
      pushField({
        id: 'pdf.alternates',
        category: 'embedded',
        label: 'Alternate Image Streams (/Alternates)',
        value: 'Secondary image representations attached to XObject',
        source: 'PDF Image XObject',
        sensitive: true,
      })
    }

    if (sawGeoPdf) {
      pushField({
        id: 'pdf.geopdf',
        category: 'location',
        label: 'Geospatial Coordinates (/VP / /Measure)',
        value: 'Embedded map viewport / GPTS coordinate metadata present',
        source: 'PDF Page /VP',
        sensitive: true,
      })
    }

    if (sawOpi) {
      pushField({
        id: 'pdf.opi',
        category: 'embedded',
        label: 'Prepress File Path (/OPI)',
        value: 'Open Prepress Interface external file dictionary present',
        source: 'PDF XObject /OPI',
        sensitive: true,
      })
    }

    if (sawStructTree) {
      pushField({
        id: 'pdf.structTree',
        category: 'document',
        label: 'Tagged Structure Tree (/StructTreeRoot)',
        value: 'Logical structure / marked-content tree present',
        source: 'PDF Catalog',
      })
    }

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
    // Fallback scan if pdf-lib could not parse a hand-crafted or damaged PDF
    const outside = splitPdfStreams(rawText)?.segments.join('\n') ?? rawText
    for (const key of INFO_ORDER) {
      const m = new RegExp(`\\/${key}\\s*\\(([^)]*)\\)`).exec(rawText)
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
    if (/\/(?:JavaScript|JS|OpenAction|AA|Launch)(?![A-Za-z0-9])/.test(outside)) {
      pushField({
        id: 'pdf.script.0',
        category: 'scripts',
        label: 'Embedded Action / Script',
        value: 'Action or script dictionary present',
        source: 'PDF Action',
        sensitive: true,
      })
    }
    if (/\/(?:OCProperties|OC|OCGs)(?![A-Za-z0-9])/.test(outside)) {
      pushRisk({
        code: 'optional_content_layers',
        title: 'Switched-off / toggleable PDF layers (/OCProperties) detected',
        detail: 'Flatten Pages mode is required to avoid exposing switched-off layers.',
        requiresFlatten: true,
      })
    }
  }

  // Ensure any remaining forbidden dictionary name found by `inspectPdf` (even if empty/unmapped
  // above, e.g. empty `/SpiderInfo <<>>`) still surfaces in `fields` so Before/After never drifts.
  if (!rawInspection.ok && rawInspection.reason === 'metadata' && fields.length === 0) {
    const rawDetail = rawInspection.detail.replace(/^\//, '')
    if (FORBIDDEN_NAMES.has(rawDetail) || rawInspection.detail.length > 0) {
      pushField({
        id: `pdf.raw.${rawDetail}`,
        category: 'other',
        label: `PDF Structure (${rawInspection.detail})`,
        value: 'Non-allowlisted PDF metadata or structure entry',
        source: 'PDF Object',
      })
    }
  }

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
    pdfContentRisks,
  }
}
