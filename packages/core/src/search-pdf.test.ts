import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_SEARCH_MATCHES, MAX_SEARCH_QUERY_LENGTH, MIN_BOX } from './types.js'
import { openPdf } from './render-pdf.js'
import {
  extractPageTextRuns,
  findMatchesInPageRuns,
  multiplyTransform,
  type RawTextItem,
} from './search-pdf.js'

const { loadPdfjsMock } = vi.hoisted(() => ({
  loadPdfjsMock: {
    override: null as null | (() => Promise<unknown>),
  },
}))

vi.mock('./pdfjs-loader.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./pdfjs-loader.js')>()
  return {
    ...actual,
    loadPdfjs: async (options?: Parameters<typeof actual.loadPdfjs>[0]) => {
      if (loadPdfjsMock.override) {
        return (await loadPdfjsMock.override()) as Awaited<ReturnType<typeof actual.loadPdfjs>>
      }
      return actual.loadPdfjs(options)
    },
  }
})

afterEach(() => {
  loadPdfjsMock.override = null
})

const STANDARD_VIEWPORT = {
  width: 600,
  height: 800,
  transform: [1, 0, 0, -1, 0, 800],
}

describe('multiplyTransform', () => {
  it('multiplies two 2D affine matrices matching pdf.js Util.transform', () => {
    const vp = [1, 0, 0, -1, -50, 700]
    const item = [12, 0, 0, 12, 100, 600]
    expect(multiplyTransform(vp, item)).toEqual([12, 0, 0, -12, 50, 100])
  })
})

