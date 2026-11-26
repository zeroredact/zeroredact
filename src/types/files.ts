/**
 * Shared contracts and Free-tier guardrails for ZeroRedact.
 *
 * ## Page Indexing Convention (CRITICAL — MUST MATCH ACROSS ALL MODULES)
 * - All internal TypeScript APIs and state use **0-based page indices** (`0 .. pageCount - 1`):
 *   - `Redactions` (`Record<number, Box[]>`) keys are **0-based**: a single-frame photo is always
 *     page `0`; a 5-page PDF uses keys `0, 1, 2, 3, 4`.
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

/** Free-tier maximum page count for PDFs (Notion §6: Free Forever = up to 5 pages). */
export const FREE_MAX_PDF_PAGES = 5

/** Maximum input file size in bytes (25 MiB) to protect mobile/Safari browser memory. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024
export const MAX_FILE_MB = MAX_FILE_BYTES / (1024 * 1024)

/** Longest output pixel dimension when re-encoding photos through `<canvas>` (~9 MP). */
export const MAX_IMAGE_SIDE = 3072

/** Minimum fractional width/height (`1%` of page) for a drawn redaction box; smaller drags are ignored as stray clicks. */
export const MIN_BOX = 0.01

export const isImageMime = (mime: SupportedMime): mime is SupportedImageMime =>
  mime !== 'application/pdf'

/** Normalized `[0..1]` rectangle relative to page/image dimensions (top-left origin). */
export type Box = {
  x: number
  y: number
  w: number
  h: number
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
  /** PDF-only: number of `startxref` revisions found (`> 1` indicates incremental-save history). */
  revisionCount?: number
  /** PDF-only: count of embedded `/DCTDecode` JPEG streams containing EXIF/XMP/IPTC/comment segments. */
  dirtyEmbeddedJpegCount?: number
  /** PDF-only: whether font/text resources (`/Font` or `/BaseFont`) exist in the input PDF. */
  hasTextLayer?: boolean
}

/** Pipeline mode executed to produce the cleaned file. */
export type ProcessingMode = 'scrub_only' | 'pixel_redact'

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
  /** Total page count in the output (`1` for JPEG; `1..FREE_MAX_PDF_PAGES` for PDF). */
  pageCount: number
  /** `'scrub_only'` when 0 boxes were drawn; `'pixel_redact'` when >= 1 box was burned into pixels. */
  mode: ProcessingMode
  /** Total count of redaction boxes burned across all 0-indexed pages. */
  redactionBoxCount: number
  /** Byte-level allowlist verification result on the output bytes (`{ ok: true }` required). */
  inspection: InspectResult
  /** Confirmed count of remaining forbidden metadata segments/keys (`0` when `inspection.ok` is `true`). */
  remainingMetadataCount: number
  /** PDF-only: confirmed `startxref` revision count in the rebuilt PDF (`1`). */
  revisionCount?: number
  /** Disposition of PDF text/font layers (`'removed_flattened'` whenever `mode === 'pixel_redact'` on a PDF). */
  textLayerStatus: TextLayerStatus
}

/** Side-by-side "Before vs. After" privacy report pairing input findings with verified clean output. */
export interface PrivacyDiffReport {
  before: BeforeMetadataSummary
  after: AfterVerificationSummary
  /** Exact metadata fields from `before.fields` eliminated in the output. */
  removedFields: MetadataField[]
  /** Signed byte size difference (`after.byteLength - before.byteLength`). */
  byteDelta: number
}

/** Options accepted by the top-level file processing pipeline (`processFile`). */
export interface ProcessFileOptions {
  /**
   * Optional normalized `[0..1]` redaction boxes keyed by **0-based** page index (`0` for photos;
   * `0 .. pageCount - 1` for PDFs). Omit or pass `{}` for metadata-only scrubbing.
   */
  redactions?: Redactions
  /** Optional filename override used to derive `<stem>-clean.*` or `<stem>-redacted.*`. */
  fileName?: string
}

/** Machine-readable failure codes enforced by Free-tier input guardrails and fail-closed verifiers. */
export type ProcessFileErrorReason =
  | 'empty_file'
  | 'file_too_large'
  | 'unsupported_mime'
  | 'pdf_encrypted'
  | 'pdf_too_many_pages'
  | 'pdf_unreadable'
  | 'image_decode_failed'
  | 'verification_failed'

/** Successful output payload produced by `processFile`. */
export interface ProcessFileOutput {
  bytes: Uint8Array<ArrayBuffer>
  blob: Blob
  mime: OutputMime
  /** Clean download filename (`<stem>-clean.jpg`, `<stem>-clean.pdf`, or `<stem>-redacted.pdf`). */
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
  | { ok: false; reason: ProcessFileErrorReason; message: string }
