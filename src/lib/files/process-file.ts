import {
  MAX_FILE_BYTES,
  MAX_FILE_MB,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  isImageMime,
  type AfterVerificationSummary,
  type ImageDimensions,
  type OutputMime,
  type ProcessFileErrorReason,
  type ProcessFileOptions,
  type ProcessFileResult,
  type ProcessingMode,
  type SupportedMime,
  type TextLayerStatus,
} from '~/types/files'
import { extractBeforeMetadata } from '~/lib/metadata'
import { sha256Hex } from './hash'
import { inspectImage, readImageDimensions, sniffMime } from './inspect-image'
import { countPdfRevisions, hasPdfTextLayer, inspectPdf } from './inspect-pdf'
import { countBoxes } from './redact'
import { redactPdf } from './render-pdf'
import { PdfProcessError, scrubPdf } from './scrub-pdf'
import { stripImage } from './strip-image'

export type ValidateInputResult =
  | { ok: true; mime: SupportedMime; imageDimensions?: ImageDimensions }
  | {
      ok: false
      reason: ProcessFileErrorReason
      message: string
      meta?: { width?: number; height?: number }
    }

/**
 * Validates raw input size, magic-byte MIME (`PDF`, `JPEG`, `PNG`, `WebP`), and container-header
 * pixel dimensions BEFORE any bitmap decoding occurs (blocking compressed pixel bombs in <0.1 ms).
 */
export function validateInputBytes(bytes: Uint8Array): ValidateInputResult {
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      reason: 'empty_file',
      message: 'This file is empty. Choose a non-empty PDF, JPEG, PNG, or WebP file.',
    }
  }
  if (bytes.byteLength > MAX_FILE_BYTES) {
    return {
      ok: false,
      reason: 'file_too_large',
      message: `File exceeds the ${MAX_FILE_MB} MB Free-tier size limit.`,
    }
  }
  const mime = sniffMime(bytes)
  if (!mime) {
    return {
      ok: false,
      reason: 'unsupported_mime',
      message: 'Unsupported file format. Choose a PDF, JPEG, PNG, or WebP file.',
    }
  }

  if (isImageMime(mime)) {
    const dims = readImageDimensions(bytes, mime)
    if (!dims) {
      return {
        ok: false,
        reason: 'image_decode_failed',
        message: 'Could not read image dimensions from header. The file may be corrupted.',
      }
    }
    const totalPixels = dims.width * dims.height
    if (
      dims.width > MAX_IMAGE_DIMENSION ||
      dims.height > MAX_IMAGE_DIMENSION ||
      totalPixels > MAX_IMAGE_PIXELS
    ) {
      const mp = (totalPixels / 1_000_000).toFixed(1)
      return {
        ok: false,
        reason: 'image_too_large',
        message: `Image dimensions (${dims.width.toLocaleString()} × ${dims.height.toLocaleString()} px, ${mp} MP) exceed the ${MAX_IMAGE_PIXELS / 1_000_000} MP / ${MAX_IMAGE_DIMENSION.toLocaleString()} px memory limit.`,
        meta: { width: dims.width, height: dims.height },
      }
    }
    return { ok: true, mime, imageDimensions: dims }
  }

  return { ok: true, mime }
}

