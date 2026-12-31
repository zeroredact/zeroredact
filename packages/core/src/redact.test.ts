import { describe, expect, it } from 'vitest'
import { MIN_BOX, type Box, type PdfTextMatch, type Redactions } from './types.js'
import {
  BOX_MATCH_TOLERANCE,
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

describe('normalizeBox', () => {
  it('produces identical normalized coordinates regardless of drag direction', () => {
    const a = { x: 0.2, y: 0.3 }
    const b = { x: 0.6, y: 0.5 }
    const flipped = normalizeBox({ x: 0.6, y: 0.3 }, { x: 0.2, y: 0.5 })
    for (const box of [normalizeBox(a, b), normalizeBox(b, a), flipped]) {
      expect(box?.x).toBeCloseTo(0.2)
      expect(box?.y).toBeCloseTo(0.3)
      expect(box?.w).toBeCloseTo(0.4)
      expect(box?.h).toBeCloseTo(0.2)
    }
  })

  it('clamps out-of-bounds coordinates into [0, 1]', () => {
    expect(normalizeBox({ x: -0.5, y: 0.5 }, { x: 0.5, y: 1.5 })).toEqual({
      x: 0,
      y: 0.5,
      w: 0.5,
      h: 0.5,
    })
  })

  it('ignores tiny accidental clicks smaller than MIN_BOX', () => {
    expect(normalizeBox({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 })).toBeNull()
    expect(normalizeBox({ x: 0.1, y: 0.1 }, { x: 0.1 + MIN_BOX / 2, y: 0.9 })).toBeNull()
  })
})

describe('pointInRect', () => {
  it('normalizes pointer coordinates and handles zero-dimension rects safely', () => {
    const rect = { left: 100, top: 50, width: 400, height: 200 }
    expect(pointInRect(rect, 300, 150)).toEqual({ x: 0.5, y: 0.5 })
    expect(pointInRect(rect, 0, 1000)).toEqual({ x: 0, y: 1 })
    expect(pointInRect({ left: 0, top: 0, width: 0, height: 0 }, 10, 10)).toEqual({ x: 0, y: 0 })
  })
})

describe('boxToPixels', () => {
  it('rounds outward so border pixels are always covered', () => {
    const px = boxToPixels({ x: 0.101, y: 0.101, w: 0.2, h: 0.2 }, 100, 100)
    expect(px).toEqual({ x: 10, y: 10, w: 21, h: 21 })
    expect(px.x + px.w).toBeGreaterThanOrEqual(0.301 * 100)
  })
})

describe('countBoxes', () => {
  it('counts boxes across 0-based page keys', () => {
    const box = { x: 0, y: 0, w: 0.5, h: 0.5 }
    expect(countBoxes({})).toBe(0)
    expect(countBoxes({ 0: [box, box], 2: [box] })).toBe(3)
  })
})

describe('boxesMatch', () => {
  const base: Box = { x: 0.2, y: 0.3, w: 0.4, h: 0.1 }

  it('matches identical boxes and boxes within default tolerance', () => {
    expect(boxesMatch(base, { ...base })).toBe(true)
    expect(
      boxesMatch(base, {
        x: base.x + BOX_MATCH_TOLERANCE * 0.5,
        y: base.y - BOX_MATCH_TOLERANCE * 0.5,
        w: base.w + BOX_MATCH_TOLERANCE * 0.5,
        h: base.h - BOX_MATCH_TOLERANCE * 0.5,
      }),
    ).toBe(true)
  })

  it('rejects boxes outside tolerance and respects custom tolerance', () => {
    const shifted = { ...base, x: base.x + BOX_MATCH_TOLERANCE * 2 }
    expect(boxesMatch(base, shifted)).toBe(false)
    expect(boxesMatch(base, shifted, BOX_MATCH_TOLERANCE * 3)).toBe(true)
    expect(boxesMatch(base, { ...base, h: base.h + 0.01 })).toBe(false)
  })
})

describe('boxCovers', () => {
  const outer: Box = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }

  it('returns true when outer strictly or identically covers inner (with tolerance)', () => {
    expect(boxCovers(outer, { x: 0.2, y: 0.2, w: 0.2, h: 0.2 })).toBe(true)
    expect(boxCovers(outer, { ...outer })).toBe(true)
    expect(
      boxCovers(outer, {
        x: outer.x - BOX_MATCH_TOLERANCE * 0.5,
        y: outer.y - BOX_MATCH_TOLERANCE * 0.5,
        w: outer.w + BOX_MATCH_TOLERANCE * 0.5,
        h: outer.h + BOX_MATCH_TOLERANCE * 0.5,
      }),
    ).toBe(true)
  })

  it('returns false when inner extends beyond any edge past tolerance', () => {
    expect(boxCovers(outer, { x: 0.05, y: 0.2, w: 0.2, h: 0.2 })).toBe(false)
    expect(boxCovers(outer, { x: 0.2, y: 0.05, w: 0.2, h: 0.2 })).toBe(false)
    expect(boxCovers(outer, { x: 0.2, y: 0.2, w: 0.5, h: 0.2 })).toBe(false)
    expect(boxCovers(outer, { x: 0.2, y: 0.2, w: 0.2, h: 0.5 })).toBe(false)
    expect(boxCovers(outer, { x: 0.09, y: 0.1, w: 0.5, h: 0.5 }, 0.02)).toBe(true)
  })
})

