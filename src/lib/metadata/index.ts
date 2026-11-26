import {
  isImageMime,
  type AfterVerificationSummary,
  type BeforeMetadataSummary,
  type InspectResult,
  type PrivacyDiffReport,
  type SupportedMime,
} from '~/types/files'
import {
  formatExifTimestamp,
  parseExifBlock,
  parseImageMetadata,
  parseXmpPacket,
  type ImageMetadataParseResult,
  type ParseImageMetadataOptions,
} from './parse-image-meta'
import { formatPdfDate, parsePdfMetadata, type PdfMetadataParseResult } from './parse-pdf-meta'

export interface ExtractBeforeMetadataOptions {
  mime: SupportedMime
  fileName: string
  rawInspection?: InspectResult
}

/**
 * Inspects an unmodified input file and builds the human-readable `"Before"` metadata
 * snapshot shown in the Before/After Privacy Inspector.
 */
export async function extractBeforeMetadata(
  bytes: Uint8Array,
  options: ExtractBeforeMetadataOptions,
): Promise<BeforeMetadataSummary> {
  const { mime, fileName } = options

  if (isImageMime(mime)) {
    const parsed = await parseImageMetadata(bytes, mime)
    return {
      mime,
      fileName,
      byteLength: bytes.byteLength,
      pageCount: 1,
      fields: parsed.fields,
      rawInspection: options.rawInspection ?? parsed.rawInspection,
    }
  }

  const parsed = await parsePdfMetadata(bytes)
  return {
    mime,
    fileName,
    byteLength: bytes.byteLength,
    pageCount: parsed.pageCount,
    fields: parsed.fields,
    rawInspection: options.rawInspection ?? parsed.rawInspection,
    revisionCount: parsed.revisionCount,
    dirtyEmbeddedJpegCount: parsed.dirtyEmbeddedJpegCount,
    hasTextLayer: parsed.hasTextLayer,
  }
}

/**
 * Pairs the original `"Before"` metadata summary with the byte-verified `"After"` output
 * summary to produce the side-by-side Privacy Diff Report.
 */
export function buildPrivacyReport(
  before: BeforeMetadataSummary,
  after: AfterVerificationSummary,
): PrivacyDiffReport {
  return {
    before,
    after,
    removedFields: after.inspection.ok ? [...before.fields] : [],
    byteDelta: after.byteLength - before.byteLength,
  }
}

export {
  formatExifTimestamp,
  formatPdfDate,
  parseExifBlock,
  parseImageMetadata,
  parsePdfMetadata,
  parseXmpPacket,
  type ImageMetadataParseResult,
  type ParseImageMetadataOptions,
  type PdfMetadataParseResult,
}
