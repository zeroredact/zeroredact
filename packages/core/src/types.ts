/**
 * Shared contracts and browser input guardrails for ZeroRedact.
 *
 * ## Page Indexing Convention (CRITICAL — MUST MATCH ACROSS ALL MODULES)
 * - All internal TypeScript APIs and state use **0-based page indices** (`0 .. pageCount - 1`):
 *   - `Redactions` (`Record<number, Box[]>`) keys are **0-based**: a single-frame photo is always
 *     page `0`; a 25-page PDF uses keys `0 .. 24`.
 *   - `PdfHandle.renderPage(index, maxSide, canvas?)` takes a **0-based** `index` and internally
 *     translates `index + 1` only when calling `pdfjs` (`pdf.getPage(index + 1)`).
 *   - Human-facing UI labels and metadata source strings (e.g. `"Page 1 of 5"`) add `+ 1` at the
 *     display boundary only.
 *
 * ## Coordinate Convention
 * - `Box` coordinates (`x`, `y`, `w`, `h`) are normalized fractions in `[0, 1]` relative to the
 *   oriented page/image width and height, with origin `(0, 0)` at top-left.
 */

export const SUPPORTED_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const

export type SupportedMime = (typeof SUPPORTED_MIMES)[number]
export type SupportedImageMime = Exclude<SupportedMime, 'application/pdf'>
export type OutputMime = 'image/jpeg' | 'application/pdf'

/** Default maximum page count for PDFs (browser memory guardrail: up to 25 pages). */
export const DEFAULT_MAX_PDF_PAGES = 25

/** Alias for `DEFAULT_MAX_PDF_PAGES` kept for backwards compatibility. */
export const FREE_MAX_PDF_PAGES = DEFAULT_MAX_PDF_PAGES

/** Maximum compressed input file size in bytes (25 MiB). */
export const MAX_FILE_BYTES = 25 * 1024 * 1024
export const MAX_FILE_MB = MAX_FILE_BYTES / (1024 * 1024)

/**
 * Maximum source image pixel dimensions read from container headers BEFORE decoding.
 * Protects mobile Safari & desktop browsers from small compressed PNG/JPEG pixel bombs
 * (e.g. 0.7 MB PNG expanding to ~800 MB RGBA) while supporting 48 MP smartphone photos.
 */
export const MAX_IMAGE_DIMENSION = 12_000
export const MAX_IMAGE_PIXELS = 50_000_000

/** Longest output pixel dimension when re-encoding photos through `<canvas>` (~9 MP). */
export const MAX_IMAGE_SIDE = 3072

/** Minimum fractional width/height (`1%` of page) for a drawn redaction box; smaller drags are ignored as stray clicks. */
export const MIN_BOX = 0.01

/** Minimum trimmed character length required to run PDF text search. */
export const MIN_SEARCH_QUERY_LENGTH = 2

/** Maximum trimmed character length accepted by PDF text search. */
export const MAX_SEARCH_QUERY_LENGTH = 120

/** Maximum total matches returned across a PDF document search. */
export const MAX_SEARCH_MATCHES = 200

export const isImageMime = (mime: SupportedMime): mime is SupportedImageMime =>
  mime !== 'application/pdf'

export type ImageDimensions = {
  width: number
  height: number
}

/** Normalized `[0..1]` rectangle relative to page/image dimensions (top-left origin). */
export type Box = {
  x: number
  y: number
  w: number
  h: number
}

/** Single case-insensitive PDF text search hit mapped to normalized page coordinates. */
export interface PdfTextMatch {
  /** 0-based page index (`0 .. pageCount - 1`). */
  page: number
  /** Matched text snippet. */
  text: string
  /** Normalized `[0..1]` top-left-origin bounding box covering the match. */
  box: Box
}

/**
 * Redaction boxes keyed by **0-based** page index (`0` for photos; `0 .. pageCount - 1` for PDFs).
 */
export type Redactions = Record<number, Box[]>

/**
 * Result of byte-level allowlist verification (`inspectImage` / `inspectPdf`).
 * Every downloadable output MUST satisfy `{ ok: true }`.
 */
export type InspectResult =
  { ok: true } | { ok: false; reason: 'malformed' | 'metadata'; detail: string }

/** Semantic grouping for human-readable metadata findings in the Before/After inspector. */
export type MetadataCategory =
  | 'location'
  | 'device'
  | 'author'
  | 'timestamps'
  | 'document'
  | 'revisions'
  | 'annotations'
  | 'scripts'
  | 'embedded'
  | 'other'

/** Single human-readable metadata tag or hidden structure item found in the input file. */
export interface MetadataField {
  /** Stable key within a report (e.g. `"exif.gps"`, `"pdf.info.Author"`, `"png.tEXt.0"`). */
  id: string
  /** Category used for grouping and iconography in the Privacy Report UI. */
  category: MetadataCategory
  /** Display label (e.g. `"GPS Coordinates"`, `"Author"`, `"Incremental Revisions"`). */
  label: string
  /** Extracted display value (e.g. `"45.5017° N, 73.5673° W"`, `"Jane Doe"`, `"3 saved revisions"`). */
  value: string
  /** Optional container location (e.g. `"JPEG APP1 Exif"`, `"PDF /Info"`, `"Embedded JPEG #1"`). */
  source?: string
  /** Marks high-sensitivity PII or active-content findings (GPS, author, JS, revisions, hidden annots). */
  sensitive?: boolean
}

