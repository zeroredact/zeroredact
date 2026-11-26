import type { PDFDocument as PdfDocument, PDFRef } from 'pdf-lib'
import { FREE_MAX_PDF_PAGES } from '~/types/files'
import { loadPdfLib } from './browser-libs'
import { hasPdfTextLayer, inspectPdf } from './inspect-pdf'
import { stripJpegMetadata } from './strip-jpeg'

// Metadata-only PDF scrubber (used when 0 redaction boxes are drawn).
// Rebuilds a fresh single-revision PDFDocument via `copyPages`, eliminating catalog metadata
// (`/Info`, `/Metadata`, `/OpenAction`, `/Names`, `/Outlines`, `/EmbeddedFiles`, `/AcroForm`, `/JS`),
// incremental revisions, page annotations/URIs, orphaned indirect objects, and EXIF/GPS/XMP/IPTC
// inside embedded `/DCTDecode` JPEG streams while keeping crisp vector text.

const STRIP_KEYS = ['Annots', 'AA', 'Metadata', 'PieceInfo', 'Thumb', 'LastModified']

export type PdfErrorReason =
  'pdf_encrypted' | 'pdf_too_many_pages' | 'pdf_unreadable' | 'verification_failed'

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

export async function scrubPdf(bytes: Uint8Array): Promise<ScrubPdfOutput> {
  const { PDFDocument, PDFName, PDFDict, PDFStream, PDFRawStream, PDFArray, PDFRef } =
    await loadPdfLib()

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
  if (pageCount > FREE_MAX_PDF_PAGES) {
    throw new PdfProcessError(
      'pdf_too_many_pages',
      `Free version supports PDFs up to ${FREE_MAX_PDF_PAGES} pages (this PDF has ${pageCount} pages).`,
      pageCount,
    )
  }

  try {
    const out = await PDFDocument.create({ updateMetadata: false })
    const copied = await out.copyPages(source, source.getPageIndices())
    for (const page of copied) out.addPage(page)

    const replacements: Array<[PDFRef, Uint8Array<ArrayBuffer>]> = []
    for (const [ref, object] of out.context.enumerateIndirectObjects()) {
      const dict =
        object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : undefined
      if (!dict) continue
      for (const key of STRIP_KEYS) dict.delete(PDFName.of(key))

      if (object instanceof PDFRawStream) {
        const filter = dict.lookup(PDFName.of('Filter'))
        const names =
          filter instanceof PDFName
            ? [filter.asString()]
            : filter instanceof PDFArray
              ? filter.asArray().map((entry) => entry.toString())
              : []
        if (names.some((n) => n.endsWith('JPXDecode'))) {
          throw new PdfProcessError(
            'pdf_unreadable',
            'This PDF embeds JPEG 2000 (/JPXDecode) streams whose metadata cannot be safely verified.',
          )
        }
        if (names.some((n) => n.endsWith('DCTDecode'))) {
          if (names.length !== 1) {
            throw new PdfProcessError(
              'pdf_unreadable',
              'This PDF wraps embedded JPEG streams in stacked filters that cannot be safely inspected.',
            )
          }
          const original = object.getContents()
          const cleaned = stripJpegMetadata(original)
          if (!cleaned) {
            throw new PdfProcessError(
              'pdf_unreadable',
              'An embedded JPEG stream inside this PDF is malformed.',
            )
          }
          if (cleaned.length !== original.length) replacements.push([ref, cleaned])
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