describe('extractPageTextRuns & findMatchesInPageRuns', () => {
  it('returns [] for queries shorter than MIN_SEARCH_QUERY_LENGTH (2 chars)', () => {
    const runs = extractPageTextRuns(
      [{ str: 'Hello World', transform: [12, 0, 0, 12, 60, 700], width: 100, height: 12 }],
      STANDARD_VIEWPORT,
    )
    expect(findMatchesInPageRuns(0, runs, '')).toEqual([])
    expect(findMatchesInPageRuns(0, runs, 'a')).toEqual([])
    expect(findMatchesInPageRuns(0, runs, '   x   ')).toEqual([])
  })

  it('matches case-insensitively and interpolates substring bounds inside a long line', () => {
    const line = 'Account Number: 4491-8820-3917 | Tax ID: 99-1234567'
    const query = '4491-8820-3917'
    const startIdx = line.indexOf(query)
    const endIdx = startIdx + query.length

    // Baseline at PDF (60, 700) => viewport (60, 100), width 306pt across 51 chars (6pt/char)
    const runs = extractPageTextRuns(
      [{ str: line, transform: [12, 0, 0, 12, 60, 700], width: 306, height: 12 }],
      STANDARD_VIEWPORT,
    )

    const matches = findMatchesInPageRuns(2, runs, '  4491-8820-3917  ')
    expect(matches).toHaveLength(1)
    const m = matches[0]!
    expect(m.page).toBe(2)
    expect(m.text).toBe('4491-8820-3917')

    const expectedX1 = (60 + 306 * (startIdx / line.length)) / 600 - 0.004
    const expectedX2 = (60 + 306 * (endIdx / line.length)) / 600 + 0.004
    const expectedY1 = (100 - 12 * 0.88) / 800 - 0.003
    const expectedY2 = (100 + 12 * 0.24) / 800 + 0.003

    expect(m.box.x).toBeCloseTo(expectedX1, 5)
    expect(m.box.w).toBeCloseTo(expectedX2 - expectedX1, 5)
    expect(m.box.y).toBeCloseTo(expectedY1, 5)
    expect(m.box.h).toBeCloseTo(expectedY2 - expectedY1, 5)

    // Case-insensitive match preserves original snippet casing
    const ci = findMatchesInPageRuns(0, runs, 'tax id')
    expect(ci).toHaveLength(1)
    expect(ci[0]!.text).toBe('Tax ID')
  })

  it('finds all non-overlapping matches within a run', () => {
    const runs = extractPageTextRuns(
      [{ str: 'aaaabaaaa', transform: [10, 0, 0, 10, 50, 700], width: 90, height: 10 }],
      STANDARD_VIEWPORT,
    )
    const matches = findMatchesInPageRuns(0, runs, 'aa')
    expect(matches).toHaveLength(4)
  })

  it('supports matches spanning adjacent items on the same line (contiguous and gapped)', () => {
    const items: RawTextItem[] = [
      // Contiguous split word/number: "4491-" + "8820"
      { str: '4491-', transform: [12, 0, 0, 12, 60, 700], width: 30, height: 12 },
      { str: '8820', transform: [12, 0, 0, 12, 90, 700], width: 24, height: 12 },
      // Gap between "John" (ends at 180) and "Doe" (starts at 190) -> synthetic space
      { str: 'John', transform: [12, 0, 0, 12, 150, 700], width: 30, height: 12 },
      { str: 'Doe', transform: [12, 0, 0, 12, 190, 700], width: 24, height: 12, hasEOL: false },
      // Empty pdf.js EOL marker item between lines
      { str: '', transform: [12, 0, 0, 12, 214, 700], width: 0, height: 12, hasEOL: true },
      { str: 'EndLine', transform: [12, 0, 0, 12, 60, 680], width: 50, height: 12 },
    ]
    const runs = extractPageTextRuns(items, STANDARD_VIEWPORT)

    const splitNum = findMatchesInPageRuns(0, runs, '4491-8820')
    expect(splitNum).toHaveLength(1)
    expect(splitNum[0]!.text).toBe('4491-8820')
    expect(splitNum[0]!.box.x).toBeCloseTo(60 / 600 - 0.004, 5)
    expect(splitNum[0]!.box.x + splitNum[0]!.box.w).toBeCloseTo(114 / 600 + 0.004, 5)

    const gappedName = findMatchesInPageRuns(0, runs, 'john doe')
    expect(gappedName).toHaveLength(1)
    expect(gappedName[0]!.text).toBe('John Doe')
    expect(gappedName[0]!.box.x).toBeCloseTo(150 / 600 - 0.004, 5)
    expect(gappedName[0]!.box.x + gappedName[0]!.box.w).toBeCloseTo(214 / 600 + 0.004, 5)

    // Empty EOL item prevented "Doe" and "EndLine" from fusing into "DoeEndLine"
    expect(findMatchesInPageRuns(0, runs, 'DoeEndLine')).toEqual([])
    expect(findMatchesInPageRuns(0, runs, 'Doe EndLine')).toHaveLength(1)
  })

  it('handles CropBox offsets and 90-degree rotated viewport transforms accurately', () => {
    // CropBox [50, 100, 450, 700] => width 400, height 600, transform [1, 0, 0, -1, -50, 700]
    const croppedViewport = {
      width: 400,
      height: 600,
      transform: [1, 0, 0, -1, -50, 700],
    }
    const croppedRuns = extractPageTextRuns(
      [{ str: 'CroppedMatch', transform: [10, 0, 0, 10, 150, 600], width: 80, height: 10 }],
      croppedViewport,
    )
    const croppedMatches = findMatchesInPageRuns(0, croppedRuns, 'CroppedMatch')
    expect(croppedMatches).toHaveLength(1)
    // Viewport x = 150 - 50 = 100 => 100/400 = 0.25; y = 700 - 600 = 100 => 100/600
    expect(croppedMatches[0]!.box.x).toBeCloseTo(0.25 - 0.004, 5)
    expect(croppedMatches[0]!.box.y).toBeCloseTo((100 - 10 * 0.88) / 600 - 0.003, 5)

    // 90-degree rotated page: 600x800 PDF rotated to 800x600 viewport
    const rotatedViewport = {
      width: 800,
      height: 600,
      transform: [0, -1, 1, 0, 0, 600],
    }
    const rotatedRuns = extractPageTextRuns(
      [{ str: 'Rotated', transform: [12, 0, 0, 12, 100, 200], width: 60, height: 12 }],
      rotatedViewport,
    )
    const rotatedMatches = findMatchesInPageRuns(0, rotatedRuns, 'Rotated')
    expect(rotatedMatches).toHaveLength(1)
    const rb = rotatedMatches[0]!.box
    // Baseline runs upward from (200, 500) to (200, 440); ascenders extend +x to 210.56, descenders -x to 197.12
    expect(rb.x).toBeCloseTo((200 - 12 * 0.24) / 800 - 0.004, 5)
    expect(rb.y).toBeCloseTo(440 / 600 - 0.003, 5)
    expect(rb.w).toBeCloseTo((12 * (0.88 + 0.24)) / 800 + 0.008, 5)
    expect(rb.h).toBeCloseTo(60 / 600 + 0.006, 5)
  })

  it('clamps boxes to [0, 1], enforces MIN_BOX, and caps query length & match counts', () => {
    // Text placed right at top-left edge (0, 0) with tiny width/height
    const edgeRuns = extractPageTextRuns(
      [{ str: 'EdgeWord', transform: [2, 0, 0, 2, -5, 805], width: 2, height: 2 }],
      STANDARD_VIEWPORT,
    )
    const edgeMatches = findMatchesInPageRuns(0, edgeRuns, 'EdgeWord')
    expect(edgeMatches).toHaveLength(1)
    const eb = edgeMatches[0]!.box
    expect(eb.x).toBeGreaterThanOrEqual(0)
    expect(eb.y).toBeGreaterThanOrEqual(0)
    expect(eb.x + eb.w).toBeLessThanOrEqual(1)
    expect(eb.y + eb.h).toBeLessThanOrEqual(1)
    expect(eb.w).toBeGreaterThanOrEqual(MIN_BOX)
    expect(eb.h).toBeGreaterThanOrEqual(MIN_BOX)

    // Query capped at MAX_SEARCH_QUERY_LENGTH (120)
    const longPrefix = 'A'.repeat(120)
    const longRuns = extractPageTextRuns(
      [{ str: `${longPrefix}EXTRA`, transform: [12, 0, 0, 12, 50, 700], width: 500, height: 12 }],
      STANDARD_VIEWPORT,
    )
    const cappedQueryMatches = findMatchesInPageRuns(0, longRuns, `${longPrefix}ZZZZZ`)
    expect(cappedQueryMatches).toHaveLength(1)
    expect(cappedQueryMatches[0]!.text).toHaveLength(MAX_SEARCH_QUERY_LENGTH)

    // Match count capped at MAX_SEARCH_MATCHES (200) and custom maxMatches
    const manyRuns = extractPageTextRuns(
      [
        {
          str: Array.from({ length: 250 }, () => 'token').join(' '),
          transform: [10, 0, 0, 10, 10, 700],
          width: 580,
          height: 10,
        },
      ],
      STANDARD_VIEWPORT,
    )
    expect(findMatchesInPageRuns(0, manyRuns, 'token')).toHaveLength(MAX_SEARCH_MATCHES)
    expect(findMatchesInPageRuns(0, manyRuns, 'token', 7)).toHaveLength(7)
  })
})