/** Sanitizes a user-provided or filename-derived stem into safe ASCII characters without leading dots. */
export function sanitizeFileStem(raw: string): string {
  const leaf = raw.split(/[\\/]/).pop()?.trim() ?? ''
  return leaf
    .replace(/\.(?:pdf|jpe?g|png|webp|heic)$/i, '')
    .replace(/[^\w.-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 80)
}

/** Returns a generic PII-free filename (`redacted-document.pdf`, `flattened-document.pdf`, `clean-photo.jpg`, etc.). */
export function buildGenericFileName(outputMime: OutputMime, mode: ProcessingMode): string {
  const noun = outputMime === 'application/pdf' ? 'document' : 'photo'
  const ext = outputMime === 'application/pdf' ? 'pdf' : 'jpg'
  if (mode === 'pixel_redact') return `redacted-${noun}.${ext}`
  if (mode === 'flatten_clean') return `flattened-${noun}.${ext}`
  return `clean-${noun}.${ext}`
}

/**
 * Derives the output download filename:
 * 1. If `options.outputStem` is non-empty after sanitizing, uses `<outputStem>.<ext>`.
 * 2. If `options.anonymousFileName` is `true`, uses a generic PII-free name (`redacted-document.pdf`).
 * 3. Otherwise sanitizes `originalName` and appends `-clean`, `-flattened`, or `-redacted`.
 */
export function buildOutputFileName(
  originalName: string | undefined,
  outputMime: OutputMime,
  mode: ProcessingMode,
  options: { anonymousFileName?: boolean; outputStem?: string } = {},
): string {
  const ext = outputMime === 'application/pdf' ? 'pdf' : 'jpg'

  if (options.outputStem !== undefined) {
    const customStem = sanitizeFileStem(options.outputStem)
    if (customStem) return `${customStem}.${ext}`
  }

  if (options.anonymousFileName) {
    return buildGenericFileName(outputMime, mode)
  }

  const leaf = (originalName ?? '').split(/[\\/]/).pop()?.trim() ?? ''
  const withoutExt = leaf.replace(/\.[^.]+$/, '')
  const cleanedStem = sanitizeFileStem(withoutExt.replace(/-(clean|redacted|flattened)$/i, ''))
  const fallback = outputMime === 'application/pdf' ? 'document' : 'photo'
  const stem = cleanedStem || fallback
  const suffix =
    mode === 'pixel_redact' ? 'redacted' : mode === 'flatten_clean' ? 'flattened' : 'clean'
  return `${stem}-${suffix}.${ext}`
}

/**
 * Complete local pipeline:
 * 1. Enforces Free-tier guardrails (`empty_file`, `file_too_large`, `image_too_large`, `unsupported_mime`, `pdf_encrypted`, `pdf_too_many_pages`, `pdf_hidden_layers`).
 * 2. Scrubs metadata (`scrub_only`), flattens pages without boxes (`flatten_clean`), or burns `#000` boxes into pixels (`pixel_redact`).
 * 3. Verifies output bytes via BOTH `inspectImage`/`inspectPdf` AND a full `extractBeforeMetadata` re-parse (`fields.length === 0`) before unlocking download.
 */
export async function processFile(
  file: Blob,
  options: ProcessFileOptions = {},
): Promise<ProcessFileResult> {
  if (file.size === 0) {
    return {
      ok: false,
      reason: 'empty_file',
      message: 'This file is empty. Choose a non-empty PDF, JPEG, PNG, or WebP file.',
    }
  }
  if (file.size > MAX_FILE_BYTES) {
    return {
      ok: false,
      reason: 'file_too_large',
      message: `File exceeds the ${MAX_FILE_MB} MB Free-tier size limit.`,
    }
  }

  const inputBytes = new Uint8Array(await file.arrayBuffer())
  const valid = validateInputBytes(inputBytes)
  if (!valid.ok) return valid

  const sourceName = options.fileName ?? (file instanceof File ? file.name : undefined)
  const redactions = options.redactions ?? {}

  if (isImageMime(valid.mime)) {
    const pageBoxes = redactions[0] ?? []
    const redactionBoxCount = pageBoxes.length
    const mode: ProcessingMode = redactionBoxCount > 0 ? 'pixel_redact' : 'scrub_only'

    let stripped: Awaited<ReturnType<typeof stripImage>>
    try {
      stripped = await stripImage(file, { redactions: pageBoxes })
    } catch {
      return {
        ok: false,
        reason: 'image_decode_failed',
        message:
          'Could not decode this image in your browser. Choose a standard JPEG, PNG, or WebP file.',
      }
    }

    if (sniffMime(stripped.bytes) !== 'image/jpeg') {
      return {
        ok: false,
        reason: 'verification_failed',
        message: 'Output verification failed: encoded image is not a valid JPEG. Download blocked.',
      }
    }
    const inspection = inspectImage(stripped.bytes, 'image/jpeg')
    if (!inspection.ok) {
      return {
        ok: false,
        reason: 'verification_failed',
        message: `Output verification failed (${inspection.detail}). Download blocked.`,
      }
    }

    const fileName = buildOutputFileName(sourceName, 'image/jpeg', mode, {
      anonymousFileName: options.anonymousFileName,
      outputStem: options.outputStem,
    })
    const recheck = await extractBeforeMetadata(stripped.bytes, {
      mime: 'image/jpeg',
      fileName,
      rawInspection: inspection,
    })
    if (!recheck.rawInspection.ok || recheck.fields.length > 0) {
      return {
        ok: false,
        reason: 'verification_failed',
        message: `Output verification failed: ${recheck.fields.length} metadata item(s) remained after encoding. Download blocked.`,
      }
    }

    const sha256 = await sha256Hex(stripped.bytes)
    const after: AfterVerificationSummary = {
      mime: 'image/jpeg',
      fileName,
      byteLength: stripped.bytes.byteLength,
      sha256,
      pageCount: 1,
      mode,
      redactionBoxCount,
      inspection,
      remainingMetadataCount: recheck.fields.length,
      textLayerStatus: 'not_applicable',
    }

    return {
      ok: true,
      bytes: stripped.bytes,
      blob: stripped.blob,
      mime: 'image/jpeg',
      fileName,
      sha256,
      mode,
      pageCount: 1,
      redactionBoxCount,
      after,
    }
  }

  // PDF pipeline
  const redactionBoxCount = countBoxes(redactions)
  const mode: ProcessingMode =
    redactionBoxCount > 0 ? 'pixel_redact' : options.flattenPdf ? 'flatten_clean' : 'scrub_only'
  const fileName = buildOutputFileName(sourceName, 'application/pdf', mode, {
    anonymousFileName: options.anonymousFileName,
    outputStem: options.outputStem,
  })

  try {
    if (mode === 'scrub_only') {
      const scrubbed = await scrubPdf(inputBytes)
      if (sniffMime(scrubbed.bytes) !== 'application/pdf') {
        return {
          ok: false,
          reason: 'verification_failed',
          message: 'Output verification failed: output is not a valid PDF. Download blocked.',
        }
      }
      const inspection = inspectPdf(scrubbed.bytes)
      if (!inspection.ok) {
        return {
          ok: false,
          reason: 'verification_failed',
          message: `Output verification failed (${inspection.detail}). Download blocked.`,
        }
      }
      const revisionCount = countPdfRevisions(scrubbed.bytes)
      if (revisionCount !== 1) {
        return {
          ok: false,
          reason: 'verification_failed',
          message: `Output verification failed: expected 1 revision, found ${revisionCount}. Download blocked.`,
        }
      }

      const recheck = await extractBeforeMetadata(scrubbed.bytes, {
        mime: 'application/pdf',
        fileName,
        rawInspection: inspection,
      })
      if (!recheck.rawInspection.ok || recheck.fields.length > 0) {
        return {
          ok: false,
          reason: 'verification_failed',
          message: `Output verification failed: ${recheck.fields.length} metadata item(s) remained after PDF scrub. Download blocked.`,
        }
      }

      const outHasText = hasPdfTextLayer(scrubbed.bytes)
      const textLayerStatus: TextLayerStatus =
        outHasText || scrubbed.hadTextLayer ? 'preserved_unredacted' : 'none_in_source'
      const sha256 = await sha256Hex(scrubbed.bytes)
      const blob = new Blob([scrubbed.bytes], { type: 'application/pdf' })
      const after: AfterVerificationSummary = {
        mime: 'application/pdf',
        fileName,
        byteLength: scrubbed.bytes.byteLength,
        sha256,
        pageCount: scrubbed.pageCount,
        mode: 'scrub_only',
        redactionBoxCount: 0,
        inspection,
        remainingMetadataCount: recheck.fields.length,
        revisionCount,
        textLayerStatus,
      }

      return {
        ok: true,
        bytes: scrubbed.bytes,
        blob,
        mime: 'application/pdf',
        fileName,
        sha256,
        mode: 'scrub_only',
        pageCount: scrubbed.pageCount,
        redactionBoxCount: 0,
        after,
      }
    }

    // `flatten_clean` (0 boxes) or `pixel_redact` (>= 1 box)
    const flattened = await redactPdf(inputBytes, mode === 'pixel_redact' ? redactions : {})
    if (sniffMime(flattened.bytes) !== 'application/pdf') {
      return {
        ok: false,
        reason: 'verification_failed',
        message: 'Output verification failed: output is not a valid PDF. Download blocked.',
      }
    }
    const inspection = inspectPdf(flattened.bytes)
    if (!inspection.ok) {
      return {
        ok: false,
        reason: 'verification_failed',
        message: `Output verification failed (${inspection.detail}). Download blocked.`,
      }
    }
    const revisionCount = countPdfRevisions(flattened.bytes)
    if (revisionCount !== 1) {
      return {
        ok: false,
        reason: 'verification_failed',
        message: `Output verification failed: expected 1 revision, found ${revisionCount}. Download blocked.`,
      }
    }
    if (hasPdfTextLayer(flattened.bytes)) {
      return {
        ok: false,
        reason: 'verification_failed',
        message: 'Output verification failed: text layer survived flattening. Download blocked.',
      }
    }

    const recheck = await extractBeforeMetadata(flattened.bytes, {
      mime: 'application/pdf',
      fileName,
      rawInspection: inspection,
    })
    if (
      !recheck.rawInspection.ok ||
      recheck.fields.length > 0 ||
      recheck.hasTextLayer ||
      (recheck.pdfContentRisks ?? []).length > 0
    ) {
      return {
        ok: false,
        reason: 'verification_failed',
        message: 'Output verification failed on re-parse of flattened PDF. Download blocked.',
      }
    }

    const sha256 = await sha256Hex(flattened.bytes)
    const blob = new Blob([flattened.bytes], { type: 'application/pdf' })
    const after: AfterVerificationSummary = {
      mime: 'application/pdf',
      fileName,
      byteLength: flattened.bytes.byteLength,
      sha256,
      pageCount: flattened.pageCount,
      mode,
      redactionBoxCount,
      inspection,
      remainingMetadataCount: recheck.fields.length,
      revisionCount,
      textLayerStatus: 'removed_flattened',
    }

    return {
      ok: true,
      bytes: flattened.bytes,
      blob,
      mime: 'application/pdf',
      fileName,
      sha256,
      mode,
      pageCount: flattened.pageCount,
      redactionBoxCount,
      after,
    }
  } catch (error) {
    if (error instanceof PdfProcessError) {
      return {
        ok: false,
        reason: error.reason,
        message: error.message,
        ...(error.pageCount !== undefined ? { meta: { pageCount: error.pageCount } } : {}),
      }
    }
    return {
      ok: false,
      reason: 'pdf_unreadable',
      message: 'Could not process this PDF in your browser.',
    }
  }
}
