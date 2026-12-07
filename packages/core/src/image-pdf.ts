import { loadPdfLib } from './pdf-lib-loader.js'

// Rebuilds a PDF strictly from rasterized JPEG page images.
// Contains zero fonts, zero selectable text layers, zero annotations, and zero document metadata.

export type ImagePage = {
  jpeg: Uint8Array
  widthPt: number
  heightPt: number
}

export async function buildImagePdf(pages: ImagePage[]): Promise<Uint8Array<ArrayBuffer>> {
  const { PDFDocument, PDFName } = await loadPdfLib()
  const doc = await PDFDocument.create({ updateMetadata: false })
  for (const { jpeg, widthPt, heightPt } of pages) {
    const image = await doc.embedJpg(jpeg)
    const page = doc.addPage([widthPt, heightPt])
    page.drawImage(image, { x: 0, y: 0, width: widthPt, height: heightPt })
    // pdf-lib emits an empty `/Annots [ ]` array on pages by default; remove it so `inspectPdf` passes.
    page.node.delete(PDFName.of('Annots'))
  }
  delete doc.context.trailerInfo.Info
  const saved = await doc.save({ useObjectStreams: false, updateFieldAppearances: false })
  return new Uint8Array(saved)
}
