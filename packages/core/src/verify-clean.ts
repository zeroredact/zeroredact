import { isImageMime, type VerifyCleanOptions, type VerifyCleanResult } from './types.js'
import { sha256Hex } from './hash.js'
import { inspectImage } from './inspect-image.js'
import { countPdfRevisions, hasPdfTextLayer, inspectPdf } from './inspect-pdf.js'
import { extractBeforeMetadata } from './metadata/index.js'
import { validateInputBytes } from './validate.js'

/**
 * Server-side fail-closed byte verification for files scrubbed/redacted on the client.
 * Performs magic-byte MIME sniffing, header dimension checks, byte-level allowlist verification,
 * single-revision PDF enforcement, and a full metadata re-parse without spawning `pdf.js` or DOM APIs.
 */
export async function verifyCleanBytes(
  bytes: Uint8Array,
  options: VerifyCleanOptions = {},
): Promise<VerifyCleanResult> {
  const valid = validateInputBytes(bytes, options)
  if (!valid.ok) {
    switch (valid.reason) {
      case 'empty_file':
      case 'file_too_large':
      case 'image_too_large':
      case 'unsupported_mime':
      case 'image_decode_failed':
        return {
          ok: false,
          reason: valid.reason,
          message: valid.message,
          ...(valid.meta ? { meta: valid.meta } : {}),
        }
      default:
        return {
          ok: false,
          reason: 'verification_failed',
          message: valid.message,
          ...(valid.meta ? { meta: valid.meta } : {}),
        }
    }
  }

  if (options.allowedMimes && !options.allowedMimes.includes(valid.mime)) {
    return {
      ok: false,
      reason: 'unsupported_mime',
      message: `MIME type ${valid.mime} is not in the allowed list.`,
    }
  }

  if (isImageMime(valid.mime)) {
    const inspection = inspectImage(bytes, valid.mime)
    if (!inspection.ok) {
      return {
        ok: false,
        reason: 'verification_failed',
        message: `Verification failed (${inspection.detail}).`,
        detail: inspection.detail,
      }
    }

    const recheck = await extractBeforeMetadata(bytes, {
      mime: valid.mime,
      fileName: options.fileName ?? 'image',
      rawInspection: inspection,
    })
    if (!recheck.rawInspection.ok || recheck.fields.length > 0) {
      return {
        ok: false,
        reason: 'verification_failed',
        message: `Verification failed: ${recheck.fields.length} metadata item(s) found.`,
        meta: { remainingMetadataCount: recheck.fields.length },
      }
    }

    return {
      ok: true,
      mime: valid.mime,
      byteLength: bytes.byteLength,
      sha256: await sha256Hex(bytes),
      pageCount: 1,
      inspection: { ok: true },
    }
  }

  const inspection = inspectPdf(bytes)
  if (!inspection.ok) {
    return {
      ok: false,
      reason: 'verification_failed',
      message: `Verification failed (${inspection.detail}).`,
      detail: inspection.detail,
    }
  }

  const revisionCount = countPdfRevisions(bytes)
  if (revisionCount !== 1) {
    const detail = `expected 1 revision, found ${revisionCount}`
    return {
      ok: false,
      reason: 'verification_failed',
      message: `Verification failed: ${detail}.`,
      detail,
    }
  }

  const hasTextLayer = hasPdfTextLayer(bytes)
  if (options.requireFlattenedPdf && hasTextLayer) {
    return {
      ok: false,
      reason: 'verification_failed',
      message: 'Verification failed: flattened PDF still contains a font/text layer.',
      detail: 'text layer present',
    }
  }

  const recheck = await extractBeforeMetadata(bytes, {
    mime: 'application/pdf',
    fileName: options.fileName ?? 'document.pdf',
    rawInspection: inspection,
  })
  if (!recheck.rawInspection.ok || recheck.fields.length > 0) {
    return {
      ok: false,
      reason: 'verification_failed',
      message: `Verification failed: ${recheck.fields.length} metadata item(s) found.`,
      meta: { remainingMetadataCount: recheck.fields.length },
    }
  }

  if (
    options.requireFlattenedPdf &&
    (recheck.hasTextLayer || (recheck.pdfContentRisks ?? []).length > 0)
  ) {
    return {
      ok: false,
      reason: 'verification_failed',
      message: 'Verification failed: PDF is not cleanly flattened.',
      detail: 'flattened pdf check failed',
    }
  }

  if (options.maxPdfPages !== undefined && recheck.pageCount > options.maxPdfPages) {
    return {
      ok: false,
      reason: 'pdf_too_many_pages',
      message: `PDF has ${recheck.pageCount} pages, exceeding the limit of ${options.maxPdfPages}.`,
      meta: { pageCount: recheck.pageCount },
    }
  }

  return {
    ok: true,
    mime: 'application/pdf',
    byteLength: bytes.byteLength,
    sha256: await sha256Hex(bytes),
    pageCount: recheck.pageCount,
    inspection: { ok: true },
    revisionCount,
    hasTextLayer: hasTextLayer || Boolean(recheck.hasTextLayer),
  }
}
