export * from './verify.js'
export { configurePdfjsWorker, loadPdfjs } from './pdfjs-loader.js'
export {
  BOX_MATCH_TOLERANCE,
  JPEG_REDACT_PAD_PX,
  applySearchMatches,
  boxCovers,
  boxToPixels,
  boxesMatch,
  countBoxes,
  createDefaultBox,
  filterUnboxedMatches,
  findChangedPages,
  hitTestBox,
  moveBox,
  normalizeBox,
  pointInRect,
  repeatBoxOnPages,
  resizeBox,
} from './redact.js'
export { buildImagePdf, type ImagePage } from './image-pdf.js'
export { stripImage, type StripImageOptions, type StripImageResult } from './strip-image.js'
export {
  openPdf,
  redactPdf,
  type OpenPdfOptions,
  type PdfHandle,
  type RedactPdfOptions,
  type RedactPdfOutput,
} from './render-pdf.js'
export {
  buildGenericFileName,
  buildOutputFileName,
  processFile,
  sanitizeFileStem,
} from './process-file.js'
export { MAX_WATERMARK_LENGTH, drawWatermark, normalizeWatermark } from './watermark.js'
export {
  extractPageTextRuns,
  findMatchesInPageRuns,
  multiplyTransform,
  type PageTextRun,
  type PageViewportLike,
  type RawTextItem,
} from './search-pdf.js'
