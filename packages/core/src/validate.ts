import {
  MAX_FILE_BYTES,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  isImageMime,
  type ImageDimensions,
  type ProcessFileErrorReason,
  type SupportedMime,
  type ValidationLimits,
} from './types.js'
import { readImageDimensions, sniffMime } from './inspect-image.js'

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
export function validateInputBytes(
  bytes: Uint8Array,
  options: ValidationLimits = {},
): ValidateInputResult {
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES
  const maxImageDimension = options.maxImageDimension ?? MAX_IMAGE_DIMENSION
  const maxImagePixels = options.maxImagePixels ?? MAX_IMAGE_PIXELS
  const maxFileMb = Math.round((maxFileBytes / (1024 * 1024)) * 10) / 10

  if (bytes.byteLength === 0) {
    return {
      ok: false,
      reason: 'empty_file',
      message: 'This file is empty. Choose a non-empty PDF, JPEG, PNG, or WebP file.',
    }
  }
  if (bytes.byteLength > maxFileBytes) {
    return {
      ok: false,
      reason: 'file_too_large',
      message: `File exceeds the ${maxFileMb} MB size limit.`,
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
      dims.width > maxImageDimension ||
      dims.height > maxImageDimension ||
      totalPixels > maxImagePixels
    ) {
      const mp = (totalPixels / 1_000_000).toFixed(1)
      return {
        ok: false,
        reason: 'image_too_large',
        message: `Image dimensions (${dims.width.toLocaleString()} × ${dims.height.toLocaleString()} px, ${mp} MP) exceed the ${maxImagePixels / 1_000_000} MP / ${maxImageDimension.toLocaleString()} px memory limit.`,
        meta: { width: dims.width, height: dims.height },
      }
    }
    return { ok: true, mime, imageDimensions: dims }
  }

  return { ok: true, mime }
}
