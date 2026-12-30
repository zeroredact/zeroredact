import { MAX_IMAGE_SIDE, type Box } from './types.js'
import { JPEG_REDACT_PAD_PX, boxToPixels } from './redact.js'
import { stripJpegMetadata } from './strip-jpeg.js'
import { drawWatermark } from './watermark.js'

// Browser-only canvas re-encoder for photos.
// Decodes with `imageOrientation: 'from-image'` so EXIF rotation is applied to pixels before all
// container metadata (EXIF, GPS, XMP, IPTC, comments) is discarded, composites over `#fff`,
// burns any solid `#000` redaction rectangles into pixels (with DCT bleed padding), and exports
// JPEG at 0.92 quality. Never calls `fetch(blobUrl)` so strict `connect-src 'none'` is respected.

const JPEG_QUALITY = 0.92

const toJpeg = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))

export type StripImageResult = {
  bytes: Uint8Array<ArrayBuffer>
  blob: Blob
  width: number
  height: number
}

export interface StripImageOptions {
  redactions?: Box[]
  maxImageSide?: number
  jpegQuality?: number
  watermark?: string
}

export async function stripImage(
  file: Blob,
  options: StripImageOptions = {},
): Promise<StripImageResult> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    throw new Error('Browser canvas image decoding is unavailable in this environment.')
  }

  const maxImageSide = options.maxImageSide ?? MAX_IMAGE_SIDE
  const jpegQuality = options.jpegQuality ?? JPEG_QUALITY

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('Could not decode image file.')
  }

  const canvas = document.createElement('canvas')
  try {
    const scale = Math.min(1, maxImageSide / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    canvas.width = width
    canvas.height = height

    const context = canvas.getContext('2d')
    if (!context) throw new Error('2D canvas context is unavailable.')

    context.fillStyle = '#fff'
    context.fillRect(0, 0, width, height)
    context.drawImage(bitmap, 0, 0, width, height)

    drawWatermark(context, width, height, options.watermark)

    context.fillStyle = '#000'
    for (const box of options.redactions ?? []) {
      const r = boxToPixels(box, width, height, JPEG_REDACT_PAD_PX)
      context.fillRect(r.x, r.y, r.w, r.h)
    }

    const blob = await toJpeg(canvas, jpegQuality)
    if (!blob || blob.type !== 'image/jpeg') {
      throw new Error('Browser failed to encode clean JPEG output.')
    }

    // WebKit's encoder adds its own Exif and Photoshop/IPTC segments, so strip them losslessly.
    const bytes = stripJpegMetadata(new Uint8Array(await blob.arrayBuffer()))
    if (!bytes) throw new Error('Browser failed to encode clean JPEG output.')
    return { bytes, blob: new Blob([bytes], { type: 'image/jpeg' }), width, height }
  } finally {
    bitmap.close()
    // Release Safari / iOS WebKit backing store immediately instead of waiting on GC.
    canvas.width = 0
    canvas.height = 0
  }
}