describe('PdfHandle.searchText', () => {
  it('lazily extracts & caches text runs per page, cleans up pages, and caps total matches', async () => {
    const getTextContentSpy = vi.fn(async (pageNum: number) => ({
      items: [
        {
          str: pageNum === 1 ? 'Alpha Beta Alpha' : 'Alpha Gamma',
          transform: [12, 0, 0, 12, 50, 700],
          width: 150,
          height: 12,
          dir: 'ltr',
          fontName: 'g_d0_f1',
          hasEOL: false,
        },
        // Non-text marked content entry should be ignored cleanly
        { type: 'beginMarkedContent', id: 'p1' },
      ],
      styles: {},
      lang: null,
    }))
    const cleanupSpy = vi.fn()
    const getPageSpy = vi.fn(async (pageNum: number) => ({
      getViewport: ({ scale }: { scale: number }) => ({
        width: 600 * scale,
        height: 800 * scale,
        transform: [scale, 0, 0, -scale, 0, 800 * scale],
      }),
      getTextContent: () => getTextContentSpy(pageNum),
      cleanup: cleanupSpy,
    }))

    loadPdfjsMock.override = async () => ({
      AnnotationMode: { ENABLE: 1 },
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 2,
          getPage: getPageSpy,
        }),
        destroy: async () => undefined,
      }),
    })

    const handle = await openPdf(new Uint8Array([0x25, 0x50, 0x44, 0x46]))
    try {
      // Short query (< 2 chars) short-circuits without touching pdf.js pages
      expect(await handle.searchText('a')).toEqual([])
      expect(getPageSpy).not.toHaveBeenCalled()

      // First search extracts pages 1 & 2 once and cleans up each page
      const first = await handle.searchText('alpha')
      expect(first.map((m) => [m.page, m.text])).toEqual([
        [0, 'Alpha'],
        [0, 'Alpha'],
        [1, 'Alpha'],
      ])
      expect(getPageSpy).toHaveBeenCalledTimes(2)
      expect(getTextContentSpy).toHaveBeenCalledTimes(2)
      expect(cleanupSpy).toHaveBeenCalledTimes(2)

      // Subsequent keystrokes use cached runs with zero extra pdf.js extractions
      const second = await handle.searchText('gamma')
      expect(second).toHaveLength(1)
      expect(second[0]!.page).toBe(1)
      expect(getPageSpy).toHaveBeenCalledTimes(2)
      expect(getTextContentSpy).toHaveBeenCalledTimes(2)
    } finally {
      await handle.destroy()
    }
  })
})
