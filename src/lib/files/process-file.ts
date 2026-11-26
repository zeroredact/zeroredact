import {
  MAX_FILE_BYTES,
  MAX_FILE_MB,
  isImageMime,
  type AfterVerificationSummary,
  type OutputMime,
  type ProcessFileErrorReason,
  type ProcessFileOptions,
  type ProcessFileResult,
  type ProcessingMode,
  type SupportedMime,
  type TextLayerStatus,
} from '~/types/files'
import { sha256Hex } from './hash'
import { inspectImage, sniffMime } from './inspect-image'
import { countPdfRevisions, hasPdfTextLayer, inspectPdf } from './inspect-pdf'
import { countBoxes } from './redact'
import { redactPdf } from './render-pdf'
import { PdfProcessError, scrubPdf } from './scrub-pdf'
import { stripImage } from './strip-image'

export type ValidateInputResult =
  { ok: true; mime: SupportedMime } | { ok: false; reason: ProcessFileErrorReason; message: string }

/** Validates raw input size and magic-byte MIME (`PDF`, `JPEG`, `PNG`, `WebP`) before processing. */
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
  return { ok: true, mime }
}

/** Derives `<stem>-clean.{jpg,pdf}` (`scrub_only`) or `<stem>-redacted.{jpg,pdf}` (`pixel_redact`). */
export function buildOutputFileName(
  originalName: string | undefined,
  outputMime: OutputMime,
  mode: ProcessingMode,
): string {
  const leaf = (originalName ?? '').split(/[\\/]/).pop()?.trim() ?? ''
  const withoutExt = leaf.replace(/\.[^.]+$/, '')
  const cleanedStem = withoutExt
    .replace(/-(clean|redacted)$/i, '')
    .replace(/[^\w.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const fallback = outputMime === 'application/pdf' ? 'document' : 'photo'
  const stem = cleanedStem || fallback
  const suffix = mode === 'pixel_redact' ? 'redacted' : 'clean'
  const ext = outputMime === 'application/pdf' ? 'pdf' : 'jpg'
  return `${stem}-${suffix}.${ext}`
}

/**
 * Complete local zero-upload pipeline:
 * 1. Enforces Free-tier guardrails (`empty_file`, `file_too_large`, `unsupported_mime`, `pdf_encrypted`, `pdf_too_many_pages`).
 * 2. Scrubs metadata (`scrub_only`) or burns solid `#000` boxes into pixels (`pixel_redact`).
 * 3. Re-verifies output bytes with `sniffMime` + `inspectImage`/`inspectPdf` (fail-closed) and hashes with SHA-256.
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

    const fileName = buildOutputFileName(sourceName, 'image/jpeg', mode)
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
      remainingMetadataCount: 0,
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
  const mode: ProcessingMode = redactionBoxCount > 0 ? 'pixel_redact' : 'scrub_only'
  const fileName = buildOutputFileName(sourceName, 'application/pdf', mode)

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
        remainingMetadataCount: 0,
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

    // pixel_redact mode
    const redacted = await redactPdf(inputBytes, redactions)
    if (sniffMime(redacted.bytes) !== 'application/pdf') {
      return {
        ok: false,
        reason: 'verification_failed',
        message: 'Output verification failed: output is not a valid PDF. Download blocked.',
      }
    }
    const inspection = inspectPdf(redacted.bytes)
    if (!inspection.ok) {
      return {
        ok: false,
        reason: 'verification_failed',
        message: `Output verification failed (${inspection.detail}). Download blocked.`,
      }
    }
    const revisionCount = countPdfRevisions(redacted.bytes)
    if (revisionCount !== 1) {
      return {
        ok: false,
        reason: 'verification_failed',
        message: `Output verification failed: expected 1 revision, found ${revisionCount}. Download blocked.`,
      }
    }
    if (hasPdfTextLayer(redacted.bytes)) {
      return {
        ok: false,
        reason: 'verification_failed',
        message: 'Output verification failed: text layer survived redaction. Download blocked.',
      }
    }

    const sha256 = await sha256Hex(redacted.bytes)
    const blob = new Blob([redacted.bytes], { type: 'application/pdf' })
    const after: AfterVerificationSummary = {
      mime: 'application/pdf',
      fileName,
      byteLength: redacted.bytes.byteLength,
      sha256,
      pageCount: redacted.pageCount,
      mode: 'pixel_redact',
      redactionBoxCount,
      inspection,
      remainingMetadataCount: 0,
      revisionCount,
      textLayerStatus: 'removed_flattened',
    }

    return {
      ok: true,
      bytes: redacted.bytes,
      blob,
      mime: 'application/pdf',
      fileName,
      sha256,
      mode: 'pixel_redact',
      pageCount: redacted.pageCount,
      redactionBoxCount,
      after,
    }
  } catch (error) {
    if (error instanceof PdfProcessError) {
      return { ok: false, reason: error.reason, message: error.message }
    }
    return {
      ok: false,
      reason: 'pdf_unreadable',
      message: 'Could not process this PDF in your browser.',
    }
  }
}
