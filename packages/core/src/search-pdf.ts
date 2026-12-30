import {
  MAX_SEARCH_MATCHES,
  MAX_SEARCH_QUERY_LENGTH,
  MIN_BOX,
  MIN_SEARCH_QUERY_LENGTH,
  type Box,
  type PdfTextMatch,
} from './types.js'

const PAD_X = 0.004
const PAD_Y = 0.003

export interface RawTextItem {
  str: string
  transform: readonly number[]
  width: number
  height?: number
  hasEOL?: boolean
}

export interface PageViewportLike {
  width: number
  height: number
  transform: readonly number[]
}

export interface PageTextRun {
  str: string
  /** Viewport-space baseline start X. */
  x: number
  /** Viewport-space baseline start Y. */
  y: number
  /** Run advance width in viewport units. */
  width: number
  /** Glyph height in viewport units. */
  height: number
  /** Unit vector along the text advance direction in viewport space. */
  dirX: number
  dirY: number
  /** Unit vector pointing from baseline toward glyph ascenders in viewport space. */
  ascX: number
  ascY: number
  viewportWidth: number
  viewportHeight: number
  hasEOL: boolean
}

type AffineMatrix = readonly [number, number, number, number, number, number]

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

/**
 * Multiplies two 6-element 2D affine matrices `[a, b, c, d, e, f]` matching `pdfjs.Util.transform`.
 */
export function multiplyTransform(
  m1: readonly number[],
  m2: readonly number[],
): [number, number, number, number, number, number] {
  const a1 = m1[0] ?? 1
  const b1 = m1[1] ?? 0
  const c1 = m1[2] ?? 0
  const d1 = m1[3] ?? 1
  const e1 = m1[4] ?? 0
  const f1 = m1[5] ?? 0

  const a2 = m2[0] ?? 1
  const b2 = m2[1] ?? 0
  const c2 = m2[2] ?? 0
  const d2 = m2[3] ?? 1
  const e2 = m2[4] ?? 0
  const f2 = m2[5] ?? 0

  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ]
}

/**
 * Extracts viewport-space text runs from raw `pdf.js` `page.getTextContent().items` using the
 * page's `scale: 1` viewport (which already accounts for rotation and `CropBox` offsets).
 */
export function extractPageTextRuns(
  items: readonly RawTextItem[],
  viewport: PageViewportLike,
): PageTextRun[] {
  if (viewport.width <= 0 || viewport.height <= 0 || viewport.transform.length < 6) {
    return []
  }

  const vpScale = Math.hypot(viewport.transform[0] ?? 0, viewport.transform[1] ?? 0) || 1
  const runs: PageTextRun[] = []

  for (const item of items) {
    if (!item.str) {
      if (item.hasEOL && runs.length > 0) {
        runs[runs.length - 1]!.hasEOL = true
      }
      continue
    }
    if (item.transform.length < 6) continue

    const tx: AffineMatrix = multiplyTransform(viewport.transform, item.transform)
    const scaleX = Math.hypot(tx[0], tx[1]) || 1
    const scaleY = Math.hypot(tx[2], tx[3])
    const fontHeight = scaleY || scaleX || item.height || 10
    const runWidth = Math.max(0, item.width) * vpScale

    const dirX = tx[0] / scaleX
    const dirY = tx[1] / scaleX
    const ascX = scaleY > 1e-6 ? tx[2] / scaleY : dirY
    const ascY = scaleY > 1e-6 ? tx[3] / scaleY : -dirX

    runs.push({
      str: item.str,
      x: tx[4],
      y: tx[5],
      width: runWidth,
      height: fontHeight,
      dirX,
      dirY,
      ascX,
      ascY,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      hasEOL: Boolean(item.hasEOL),
    })
  }

  return runs
}

function runSliceBounds(
  run: PageTextRun,
  charStart: number,
  charEnd: number,
): { minX: number; minY: number; maxX: number; maxY: number } {
  const len = Math.max(1, run.str.length)
  const t0 = Math.min(1, Math.max(0, charStart / len))
  const t1 = Math.min(1, Math.max(t0, charEnd / len))

  const bx0 = run.x + run.dirX * run.width * t0
  const by0 = run.y + run.dirY * run.width * t0
  const bx1 = run.x + run.dirX * run.width * t1
  const by1 = run.y + run.dirY * run.width * t1

  const ascDx = run.ascX * run.height * 0.88
  const ascDy = run.ascY * run.height * 0.88
  const descDx = run.ascX * run.height * 0.24
  const descDy = run.ascY * run.height * 0.24

  const xs = [bx0 + ascDx, bx1 + ascDx, bx0 - descDx, bx1 - descDx]
  const ys = [by0 + ascDy, by1 + ascDy, by0 - descDy, by1 - descDy]

  return {
    minX: Math.min(...xs) / run.viewportWidth,
    minY: Math.min(...ys) / run.viewportHeight,
    maxX: Math.max(...xs) / run.viewportWidth,
    maxY: Math.max(...ys) / run.viewportHeight,
  }
}

