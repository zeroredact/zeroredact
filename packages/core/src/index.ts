export * from './verify.js'
export { configurePdfjsWorker, loadPdfjs } from './pdfjs-loader.js'
export { JPEG_REDACT_PAD_PX, boxToPixels, countBoxes, normalizeBox, pointInRect } from './redact.js'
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
