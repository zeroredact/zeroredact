import type { PDFDict as PdfDictType, PDFDocument as PdfDocument, PDFRef } from 'pdf-lib'
import { DEFAULT_MAX_PDF_PAGES } from './types.js'
import { inflateZlibBounded } from './metadata/parse-image-meta.js'
import { loadPdfLib } from './pdf-lib-loader.js'
import { decodePdfName, hasPdfTextLayer, inspectPdf, splitPdfStreams } from './inspect-pdf.js'
import { stripJpegMetadata } from './strip-jpeg.js'

// Metadata-only PDF scrubber (used when 0 redaction boxes are drawn and `flattenPdf` is false).
// Rebuilds a fresh single-revision PDFDocument via `copyPages`, eliminating catalog metadata,
// incremental revisions, page annotations/URIs, GeoPDF coordinates, prepress paths, orphaned
// objects, and EXIF/GPS/XMP/IPTC inside embedded `/DCTDecode` / `/DCT` JPEG streams.
//
// SECURITY INVARIANT: Fails closed (`pdf_hidden_layers`) if Optional Content Groups (`/OCProperties`,
// `/OC`, `/OCGs`) are present, because removing `/OCProperties` without rasterizing causes PDF
// viewers to render switched-off layers as visible!

const STRIP_KEYS = new Set([
  'Annots',
  'AA',
  'Metadata',
  'PieceInfo',
  'Thumb',
  'LastModified',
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
  'Filespec',
  'EF',
  'FFilter',
  'FDecodeParms',
])

const LAYER_KEYS = new Set(['OCProperties', 'OC', 'OCGs'])

export type PdfErrorReason =
  | 'pdf_encrypted'
  | 'pdf_too_many_pages'
  | 'pdf_hidden_layers'
  | 'pdf_visible_annotations'
  | 'pdf_unreadable'
  | 'verification_failed'

export class PdfProcessError extends Error {
  readonly reason: PdfErrorReason
  readonly pageCount?: number

  constructor(reason: PdfErrorReason, message: string, pageCount?: number) {
    super(message)
    this.name = 'PdfProcessError'
    this.reason = reason
    this.pageCount = pageCount
  }
}

export const isEncryptedPdfError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === 'PasswordException' ||
    error.name === 'EncryptedPDFError' ||
    /encrypt|password/i.test(error.message))

export type ScrubPdfOutput = {
  bytes: Uint8Array<ArrayBuffer>
  pageCount: number
  hadTextLayer: boolean
}

const latin1 = new TextDecoder('latin1')

/**
 * Whether the file declares encryption. Many fillable bank and government forms are encrypted with
 * only a permissions password: viewers open them freely, but `pdf-lib` cannot decrypt them.
 */
export function isEncryptedPdfBytes(bytes: Uint8Array): boolean {
  const text = latin1.decode(bytes)
  if (!text.includes('/Encrypt')) return false
  const outside = splitPdfStreams(text)?.segments.join('\n') ?? text
  const decoded = outside.includes('#')
    ? outside.replace(/\/([^\s()<>[\]{}/%]*)/g, (_, b: string) => `/${decodePdfName(b)}`)
    : outside
  return /\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(decoded)
}

// Annotations whose removal does not change what the page says: links, comment pop-ups and
// sticky-note icons (their contents are exactly what scrubbing should remove).
const REMOVABLE_ANNOTS = new Set(['Link', 'Popup', 'Text'])
const ANNOT_HIDDEN_FLAG = 2

/**
 * Whether any page shows form fields, signatures, stamps or markup drawn as annotations. Scrubbing
 * drops annotations, so such a document must be flattened or that content silently disappears.
 */