describe('hitTestBox', () => {
  const bottom: Box = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }
  const top: Box = { x: 0.3, y: 0.3, w: 0.4, h: 0.4 }

  it('returns the top-most overlapping box index and uses inclusive bounds', () => {
    expect(hitTestBox([bottom, top], { x: 0.4, y: 0.4 })).toBe(1)
    expect(hitTestBox([bottom, top], { x: 0.15, y: 0.15 })).toBe(0)
    expect(hitTestBox([bottom, top], { x: 0.1, y: 0.1 })).toBe(0)
    expect(hitTestBox([bottom, top], { x: 0.7, y: 0.7 })).toBe(1)
  })

  it('returns null when no box contains the point or list is empty', () => {
    expect(hitTestBox([], { x: 0.5, y: 0.5 })).toBeNull()
    expect(hitTestBox([bottom, top], { x: 0.05, y: 0.05 })).toBeNull()
    expect(hitTestBox([bottom, top], { x: 0.8, y: 0.8 })).toBeNull()
  })
})

describe('createDefaultBox', () => {
  it('staggers across 5 steps and wraps back to the initial position', () => {
    const first = createDefaultBox(0)
    expect(first).toEqual({ x: 0.3, y: 0.44, w: 0.4, h: 0.12 })

    const second = createDefaultBox(1)
    expect(second.x).toBeCloseTo(0.33)
    expect(second.y).toBeCloseTo(0.47)
    expect(second.w).toBe(0.4)
    expect(second.h).toBe(0.12)

    const fifth = createDefaultBox(4)
    expect(fifth.x).toBeCloseTo(0.42)
    expect(fifth.y).toBeCloseTo(0.56)

    expect(createDefaultBox(5)).toEqual(first)
  })
})

describe('moveBox', () => {
  const box: Box = { x: 0.2, y: 0.3, w: 0.4, h: 0.2 }

  it('translates within bounds and preserves width and height', () => {
    const moved = moveBox(box, 0.1, -0.1)
    expect(moved.x).toBeCloseTo(0.3)
    expect(moved.y).toBeCloseTo(0.2)
    expect(moved.w).toBe(0.4)
    expect(moved.h).toBe(0.2)
  })

  it('clamps to [0, 1 - w] and [0, 1 - h]', () => {
    expect(moveBox(box, -1, -1)).toEqual({ x: 0, y: 0, w: 0.4, h: 0.2 })
    const maxMoved = moveBox(box, 1, 1)
    expect(maxMoved.x).toBeCloseTo(0.6)
    expect(maxMoved.y).toBeCloseTo(0.8)
    expect(maxMoved.w).toBe(0.4)
    expect(maxMoved.h).toBe(0.2)
  })
})

describe('resizeBox', () => {
  const box: Box = { x: 0.2, y: 0.3, w: 0.4, h: 0.2 }

  it('resizes within bounds and preserves origin', () => {
    const resized = resizeBox(box, 0.1, -0.05)
    expect(resized.x).toBe(0.2)
    expect(resized.y).toBe(0.3)
    expect(resized.w).toBeCloseTo(0.5)
    expect(resized.h).toBeCloseTo(0.15)
  })

  it('clamps to [MIN_BOX, 1 - x] and [MIN_BOX, 1 - y]', () => {
    expect(resizeBox(box, -1, -1)).toEqual({ x: 0.2, y: 0.3, w: MIN_BOX, h: MIN_BOX })
    const maxResized = resizeBox(box, 1, 1)
    expect(maxResized.x).toBe(0.2)
    expect(maxResized.y).toBe(0.3)
    expect(maxResized.w).toBeCloseTo(0.8)
    expect(maxResized.h).toBeCloseTo(0.7)
  })
})