function finalizeNormalizedBox(minX: number, minY: number, maxX: number, maxY: number): Box {
  let x1 = clamp01(minX - PAD_X)
  let y1 = clamp01(minY - PAD_Y)
  let x2 = clamp01(maxX + PAD_X)
  let y2 = clamp01(maxY + PAD_Y)

  if (x2 - x1 < MIN_BOX) {
    if (x1 + MIN_BOX <= 1) {
      x2 = x1 + MIN_BOX
    } else {
      x2 = 1
      x1 = Math.max(0, 1 - MIN_BOX)
    }
  }

  if (y2 - y1 < MIN_BOX) {
    if (y1 + MIN_BOX <= 1) {
      y2 = y1 + MIN_BOX
    } else {
      y2 = 1
      y1 = Math.max(0, 1 - MIN_BOX)
    }
  }

  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

function shouldInsertSyntheticSpace(prev: PageTextRun, curr: PageTextRun): boolean {
  if (/\s$/.test(prev.str) || /^\s/.test(curr.str)) return false
  if (prev.hasEOL) return true

  const prevEndX = prev.x + prev.dirX * prev.width
  const prevEndY = prev.y + prev.dirY * prev.width
  const dx = curr.x - prevEndX
  const dy = curr.y - prevEndY

  const gapAlongDir = dx * prev.dirX + dy * prev.dirY
  const perpDist = Math.abs(dx * prev.ascX + dy * prev.ascY)
  const minHeight = Math.min(prev.height, curr.height)
  const maxHeight = Math.max(prev.height, curr.height)

  if (perpDist > maxHeight * 0.5) return true
  if (gapAlongDir < -minHeight * 0.5) return true
  return gapAlongDir > minHeight * 0.15
}

/**
 * Finds all non-overlapping case-insensitive occurrences of `query` within a page's extracted
 * text runs, interpolating sub-item bounds and supporting matches spanning adjacent runs.
 */
export function findMatchesInPageRuns(
  page: number,
  runs: readonly PageTextRun[],
  query: string,
  maxMatches = MAX_SEARCH_MATCHES,
): PdfTextMatch[] {
  const cappedLimit = Math.max(0, maxMatches)
  if (cappedLimit === 0 || runs.length === 0) return []

  const trimmed = query.trim().slice(0, MAX_SEARCH_QUERY_LENGTH).trimEnd()
  if (trimmed.length < MIN_SEARCH_QUERY_LENGTH) return []

  const needle = trimmed.toLowerCase()
  const parts: string[] = []
  const charRunIndex: number[] = []
  const charOffsetInRun: number[] = []

  for (let runIdx = 0; runIdx < runs.length; runIdx++) {
    const run = runs[runIdx]!
    if (runIdx > 0 && shouldInsertSyntheticSpace(runs[runIdx - 1]!, run)) {
      parts.push(' ')
      charRunIndex.push(-1)
      charOffsetInRun.push(-1)
    }
    parts.push(run.str)
    for (let offset = 0; offset < run.str.length; offset++) {
      charRunIndex.push(runIdx)
      charOffsetInRun.push(offset)
    }
  }

  const joined = parts.join('')
  const haystack = joined.toLowerCase()
  const matches: PdfTextMatch[] = []
  let searchFrom = 0

  while (matches.length < cappedLimit) {
    const matchStart = haystack.indexOf(needle, searchFrom)
    if (matchStart === -1) break
    const matchEnd = matchStart + needle.length
    searchFrom = matchEnd

    // Group contiguous character offsets per run involved in this match.
    const runRanges = new Map<number, { start: number; end: number }>()
    for (let pos = matchStart; pos < matchEnd && pos < charRunIndex.length; pos++) {
      const runIdx = charRunIndex[pos]!
      const offset = charOffsetInRun[pos]!
      if (runIdx < 0 || offset < 0) continue
      const existing = runRanges.get(runIdx)
      if (!existing) {
        runRanges.set(runIdx, { start: offset, end: offset + 1 })
      } else {
        existing.start = Math.min(existing.start, offset)
        existing.end = Math.max(existing.end, offset + 1)
      }
    }

    if (runRanges.size === 0) continue

    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity

    for (const [runIdx, range] of runRanges) {
      const bounds = runSliceBounds(runs[runIdx]!, range.start, range.end)
      minX = Math.min(minX, bounds.minX)
      minY = Math.min(minY, bounds.minY)
      maxX = Math.max(maxX, bounds.maxX)
      maxY = Math.max(maxY, bounds.maxY)
    }

    matches.push({
      page,
      text: joined.slice(matchStart, matchEnd),
      box: finalizeNormalizedBox(minX, minY, maxX, maxY),
    })
  }

  return matches
}
