import { describe, expect, it } from 'vitest'
import { MIN_BOX } from './types.js'
import { boxToPixels, countBoxes, normalizeBox, pointInRect } from './redact.js'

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