/**
 * Structural PDF content hazards where metadata-only scrubbing (`copyPages`) would either expose
 * switched-off optional content layers or preserve hidden/cropped content unless pages are flattened.
 */
export type PdfContentRiskCode =
  | 'optional_content_layers'
  | 'cropped_pages'
  | 'invisible_text_layer'
  | 'masked_or_alternate_images'
  | 'visible_annotations'
  | 'encrypted'

export interface PdfContentRisk {
  code: PdfContentRiskCode
  title: string
  detail: string
  /** Optional 1-based page numbers affected (e.g. cropped pages). */
  pages?: number[]
  /** When `true`, `scrub_only` is unsafe (e.g. `/OCProperties` switched-off layers become visible) and flattening is required. */
  requiresFlatten?: boolean
}

/** Complete "Before" inspection snapshot of the user's original unmodified file. */
export interface BeforeMetadataSummary {
  mime: SupportedMime
  fileName: string
  byteLength: number
  /** Page count (`1` for photos; `1..N` for PDFs). */
  pageCount: number
  /** Human-readable metadata fields and hidden structural items discovered in the input bytes. */
  fields: MetadataField[]
  /** Allowlist byte-verifier result on the raw input (`ok: false` when metadata is present). */
  rawInspection: InspectResult
  /** Image-only: pixel dimensions read directly from container headers. */
  imageDimensions?: ImageDimensions
  /** Image-only: whether input PNG/WebP contains multiple animation frames (`acTL`/`ANIM`). */
  animatedImage?: boolean
  /** PDF-only: number of `startxref` revisions found (`> 1` indicates incremental-save history). */
  revisionCount?: number
  /** PDF-only: count of embedded `/DCTDecode` JPEG streams containing EXIF/XMP/IPTC/comment segments. */
  dirtyEmbeddedJpegCount?: number
  /** PDF-only: whether font/text resources (`/Font` or `/BaseFont`) exist in the input PDF. */
  hasTextLayer?: boolean
  /** PDF-only: structural content hazards (layers, crops, OCR invisible text, image masks) recommending pixel flattening. */
  pdfContentRisks?: PdfContentRisk[]
}

/**
 * Pipeline mode executed to produce the cleaned file:
 * - `'scrub_only'`: 0 boxes, metadata stripped, PDF vector text preserved.
 * - `'flatten_clean'`: 0 boxes, all PDF pages rasterized to flat image-only PDF (destroys layers, crops, OCR text, & text under prior shapes).
 * - `'pixel_redact'`: >= 1 solid `#000` box burned into rasterized pixels (image-only output).
 */
export type ProcessingMode = 'scrub_only' | 'flatten_clean' | 'pixel_redact'

/** Disposition of selectable/extractable PDF text layers in the output file. */
export type TextLayerStatus =
  'not_applicable' | 'preserved_unredacted' | 'removed_flattened' | 'none_in_source'

/** Verified "After" snapshot proving the output bytes carry zero forbidden metadata or hidden text. */
export interface AfterVerificationSummary {
  mime: OutputMime
  fileName: string
  byteLength: number
  /** Lowercase 64-char hex SHA-256 digest of the cleaned output bytes. */
  sha256: string
  /** Total page count in the output (`1` for JPEG; `1..maxPdfPages` for PDF). */
  pageCount: number
  mode: ProcessingMode
  /** Total count of redaction boxes burned across all 0-indexed pages. */
  redactionBoxCount: number
  /** Byte-level allowlist verification result on the output bytes (`{ ok: true }` required). */
  inspection: InspectResult
  /** Confirmed count of remaining metadata fields on re-parsed output (`0` required). */
  remainingMetadataCount: number
  /** PDF-only: confirmed `startxref` revision count in the rebuilt PDF (`1`). */
  revisionCount?: number
  /** Disposition of PDF text/font layers (`'removed_flattened'` whenever flattened or redacted). */
  textLayerStatus: TextLayerStatus
}

/** Side-by-side "Before vs. After" privacy report pairing input findings with verified clean output. */
export interface PrivacyDiffReport {
  before: BeforeMetadataSummary
  after: AfterVerificationSummary
  /** Exact metadata fields from `before.fields` confirmed absent in the re-parsed output. */
  removedFields: MetadataField[]
  /** Signed byte size difference (`after.byteLength - before.byteLength`). */
  byteDelta: number
}

/** Worker URL string or lazy resolver for `pdf.js` (`GlobalWorkerOptions.workerSrc`). */
export type PdfjsWorkerSrc = string | (() => string | Promise<string>)

