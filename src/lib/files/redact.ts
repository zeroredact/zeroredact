import { MIN_BOX, type Box, type Redactions } from '~/types/files'

// Normalized `[0..1]` box geometry shared between the interactive preview overlay and the
// full-resolution pixel-burn step. All page keys in `Redactions` are 0-based.

/**
 * Safety margin (in output pixels) added around each box when overwriting pixels inside the box
 * with `#000` before JPEG encoding, guarding against subpixel rounding and canvas
 * resampling/antialiasing at box edges.
 */
export const JPEG_REDACT_PAD_PX = 2

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

/** Normalizes two drag corners in any direction into `[0..1]`; returns `null` for tiny stray clicks. */
export function normalizeBox(a: { x: number; y: number }, b: { x: number; y: number }): Box | null {
  const x1 = clamp01(Math.min(a.x, b.x))
  const y1 = clamp01(Math.min(a.y, b.y))
  const x2 = clamp01(Math.max(a.x, b.x))
  const y2 = clamp01(Math.max(a.y, b.y))
  const box: Box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
  return box.w < MIN_BOX || box.h < MIN_BOX ? null : box
}

/** Converts a pointer position into normalized `[0..1]` coordinates inside `rect`. */
export function pointInRect(
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 }
  return {
    x: clamp01((clientX - rect.left) / rect.width),
    y: clamp01((clientY - rect.top) / rect.height),
  }
}

/**
 * Converts a normalized box to integer pixel coordinates, rounding outward (`floor`/`ceil`) plus
 * optional `padPx` so neither subpixel edges nor lossy JPEG DCT ringing leak underlying pixels.
 */
export function boxToPixels(
  box: Box,
  width: number,
  height: number,
  padPx = 0,
): { x: number; y: number; w: number; h: number } {
  const safePad = Math.max(0, Math.floor(padPx))
  const x = Math.max(0, Math.floor(box.x * width) - safePad)
  const y = Math.max(0, Math.floor(box.y * height) - safePad)
  const right = Math.min(width, Math.ceil((box.x + box.w) * width) + safePad)
  const bottom = Math.min(height, Math.ceil((box.y + box.h) * height) + safePad)
  return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) }
}

/** Counts total redaction boxes across all 0-based pages. */
export const countBoxes = (redactions: Redactions): number =>
  Object.values(redactions).reduce((total, boxes) => total + boxes.length, 0)
