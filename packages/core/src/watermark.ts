/** Maximum character length for a normalized diagonal watermark string. */
export const MAX_WATERMARK_LENGTH = 120

/**
 * Normalizes a watermark string by collapsing newlines, tabs, and repeated whitespace to single
 * spaces, trimming surrounding whitespace, and capping at `MAX_WATERMARK_LENGTH` characters.
 */
export function normalizeWatermark(raw?: string): string {
  if (!raw) return ''
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_WATERMARK_LENGTH)
    .trimEnd()
}

/**
 * Tiles a subtle diagonal watermark across the canvas, rotated -30 degrees around its center.
 * Must be called AFTER drawing the source page/image and BEFORE burning solid `#000` redaction
 * boxes so redaction regions remain 100% opaque black. No-ops when the normalized text is empty.
 */
export function drawWatermark(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  rawText?: string,
): void {
  const text = normalizeWatermark(rawText)
  if (!text || width <= 0 || height <= 0) return

  const fontSize = Math.max(18, Math.round(Math.min(width, height) * 0.035))

  context.save()
  try {
    context.font = `${fontSize}px sans-serif`
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillStyle = 'rgba(68, 64, 60, 0.22)'
    context.strokeStyle = 'rgba(255, 255, 255, 0.18)'
    context.lineWidth = Math.max(1, Math.round(fontSize * 0.06))

    const measuredWidth =
      typeof context.measureText === 'function'
        ? context.measureText(text).width
        : text.length * fontSize * 0.6
    const textWidth = Math.max(fontSize * 3, Number.isFinite(measuredWidth) ? measuredWidth : 0)
    const stepX = Math.max(textWidth + fontSize * 2.5, fontSize * 6)
    const stepY = Math.max(fontSize * 4.5, 96)

    context.translate(width / 2, height / 2)
    context.rotate((-30 * Math.PI) / 180)

    const halfSpan = Math.hypot(width, height) / 2 + Math.max(stepX, stepY)
    let row = 0
    for (let y = -halfSpan; y <= halfSpan; y += stepY) {
      const offsetX = row % 2 === 1 ? stepX / 2 : 0
      for (let x = -halfSpan - stepX / 2; x <= halfSpan + stepX / 2; x += stepX) {
        const drawX = x + offsetX
        context.strokeText(text, drawX, y)
        context.fillText(text, drawX, y)
      }
      row++
    }
  } finally {
    context.restore()
  }
}