/** Optional guardrail overrides for raw byte/header validation. */
export interface ValidationLimits {
  maxFileBytes?: number
  maxImageDimension?: number
  maxImagePixels?: number
}

/** Options accepted by the top-level file processing pipeline (`processFile`). */
export interface ProcessFileOptions extends ValidationLimits {
  /**
   * Optional normalized `[0..1]` redaction boxes keyed by **0-based** page index (`0` for photos;
   * `0 .. pageCount - 1` for PDFs). Omit or pass `{}` when not drawing boxes.
   */
  redactions?: Redactions
  /**
   * When `true` on a PDF with 0 boxes, rasterizes every page into an image-only PDF (`flatten_clean`),
   * removing hidden layers, cropped-out content, invisible OCR text, and text under pre-existing shapes.
   */
  flattenPdf?: boolean
  /** Optional input filename used only when `anonymousFileName` is `false` and `outputStem` is omitted. */
  fileName?: string
  /**
   * When `true`, discards the input filename completely so PII in filenames (e.g. `Jane_Doe_SSN.pdf`)
   * never leaks into the downloaded filename (`redacted-document.pdf`, `clean-photo.jpg`, etc.).
   */
  anonymousFileName?: boolean
  /** Optional custom filename stem (without extension) chosen by the user. */
  outputStem?: string
  /** Optional PDF page count ceiling (defaults to `DEFAULT_MAX_PDF_PAGES` = `25`). */
  maxPdfPages?: number
  /** Longest output pixel dimension when re-encoding photos through `<canvas>` (defaults to `MAX_IMAGE_SIDE`). */
  maxImageSide?: number
  /** Longest rendered pixel dimension per PDF page during flattening/redaction (defaults to `2200`). */
  maxPdfPageSide?: number
  /** JPEG encoder quality for photos in `(0, 1]` (defaults to `0.92`). */
  imageJpegQuality?: number
  /** JPEG encoder quality for rasterized PDF pages in `(0, 1]` (defaults to `0.85`). */
  pdfJpegQuality?: number
  /** Optional `pdf.js` worker URL override for this call. */
  pdfjsWorkerSrc?: PdfjsWorkerSrc
  /** Optional diagonal watermark text burned into rendered pixels before redaction boxes. */
  watermark?: string
  /** Optional per-page progress callback invoked during PDF rasterization/redaction (`1 .. total`). */
  onProgress?: (current: number, total: number) => void
}

/** Machine-readable failure codes enforced by input guardrails and fail-closed verifiers. */
export type ProcessFileErrorReason =
  | 'empty_file'
  | 'file_too_large'
  | 'image_too_large'
  | 'unsupported_mime'
  | 'pdf_encrypted'
  | 'pdf_too_many_pages'
  | 'pdf_hidden_layers'
  | 'pdf_visible_annotations'
  | 'pdf_unreadable'
  | 'image_decode_failed'
  | 'verification_failed'

/** Successful output payload produced by `processFile`. */
export interface ProcessFileOutput {
  bytes: Uint8Array<ArrayBuffer>
  blob: Blob
  mime: OutputMime
  /** Clean download filename. */
  fileName: string
  /** Lowercase 64-char hex SHA-256 digest of `bytes`. */
  sha256: string
  mode: ProcessingMode
  pageCount: number
  redactionBoxCount: number
  after: AfterVerificationSummary
}

/** Discriminated union returned by `processFile` so callers handle guardrail & verification errors cleanly. */
export type ProcessFileResult =
  | ({ ok: true } & ProcessFileOutput)
  | {
      ok: false
      reason: ProcessFileErrorReason
      message: string
      meta?: { pageCount?: number; width?: number; height?: number }
    }

/** Options accepted by server-side fail-closed byte verification (`verifyCleanBytes`). */
export interface VerifyCleanOptions extends ValidationLimits {
  fileName?: string
  /** Restrict accepted magic-byte MIMEs (defaults to all `SUPPORTED_MIMES`). */
  allowedMimes?: readonly SupportedMime[]
  /** Optional maximum allowed page count for PDFs. */
  maxPdfPages?: number
  /** When `true`, rejects PDFs containing selectable/font text layers or structural content risks. */
  requireFlattenedPdf?: boolean
}

export type VerifyCleanErrorReason =
  | 'empty_file'
  | 'file_too_large'
  | 'image_too_large'
  | 'unsupported_mime'
  | 'image_decode_failed'
  | 'pdf_too_many_pages'
  | 'verification_failed'

export interface VerifyCleanOutput {
  mime: SupportedMime
  byteLength: number
  sha256: string
  pageCount: number
  inspection: { ok: true }
  revisionCount?: number
  hasTextLayer?: boolean
}

export type VerifyCleanResult =
  | ({ ok: true } & VerifyCleanOutput)
  | {
      ok: false
      reason: VerifyCleanErrorReason
      message: string
      detail?: string
      meta?: {
        width?: number
        height?: number
        pageCount?: number
        remainingMetadataCount?: number
      }
    }
