import { describe, expect, it, vi } from 'vitest'
import { MAX_WATERMARK_LENGTH, drawWatermark, normalizeWatermark } from './watermark.js'

function createMockContext(options: { withMeasureText?: boolean } = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = []
  const ctx = {
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    save: vi.fn(() => {
      calls.push({ method: 'save', args: [] })
    }),
    restore: vi.fn(() => {
      calls.push({ method: 'restore', args: [] })
    }),
    translate: vi.fn((x: number, y: number) => {
      calls.push({ method: 'translate', args: [x, y] })
    }),
    rotate: vi.fn((angle: number) => {
      calls.push({ method: 'rotate', args: [angle] })
    }),
    strokeText: vi.fn((text: string, x: number, y: number) => {
      calls.push({ method: 'strokeText', args: [text, x, y] })
    }),
    fillText: vi.fn((text: string, x: number, y: number) => {
      calls.push({ method: 'fillText', args: [text, x, y] })
    }),
    ...(options.withMeasureText !== false
      ? {
          measureText: vi.fn((text: string) => ({ width: text.length * 10 })),
        }
      : {}),
  }

  return { ctx: ctx as unknown as CanvasRenderingContext2D, raw: ctx, calls }
}

describe('normalizeWatermark', () => {
  it('returns empty string for undefined, empty, or whitespace-only input', () => {
    expect(normalizeWatermark()).toBe('')
    expect(normalizeWatermark('')).toBe('')
    expect(normalizeWatermark('   \n\t\r\n  ')).toBe('')
  })

  it('trims and collapses newlines, tabs, and repeated spaces into single spaces', () => {
    expect(normalizeWatermark('  CONFIDENTIAL\n\tDO NOT   SHARE \r\n ')).toBe(
      'CONFIDENTIAL DO NOT SHARE',
    )
  })

  it('caps output at MAX_WATERMARK_LENGTH (120) characters', () => {
    expect(MAX_WATERMARK_LENGTH).toBe(120)
    const long = 'A'.repeat(150)
    const normalized = normalizeWatermark(long)
    expect(normalized).toHaveLength(120)
    expect(normalized).toBe('A'.repeat(120))
  })

  it('trims any trailing space created at the 120-char slice boundary', () => {
    const withSpaceAtBoundary = `${'A'.repeat(119)} ${'B'.repeat(10)}`
    const normalized = normalizeWatermark(withSpaceAtBoundary)
    expect(normalized).toBe('A'.repeat(119))
  })
})

describe('drawWatermark', () => {
  it('is a no-op when normalized text is empty or canvas dimensions are non-positive', () => {
    const mock = createMockContext()
    drawWatermark(mock.ctx, 800, 600, undefined)
    drawWatermark(mock.ctx, 800, 600, '   \n\t ')
    drawWatermark(mock.ctx, 0, 600, 'CONFIDENTIAL')
    drawWatermark(mock.ctx, 800, 0, 'CONFIDENTIAL')

    expect(mock.calls).toEqual([])
    expect(mock.raw.save).not.toHaveBeenCalled()
    expect(mock.raw.fillText).not.toHaveBeenCalled()
    expect(mock.raw.strokeText).not.toHaveBeenCalled()
  })

  it('saves/restores context, rotates -30deg around center, sets styling, and tiles normalized text', () => {
    const mock = createMockContext()
    drawWatermark(mock.ctx, 1000, 800, '  Shared\nwith\tAcme  ')

    expect(mock.raw.save).toHaveBeenCalledTimes(1)
    expect(mock.raw.restore).toHaveBeenCalledTimes(1)
    expect(mock.calls[0]).toEqual({ method: 'save', args: [] })
    expect(mock.calls[mock.calls.length - 1]).toEqual({ method: 'restore', args: [] })

    expect(mock.raw.font).toBe('28px sans-serif')
    expect(mock.raw.textAlign).toBe('center')
    expect(mock.raw.textBaseline).toBe('middle')
    expect(mock.raw.fillStyle).toBe('rgba(68, 64, 60, 0.22)')
    expect(mock.raw.strokeStyle).toBe('rgba(255, 255, 255, 0.18)')

    expect(mock.raw.translate).toHaveBeenCalledWith(500, 400)
    expect(mock.raw.rotate).toHaveBeenCalledWith((-30 * Math.PI) / 180)

    const strokeCount = mock.raw.strokeText.mock.calls.length
    const fillCount = mock.raw.fillText.mock.calls.length
    expect(strokeCount).toBeGreaterThan(4)
    expect(fillCount).toBe(strokeCount)
    for (const call of mock.raw.fillText.mock.calls) {
      expect(call[0]).toBe('Shared with Acme')
    }
    for (const call of mock.raw.strokeText.mock.calls) {
      expect(call[0]).toBe('Shared with Acme')
    }
  })

  it('enforces a minimum font size of 18px on small canvases and works without measureText', () => {
    const mock = createMockContext({ withMeasureText: false })
    drawWatermark(mock.ctx, 200, 150, 'DRAFT')

    expect(mock.raw.font).toBe('18px sans-serif')
    expect(mock.raw.fillText.mock.calls.length).toBeGreaterThan(1)
    expect(mock.raw.restore).toHaveBeenCalledTimes(1)
  })

  it('still restores context if drawing throws', () => {
    const mock = createMockContext()
    mock.raw.fillText.mockImplementationOnce(() => {
      throw new Error('canvas failure')
    })

    expect(() => drawWatermark(mock.ctx, 800, 600, 'CONFIDENTIAL')).toThrow('canvas failure')
    expect(mock.raw.save).toHaveBeenCalledTimes(1)
    expect(mock.raw.restore).toHaveBeenCalledTimes(1)
  })
})