export function hasVisibleAnnotations(
  doc: PdfDocument,
  { PDFName, PDFDict, PDFArray, PDFNumber }: typeof import('pdf-lib'),
): boolean {
  return doc.getPages().some((page) => {
    const annots = page.node.lookup(PDFName.of('Annots'))
    if (!(annots instanceof PDFArray)) return false
    return annots.asArray().some((entry) => {
      const annot = doc.context.lookup(entry)
      if (!(annot instanceof PDFDict)) return false
      const subtype = annot.lookup(PDFName.of('Subtype'))
      if (subtype instanceof PDFName && REMOVABLE_ANNOTS.has(subtype.decodeText())) return false
      const flags = annot.lookup(PDFName.of('F'))
      return !(flags instanceof PDFNumber && flags.asNumber() & ANNOT_HIDDEN_FLAG)
    })
  })
}

function walkDicts(
  root: unknown,
  visit: (dict: PdfDictType) => void,
  seen: Set<unknown>,
  pdfLib: Pick<typeof import('pdf-lib'), 'PDFDict' | 'PDFArray'>,
): void {
  if (!root || typeof root !== 'object' || seen.has(root)) return
  seen.add(root)
  if (root instanceof pdfLib.PDFDict) {
    visit(root)
    for (const [, val] of root.entries()) {
      walkDicts(val, visit, seen, pdfLib)
    }
  } else if (root instanceof pdfLib.PDFArray) {
    for (const item of root.asArray()) {
      walkDicts(item, visit, seen, pdfLib)
    }
  }
}

function dictHasLayerKeys(
  dict: PdfDictType,
  pdfLib: Pick<typeof import('pdf-lib'), 'PDFDict' | 'PDFArray'>,
): boolean {
  let found = false
  walkDicts(
    dict,
    (d) => {
      if (found) return
      for (const [key] of d.entries()) {
        if (LAYER_KEYS.has(key.decodeText())) {
          found = true
          return
        }
      }
    },
    new Set(),
    pdfLib,
  )
  return found
}

export interface ScrubPdfOptions {
  maxPdfPages?: number
}