describe('repeatBoxOnPages', () => {
  const box: Box = { x: 0.1, y: 0.2, w: 0.3, h: 0.1 }

  it('adds the box to pages missing a matching box without mutating input', () => {
    const initial: Redactions = { 0: [{ ...box }] }
    const result = repeatBoxOnPages(initial, box, 3)

    expect(result.changed).toBe(true)
    expect(result.redactions[0]).toHaveLength(1)
    expect(result.redactions[1]).toEqual([box])
    expect(result.redactions[2]).toEqual([box])
    expect(initial[1]).toBeUndefined()
  })

  it('reports changed=false when every page already has a matching box within tolerance', () => {
    const nearBox: Box = { ...box, x: box.x + BOX_MATCH_TOLERANCE * 0.5 }
    const initial: Redactions = { 0: [box], 1: [nearBox] }
    const result = repeatBoxOnPages(initial, box, 2)

    expect(result.changed).toBe(false)
    expect(result.redactions[0]).toHaveLength(1)
    expect(result.redactions[1]).toHaveLength(1)
  })
})

describe('filterUnboxedMatches', () => {
  const matchA: PdfTextMatch = {
    page: 0,
    text: 'secret',
    box: { x: 0.2, y: 0.2, w: 0.1, h: 0.05 },
  }
  const matchB: PdfTextMatch = {
    page: 0,
    text: 'secret',
    box: { x: 0.5, y: 0.5, w: 0.1, h: 0.05 },
  }
  const matchC: PdfTextMatch = {
    page: 1,
    text: 'secret',
    box: { x: 0.2, y: 0.2, w: 0.1, h: 0.05 },
  }

  it('excludes matches that are matched or covered on the same page', () => {
    const redactions: Redactions = {
      0: [{ x: 0.15, y: 0.15, w: 0.2, h: 0.2 }], // covers matchA
      1: [{ ...matchC.box }], // matches matchC
    }
    expect(filterUnboxedMatches([matchA, matchB, matchC], redactions)).toEqual([matchB])
  })
})

describe('applySearchMatches', () => {
  const match1: PdfTextMatch = {
    page: 0,
    text: 'foo',
    box: { x: 0.1, y: 0.1, w: 0.2, h: 0.05 },
  }
  const duplicateOf1: PdfTextMatch = {
    page: 0,
    text: 'foo',
    box: { x: 0.1 + BOX_MATCH_TOLERANCE * 0.5, y: 0.1, w: 0.2, h: 0.05 },
  }
  const coveredBy1: PdfTextMatch = {
    page: 0,
    text: 'fo',
    box: { x: 0.12, y: 0.11, w: 0.05, h: 0.03 },
  }
  const match2: PdfTextMatch = {
    page: 1,
    text: 'foo',
    box: { x: 0.3, y: 0.4, w: 0.2, h: 0.05 },
  }

  it('adds unboxed matches, deduplicates within the batch, and does not mutate input', () => {
    const initial: Redactions = {}
    const { redactions, addedCount } = applySearchMatches(initial, [
      match1,
      duplicateOf1,
      coveredBy1,
      match2,
    ])

    expect(addedCount).toBe(2)
    expect(redactions[0]).toEqual([match1.box])
    expect(redactions[1]).toEqual([match2.box])
    expect(initial).toEqual({})
  })

  it('skips matches already covered by existing redactions', () => {
    const initial: Redactions = { 0: [{ x: 0.05, y: 0.05, w: 0.3, h: 0.2 }] }
    const { redactions, addedCount } = applySearchMatches(initial, [match1, match2])

    expect(addedCount).toBe(1)
    expect(redactions[0]).toHaveLength(1)
    expect(redactions[1]).toEqual([match2.box])
  })
})

describe('findChangedPages', () => {
  const b1: Box = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }
  const b2: Box = { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }

  it('returns empty array when all pages match', () => {
    const prev: Redactions = { 0: [b1], 2: [] }
    const next: Redactions = { 0: [{ ...b1 }] }
    expect(findChangedPages(prev, next, 3)).toEqual([])
  })

  it('detects length changes and coordinate edits across pages', () => {
    const prev: Redactions = { 0: [b1], 1: [b1], 2: [b1, b2] }
    const next: Redactions = {
      0: [b1],
      1: [{ ...b1, x: 0.15 }],
      2: [b1],
    }
    expect(findChangedPages(prev, next, 3)).toEqual([1, 2])
  })
})
