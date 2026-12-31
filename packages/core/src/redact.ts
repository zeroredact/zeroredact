import { MIN_BOX, type Box, type PdfTextMatch, type Redactions } from './types.js'

// Normalized `[0..1]` box geometry shared between the interactive preview overlay and the
// full-resolution pixel-burn step. All page keys in `Redactions` are 0-based.

/**
 * Safety margin (in output pixels) added around each box when overwriting pixels inside the box
 * with `#000` before JPEG encoding, guarding against subpixel rounding and canvas
 * resampling/antialiasing at box edges.
 */
export const JPEG_REDACT_PAD_PX = 2

/** Default tolerance in normalized `[0..1]` coordinates when comparing or covering boxes. */
export const BOX_MATCH_TOLERANCE = 1e-4

const DEFAULT_WIDTH = 0.4
const DEFAULT_HEIGHT = 0.12
const STAGGER_STEP = 0.03

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
const clamp01 = (n: number) => clamp(n, 0, 1)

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

/** Returns `true` when every coordinate of `a` and `b` is within `tolerance`. */
export function boxesMatch(a: Box, b: Box, tolerance = BOX_MATCH_TOLERANCE): boolean {
  return (
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.w - b.w) <= tolerance &&
    Math.abs(a.h - b.h) <= tolerance
  )
}

/** Returns `true` when `outer` completely covers `inner` (up to `tolerance` on each edge). */
export function boxCovers(outer: Box, inner: Box, tolerance = BOX_MATCH_TOLERANCE): boolean {
  return (
    outer.x <= inner.x + tolerance &&
    outer.y <= inner.y + tolerance &&
    outer.x + outer.w >= inner.x + inner.w - tolerance &&
    outer.y + outer.h >= inner.y + inner.h - tolerance
  )
}

/**
 * Hit-tests `point` against `boxes` from top-most (`boxes.length - 1`) to bottom-most (`0`)
 * using inclusive edge bounds. Returns the matching index or `null`.
 */
export function hitTestBox(boxes: readonly Box[], point: { x: number; y: number }): number | null {
  for (let i = boxes.length - 1; i >= 0; i--) {
    const b = boxes[i]!
    if (point.x >= b.x && point.x <= b.x + b.w && point.y >= b.y && point.y <= b.y + b.h) {
      return i
    }
  }
  return null
}

/** Creates a default centered redaction box staggered by `existingCount` so repeated adds remain visible. */
export function createDefaultBox(existingCount: number): Box {
  const offset = (existingCount % 5) * STAGGER_STEP
  return {
    x: clamp(0.3 + offset, 0, 1 - DEFAULT_WIDTH),
    y: clamp(0.44 + offset, 0, 1 - DEFAULT_HEIGHT),
    w: DEFAULT_WIDTH,
    h: DEFAULT_HEIGHT,
  }
}

/** Translates `box` by `(dx, dy)` while clamping `x` to `[0, 1 - box.w]` and `y` to `[0, 1 - box.h]`. */
export function moveBox(box: Box, dx: number, dy: number): Box {
  const maxX = Math.max(0, 1 - box.w)
  const maxY = Math.max(0, 1 - box.h)
  return {
    x: clamp(box.x + dx, 0, maxX),
    y: clamp(box.y + dy, 0, maxY),
    w: box.w,
    h: box.h,
  }
}

/** Resizes `box` by `(dw, dh)` while clamping `w` to `[MIN_BOX, 1 - box.x]` and `h` to `[MIN_BOX, 1 - box.y]`. */
export function resizeBox(box: Box, dw: number, dh: number): Box {
  const maxW = Math.max(MIN_BOX, 1 - box.x)
  const maxH = Math.max(MIN_BOX, 1 - box.y)
  return {
    x: box.x,
    y: box.y,
    w: clamp(box.w + dw, MIN_BOX, maxW),
    h: clamp(box.h + dh, MIN_BOX, maxH),
  }
}

/**
 * Copies `box` onto every 0-based page `0 .. pageCount - 1` that does not already have a matching
 * box (within `tolerance`). Returns a shallow-cloned `Redactions` map and whether any page changed.
 */
export function repeatBoxOnPages(
  redactions: Redactions,
  box: Box,
  pageCount: number,
  tolerance = BOX_MATCH_TOLERANCE,
): { redactions: Redactions; changed: boolean } {
  const next: Redactions = { ...redactions }
  let changed = false
  for (let p = 0; p < pageCount; p++) {
    const existing = next[p] ?? []
    if (!existing.some((b) => boxesMatch(b, box, tolerance))) {
      next[p] = [...existing, { ...box }]
      changed = true
    }
  }
  return { redactions: next, changed }
}

/** Filters `matches` to those not already matched or covered by an existing box on `match.page`. */
export function filterUnboxedMatches(
  matches: readonly PdfTextMatch[],
  redactions: Redactions,
  tolerance = BOX_MATCH_TOLERANCE,
): PdfTextMatch[] {
  return matches.filter((match) => {
    const existing = redactions[match.page] ?? []
    return !existing.some(
      (b) => boxesMatch(b, match.box, tolerance) || boxCovers(b, match.box, tolerance),
    )
  })
}

/**
 * Adds every unboxed search match to a shallow-cloned `Redactions` map, skipping matches already
 * matched or covered by existing boxes or earlier matches in the same batch.
 */
export function applySearchMatches(
  redactions: Redactions,
  matches: readonly PdfTextMatch[],
  tolerance = BOX_MATCH_TOLERANCE,
): { redactions: Redactions; addedCount: number } {
  const next: Redactions = { ...redactions }
  let addedCount = 0
  for (const match of matches) {
    const existing = next[match.page] ?? []
    if (
      !existing.some(
        (b) => boxesMatch(b, match.box, tolerance) || boxCovers(b, match.box, tolerance),
      )
    ) {
      next[match.page] = [...existing, { ...match.box }]
      addedCount++
    }
  }
  return { redactions: next, addedCount }
}

/** Returns 0-based page indices `0 .. pageCount - 1` whose box lists differ between `prev` and `next`. */
export function findChangedPages(prev: Redactions, next: Redactions, pageCount: number): number[] {
  const changed: number[] = []
  for (let p = 0; p < pageCount; p++) {
    const a = prev[p] ?? []
    const b = next[p] ?? []
    if (a.length !== b.length) {
      changed.push(p)
      continue
    }
    for (let i = 0; i < a.length; i++) {
      const boxA = a[i]!
      const boxB = b[i]!
      if (boxA.x !== boxB.x || boxA.y !== boxB.y || boxA.w !== boxB.w || boxA.h !== boxB.h) {
        changed.push(p)
        break
      }
    }
  }
  return changed
}