export async function scrubPdf(
  bytes: Uint8Array,
  options: ScrubPdfOptions = {},
): Promise<ScrubPdfOutput> {
  const maxPages = options.maxPdfPages ?? DEFAULT_MAX_PDF_PAGES
  const pdfLib = await loadPdfLib()
  const { PDFDocument, PDFName, PDFDict, PDFStream, PDFRawStream, PDFArray, PDFRef } = pdfLib

  let source: PdfDocument
  let pageCount: number
  try {
    source = await PDFDocument.load(bytes, { updateMetadata: false })
    if (source.isEncrypted) {
      throw new PdfProcessError(
        'pdf_encrypted',
        'This PDF is password-protected or encrypted. Remove the password first and try again.',
      )
    }
    pageCount = source.getPageCount()
  } catch (error) {
    if (error instanceof PdfProcessError) throw error
    if (isEncryptedPdfError(error)) {
      throw new PdfProcessError(
        'pdf_encrypted',
        'This PDF is password-protected or encrypted. Remove the password first and try again.',
      )
    }
    throw new PdfProcessError(
      'pdf_unreadable',
      'Could not read this PDF. The file may be corrupted or use an unsupported structure.',
    )
  }

  if (pageCount === 0) {
    throw new PdfProcessError('pdf_unreadable', 'This PDF contains no pages.')
  }
  if (pageCount > maxPages) {
    throw new PdfProcessError(
      'pdf_too_many_pages',
      `Supports PDFs up to ${maxPages} pages (this PDF has ${pageCount} pages).`,
      pageCount,
    )
  }

  if (hasVisibleAnnotations(source, pdfLib)) {
    throw new PdfProcessError(
      'pdf_visible_annotations',
      'This PDF has form fields, signatures or markup that scrubbing would erase. Use Flatten Pages mode instead.',
    )
  }

  // Fail closed if optional content layers exist: stripping `/OCProperties` while keeping page
  // content streams causes PDF viewers to show layers that were switched off!
  if (dictHasLayerKeys(source.catalog, pdfLib)) {
    throw new PdfProcessError(
      'pdf_hidden_layers',
      'This PDF contains optional content layers (/OCProperties). Stripping metadata alone would make switched-off layers visible — use Flatten Pages mode instead.',
    )
  }
  for (const [, obj] of source.context.enumerateIndirectObjects()) {
    const dict = obj instanceof PDFStream ? obj.dict : obj instanceof PDFDict ? obj : undefined
    if (dict && dictHasLayerKeys(dict, pdfLib)) {
      throw new PdfProcessError(
        'pdf_hidden_layers',
        'This PDF contains optional content layers (/OC). Stripping metadata alone would make switched-off layers visible — use Flatten Pages mode instead.',
      )
    }
  }

  try {
    const out = await PDFDocument.create({ updateMetadata: false })
    const copied = await out.copyPages(source, source.getPageIndices())
    for (const page of copied) out.addPage(page)

    const contentStreamRefs = new Set<string>()
    for (const page of out.getPages()) {
      const contents = page.node.get(PDFName.of('Contents'))
      if (contents instanceof PDFRef) {
        const resolved = out.context.lookup(contents)
        if (resolved instanceof PDFArray) {
          for (const item of resolved.asArray()) {
            if (item instanceof PDFRef) contentStreamRefs.add(item.tag)
          }
        } else {
          contentStreamRefs.add(contents.tag)
        }
      } else if (contents instanceof PDFArray) {
        for (const item of contents.asArray()) {
          if (item instanceof PDFRef) contentStreamRefs.add(item.tag)
        }
      }
    }

    const replacements: Array<[PDFRef, Uint8Array<ArrayBuffer>]> = []
    const visitedOut = new Set<unknown>()
    for (const [ref, object] of out.context.enumerateIndirectObjects()) {
      const dict =
        object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : undefined
      if (!dict) continue

      walkDicts(
        dict,
        (d) => {
          for (const [keyName] of d.entries()) {
            if (LAYER_KEYS.has(keyName.decodeText())) {
              throw new PdfProcessError(
                'pdf_hidden_layers',
                'This PDF contains optional content layers (/OC). Use Flatten Pages mode instead.',
              )
            }
          }

          // Delete forbidden keys matching decoded PDF names (catches `#XX` hex-escaped dictionary keys)
          const keysToDelete: ReturnType<typeof PDFName.of>[] = []
          for (const [keyName] of d.entries()) {
            if (STRIP_KEYS.has(keyName.decodeText())) {
              keysToDelete.push(keyName)
            }
          }
          for (const keyName of keysToDelete) d.delete(keyName)
        },
        visitedOut,
        pdfLib,
      )

      if (object instanceof PDFRawStream) {
        const filter = dict.lookup(PDFName.of('Filter'))
        const names =
          filter instanceof PDFName
            ? [filter.decodeText()]
            : filter instanceof PDFArray
              ? filter
                  .asArray()
                  .map((entry) =>
                    entry instanceof PDFName
                      ? entry.decodeText()
                      : decodePdfName(entry.toString().replace(/^\//, '')),
                  )
              : []

        if (names.some((n) => n === 'JPXDecode' || n === 'JPX')) {
          throw new PdfProcessError(
            'pdf_unreadable',
            'This PDF embeds JPEG 2000 (/JPXDecode) streams whose metadata cannot be safely verified. Use Flatten Pages mode instead.',
          )
        }
        if (names.some((n) => n === 'DCTDecode' || n === 'DCT')) {
          if (names.length !== 1) {
            throw new PdfProcessError(
              'pdf_unreadable',
              'This PDF wraps embedded JPEG streams in stacked filters that cannot be safely inspected. Use Flatten Pages mode instead.',
            )
          }
          // Normalize abbreviated `/DCT` or hex-escaped filter name to canonical `/DCTDecode`
          dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'))
          const original = object.getContents()
          const cleaned = stripJpegMetadata(original)
          if (!cleaned) {
            throw new PdfProcessError(
              'pdf_unreadable',
              'An embedded JPEG stream inside this PDF is malformed.',
            )
          }
          if (cleaned.length !== original.length) replacements.push([ref, cleaned])
        } else {
          const subtype = dict.lookup(PDFName.of('Subtype'))
          const isFormStream = subtype instanceof PDFName && subtype.decodeText() === 'Form'
          const isContentOrForm = contentStreamRefs.has(ref.tag) || isFormStream
          if (isContentOrForm) {
            // Inspect uncompressed or Flate-compressed page content streams and Form XObjects
            // for inline JPEG/JPX images (`BI ... /DCT ... ID`); skip non-content streams such as
            // raster `/Subtype /Image` streams or large embedded font programs (`/FontFile2`).
            const isSingleFlate =
              names.length === 1 && (names[0] === 'FlateDecode' || names[0] === 'Fl')
            if (names.length > 0 && !isSingleFlate) {
              throw new PdfProcessError(
                'pdf_unreadable',
                'This PDF contains compressed content streams that cannot be safely inspected in scrub-only mode. Use Flatten Pages mode instead.',
              )
            }
            const raw = object.getContents()
            const decodedStreamBytes = isSingleFlate
              ? await inflateZlibBounded(raw, 512 * 1024)
              : raw
            if (!decodedStreamBytes) {
              throw new PdfProcessError(
                'pdf_unreadable',
                'This PDF contains compressed content streams that cannot be safely inspected in scrub-only mode. Use Flatten Pages mode instead.',
              )
            }
            const streamText = latin1
              .decode(decodedStreamBytes)
              .replace(/\/([^\s()<>[\]{}/%]*)/g, (_, b: string) => `/${decodePdfName(b)}`)
            if (
              /\bBI\b[\s\S]{0,512}\/(?:DCTDecode|DCT|JPXDecode|JPX)(?![A-Za-z0-9])/.test(streamText)
            ) {
              throw new PdfProcessError(
                'pdf_unreadable',
                'This PDF embeds inline compressed images inside page content streams. Use Flatten Pages mode to sanitize them safely.',
              )
            }
          }
        }
      }
    }

    for (const [ref, cleaned] of replacements) {
      const object = out.context.lookup(ref)
      if (object instanceof PDFRawStream) {
        object.dict.set(PDFName.of('Length'), out.context.obj(cleaned.length))
        out.context.assign(ref, PDFRawStream.of(object.dict, cleaned))
      }
    }

    // Garbage-collect unreachable indirect objects (orphaned annotations, XMP streams, actions).
    const reachable = new Set<string>()
    const pending: unknown[] = [out.context.trailerInfo.Root]
    while (pending.length > 0) {
      const object = pending.pop()
      if (object instanceof PDFRef) {
        if (reachable.has(object.tag)) continue
        reachable.add(object.tag)
        pending.push(out.context.lookup(object))
      } else if (object instanceof PDFDict) {
        pending.push(...object.values())
      } else if (object instanceof PDFStream) {
        pending.push(...object.dict.values())
      } else if (object instanceof PDFArray) {
        pending.push(...object.asArray())
      }
    }
    const orphans = [...out.context.enumerateIndirectObjects()]
      .map(([ref]) => ref)
      .filter((ref) => !reachable.has(ref.tag))
    for (const ref of orphans) out.context.delete(ref)

    delete out.context.trailerInfo.Info

    const saved = await out.save({ useObjectStreams: false, updateFieldAppearances: false })
    const outBytes = new Uint8Array(saved)
    const check = inspectPdf(outBytes)
    if (!check.ok) {
      throw new PdfProcessError(
        'verification_failed',
        `Scrubbed PDF failed byte-level verification (${check.detail}).`,
      )
    }

    const hadTextLayer = hasPdfTextLayer(outBytes) || hasPdfTextLayer(bytes)
    return { bytes: outBytes, pageCount, hadTextLayer }
  } catch (error) {
    if (error instanceof PdfProcessError) throw error
    throw new PdfProcessError('pdf_unreadable', 'Could not rebuild a clean copy of this PDF.')
  }
}
