import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  CopyPlus,
  Download,
  Eraser,
  ExternalLink,
  EyeOff,
  FileCheck2,
  Hand,
  Layers,
  Loader2,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  SquareDashed,
  Trash2,
  Undo2,
  ZoomIn,
} from 'lucide-react'
import { VAULT_URL } from '~/components/ProFeedback'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardHeader } from '~/components/ui/card'
import { useI18n } from '~/i18n/context'
import { cn } from '~/lib/utils'
import {
  MAX_WATERMARK_LENGTH,
  countBoxes,
  isImageMime,
  normalizeBox,
  normalizeWatermark,
  openPdf,
  pointInRect,
  type Box,
  type PdfContentRisk,
  type PdfHandle,
  type ProcessFileOutput,
  type Redactions,
  type SupportedMime,
} from '@zeroredact/core'

const PREVIEW_MAX_SIDE = 1100
/** Pointer travel (CSS px) below which a press counts as a click, not a new box. */
const CLICK_SLOP_PX = 6
const REPEAT_BOX_TOLERANCE = 1e-4

function boxesMatch(a: Box, b: Box): boolean {
  return (
    Math.abs(a.x - b.x) <= REPEAT_BOX_TOLERANCE &&
    Math.abs(a.y - b.y) <= REPEAT_BOX_TOLERANCE &&
    Math.abs(a.w - b.w) <= REPEAT_BOX_TOLERANCE &&
    Math.abs(a.h - b.h) <= REPEAT_BOX_TOLERANCE
  )
}

type ZoomSetting = 'fit' | 100 | 150 | 200
type Point = { x: number; y: number }
type Tool = 'draw' | 'move'
const CORNERS = ['nw', 'ne', 'sw', 'se'] as const
type Corner = (typeof CORNERS)[number]
type Resize = {
  idx: number
  original: Box
  draft: Box
  /** The opposite corner, which stays put. */
  anchor: Point
  /** Pointer offset from the dragged corner at press time, so the box doesn't jump. */
  grab: Point
}
type MoveDrag = {
  idx: number
  original: Box
  draft: Box
  /** Pointer offset from the box's top-left corner in normalized [0..1] coordinates. */
  offset: Point
}

export interface RedactWorkspaceProps {
  file: File
  bytes: Uint8Array
  mime: SupportedMime
  pageCount: number
  pdfHandle?: PdfHandle | null
  hasTextLayer?: boolean
  pdfContentRisks?: PdfContentRisk[]
  flattenPdf: boolean
  onFlattenPdfChange: (flatten: boolean) => void
  watermark: string
  onWatermarkChange: (watermark: string) => void
  redactions: Redactions
  onRedactionsChange: (next: Redactions) => void
  anonymousFileName: boolean
  onAnonymousFileNameChange: (anonymous: boolean) => void
  customOutputStem: string
  onCustomOutputStemChange: (stem: string) => void
  effectiveDownloadFileName: string
  processing: boolean
  exportProgress: { current: number; total: number } | null
  processedOutput: ProcessFileOutput | null
  downloadUrl: string | null
  staleOutput: boolean
  onScrubAndVerify: () => void
  onResetFile: () => void
}

export function RedactWorkspace({
  file,
  bytes,
  mime,
  pageCount,
  pdfHandle,
  hasTextLayer,
  pdfContentRisks = [],
  flattenPdf,
  onFlattenPdfChange,
  watermark,
  onWatermarkChange,
  redactions,
  onRedactionsChange,
  anonymousFileName,
  onAnonymousFileNameChange,
  customOutputStem,
  onCustomOutputStemChange,
  effectiveDownloadFileName,
  processing,
  exportProgress,
  processedOutput,
  downloadUrl,
  staleOutput,
  onScrubAndVerify,
  onResetFile,
}: RedactWorkspaceProps) {
  const { m } = useI18n()
  const isPdf = !isImageMime(mime)
  const flattenReason = pdfContentRisks.find((r) => r.requiresFlatten)?.code
  const requiresFlatten = flattenReason !== undefined
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const pdfRef = useRef<PdfHandle | null>(null)

  const [renderStatus, setRenderStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [pageRenderError, setPageRenderError] = useState(false)
  const [page, setPage] = useState(0)
  const [zoom, setZoom] = useState<ZoomSetting>('fit')
  const [selectedBoxIdx, setSelectedBoxIdx] = useState<number | null>(null)
  const [drag, setDrag] = useState<{ start: Point; current: Point; origin: Point } | null>(null)
  const [resize, setResize] = useState<Resize | null>(null)
  const [moveDrag, setMoveDrag] = useState<MoveDrag | null>(null)
  const [tool, setTool] = useState<Tool>('draw')
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [panning, setPanning] = useState(false)
  const [copiedOutput, setCopiedOutput] = useState<ProcessFileOutput | null>(null)
  const [copyingImage, setCopyingImage] = useState(false)
  const copyTimerRef = useRef<number | null>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const hoveringRef = useRef(false)
  const panRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const zoomAnchorRef = useRef<Point | null>(null)
  const panMode = tool === 'move' || spaceHeld
  const [history, setHistory] = useState<Redactions[]>([])
  const [canvasAspect, setCanvasAspect] = useState<{ width: number; height: number } | null>(null)

  const copiedImage = processedOutput !== null && copiedOutput === processedOutput && !staleOutput

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const commitRedactions = useCallback(
    (next: Redactions) => {
      setHistory((prev) => [...prev.slice(-39), redactions])
      onRedactionsChange(next)
    },
    [onRedactionsChange, redactions],
  )

  const goToPage = useCallback((nextPage: number) => {
    setPage(nextPage)
    setPageRenderError(false)
    setMoveDrag(null)
    setResize(null)
    setSelectedBoxIdx(null)
  }, [])

  // History spans all pages, so move to the page being changed: a box must never disappear
  // unseen from a page the user believes is redacted.
  const handleUndo = useCallback(() => {
    const previous = history[history.length - 1]
    if (!previous) return
    setMoveDrag(null)
    setResize(null)
    const changed = Array.from({ length: pageCount }, (_, i) => i).filter(
      (i) => JSON.stringify(redactions[i] ?? []) !== JSON.stringify(previous[i] ?? []),
    )
    if (changed.length > 0 && !changed.includes(page)) {
      goToPage(changed[0]!)
    } else {
      setSelectedBoxIdx(null)
    }
    setHistory(history.slice(0, -1))
    onRedactionsChange(previous)
  }, [goToPage, history, onRedactionsChange, page, pageCount, redactions])

  // Open PDF handle OR decode single photo once directly onto the preview canvas, immediately
  // closing the full-resolution ImageBitmap so large photos never stay resident in RAM.
  useEffect(() => {
    let cancelled = false
    const initialCanvasEl = canvasRef.current
    let ownedHandle: PdfHandle | null = null

    void (async () => {
      try {
        if (isPdf) {
          if (pdfHandle) {
            pdfRef.current = pdfHandle
            setRenderStatus('ready')
          } else {
            const handle = await openPdf(bytes)
            if (cancelled) {
              await handle.destroy()
              return
            }
            ownedHandle = handle
            pdfRef.current = handle
            setRenderStatus('ready')
          }
        } else {
          const canvas = canvasRef.current
          if (!canvas) throw new Error('Canvas unavailable')
          const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
          try {
            if (cancelled) return
            const scale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(bitmap.width, bitmap.height))
            const w = Math.max(1, Math.round(bitmap.width * scale))
            const h = Math.max(1, Math.round(bitmap.height * scale))
            canvas.width = w
            canvas.height = h
            const ctx = canvas.getContext('2d')
            if (!ctx) throw new Error('Canvas context unavailable')
            ctx.fillStyle = '#fff'
            ctx.fillRect(0, 0, w, h)
            ctx.drawImage(bitmap, 0, 0, w, h)
            setCanvasAspect({ width: w, height: h })
            setRenderStatus('ready')
          } finally {
            bitmap.close()
          }
        }
      } catch {
        if (!cancelled) setRenderStatus('error')
      }
    })()

    return () => {
      cancelled = true
      pdfRef.current = null
      if (ownedHandle) void ownedHandle.destroy()

      if (initialCanvasEl) {
        initialCanvasEl.width = 0
        initialCanvasEl.height = 0
      }
    }
  }, [bytes, file, isPdf, pdfHandle])

  // Render active 0-based PDF page onto preview canvas when `page` changes.
  useEffect(() => {
    if (!isPdf || renderStatus !== 'ready') return
    const canvas = canvasRef.current
    if (!canvas || !pdfRef.current) return
    let cancelled = false

    void (async () => {
      try {
        const rendered = await pdfRef.current!.renderPage(page, PREVIEW_MAX_SIDE, canvas)
        if (!cancelled) {
          setPageRenderError(false)
          setCanvasAspect({ width: rendered.canvas.width, height: rendered.canvas.height })
        }
      } catch {
        if (!cancelled) setPageRenderError(true)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [isPdf, page, renderStatus])

  const pageBoxes: Box[] = redactions[page] ?? []
  const totalBoxes = countBoxes(redactions)
  const normalizedWatermark = normalizeWatermark(watermark)
  const hasWatermark = normalizedWatermark.length > 0
  const effectiveFlatten =
    isPdf && (totalBoxes > 0 || flattenPdf || requiresFlatten || hasWatermark)
  const selectedBox = selectedBoxIdx !== null ? pageBoxes[selectedBoxIdx] : undefined

  const handleCopyCleanImage = async () => {
    if (!processedOutput || copyingImage) return
    setCopyingImage(true)
    let bitmap: ImageBitmap | null = null
    const canvas = document.createElement('canvas')
    try {
      bitmap = await createImageBitmap(processedOutput.blob)
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(bitmap, 0, 0)
      const pngBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/png'),
      )
      if (!pngBlob) return
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })])
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      setCopiedOutput(processedOutput)
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopiedOutput(null)
      }, 1800)
    } catch {
      // Swallow clipboard permission errors gracefully.
    } finally {
      bitmap?.close()
      canvas.width = 0
      canvas.height = 0
      setCopyingImage(false)
    }
  }

  const repeatBoxOnAllPages = useCallback(() => {
    if (!isPdf || pageCount <= 1 || !selectedBox) return
    const next: Redactions = { ...redactions }
    let changed = false
    for (let p = 0; p < pageCount; p++) {
      const existing = next[p] ?? []
      if (!existing.some((b) => boxesMatch(b, selectedBox))) {
        next[p] = [...existing, { ...selectedBox }]
        changed = true
      }
    }
    if (changed) {
      commitRedactions(next)
    }
  }, [commitRedactions, isPdf, pageCount, redactions, selectedBox])

  const removeBoxAt = useCallback(
    (idx: number) => {
      const current = redactions[page] ?? []
      if (idx < 0 || idx >= current.length) return
      const updated = current.filter((_, i) => i !== idx)
      const next = { ...redactions, [page]: updated }
      commitRedactions(next)
      setMoveDrag(null)
      setResize(null)
      setSelectedBoxIdx(null)
    },
    [commitRedactions, page, redactions],
  )

  // Keyboard shortcuts: Cmd/Ctrl+Z for undo; Delete/Backspace to remove selected box.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      const target = e.target as HTMLElement | null
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return

      // Space only means "move" while the pointer is over the preview, so it still
      // scrolls the page and activates focused buttons everywhere else.
      if (e.code === 'Space' && hoveringRef.current) {
        e.preventDefault()
        ;(document.activeElement as HTMLElement | null)?.blur()
        setSpaceHeld(true)
        return
      }

      if (e.key === 'Escape') {
        setDrag(null)
        setResize(null)
        setMoveDrag(null)
        setSelectedBoxIdx(null)
        return
      }

      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        const key = e.key.toLowerCase()
        if (key === 'd' || key === 'm') {
          setDrag(null)
          setTool(key === 'd' ? 'draw' : 'move')
          return
        }
      }

      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        if (history.length > 0) {
          e.preventDefault()
          handleUndo()
        }
        return
      }

      if ((e.key === 'Backspace' || e.key === 'Delete') && selectedBoxIdx !== null) {
        e.preventDefault()
        removeBoxAt(selectedBoxIdx)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleUndo, history.length, removeBoxAt, selectedBoxIdx])

  useEffect(() => {
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false)
    }
    const onBlur = () => setSpaceHeld(false)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // Keep whatever was in the middle of the preview in the middle after a zoom change.
  const changeZoom = (level: ZoomSetting) => {
    const el = viewportRef.current
    if (el && level !== zoom && el.scrollWidth > 0 && el.scrollHeight > 0) {
      zoomAnchorRef.current = {
        x: (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth,
        y: (el.scrollTop + el.clientHeight / 2) / el.scrollHeight,
      }
    }
    setZoom(level)
  }

  useLayoutEffect(() => {
    const el = viewportRef.current
    const anchor = zoomAnchorRef.current
    zoomAnchorRef.current = null
    if (!el || !anchor) return
    el.scrollLeft = anchor.x * el.scrollWidth - el.clientWidth / 2
    el.scrollTop = anchor.y * el.scrollHeight - el.clientHeight / 2
  }, [zoom])

  const startPan = (e: React.PointerEvent<HTMLDivElement>) => {
    // Fingers scroll and pinch natively (with momentum), so only mouse and pen are panned here.
    if (e.pointerType === 'touch') return
    const middleButton = e.button === 1
    if (!middleButton && !(e.button === 0 && panMode)) return
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    panRef.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop }
    setPanning(true)
  }

  const movePan = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current
    if (!pan) return
    e.currentTarget.scrollLeft = pan.left - (e.clientX - pan.x)
    e.currentTarget.scrollTop = pan.top - (e.clientY - pan.y)
  }

  const endPan = () => {
    panRef.current = null
    setPanning(false)
  }

  const readPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point =>
    pointInRect(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY)

  const finishDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drag) return
    const end = readPoint(e)
    const travelled = Math.max(
      Math.abs(e.clientX - drag.origin.x),
      Math.abs(e.clientY - drag.origin.y),
    )
    const box = travelled < CLICK_SLOP_PX ? null : normalizeBox(drag.start, end)
    setDrag(null)

    if (box) {
      const nextPageBoxes = [...pageBoxes, box]
      commitRedactions({ ...redactions, [page]: nextPageBoxes })
      setSelectedBoxIdx(nextPageBoxes.length - 1)
      return
    }

    // Short click or sliver: hit-test existing boxes from top-most to bottom-most for selection.
    let hitIndex: number | null = null
    for (let i = pageBoxes.length - 1; i >= 0; i--) {
      const b = pageBoxes[i]!
      if (end.x >= b.x && end.x <= b.x + b.w && end.y >= b.y && end.y <= b.y + b.h) {
        hitIndex = i
        break
      }
    }
    setSelectedBoxIdx(hitIndex)
  }

  const dragPreview = drag ? normalizeBox(drag.start, drag.current) : null

  // Ignore a resize or move whose box was deleted or undone mid-drag.
  const liveResize = resize && pageBoxes[resize.idx] === resize.original ? resize : null
  const liveMove =
    !liveResize && moveDrag && pageBoxes[moveDrag.idx] === moveDrag.original ? moveDrag : null
  const displayBoxes = liveResize
    ? pageBoxes.map((b, i) => (i === liveResize.idx ? liveResize.draft : b))
    : liveMove
      ? pageBoxes.map((b, i) => (i === liveMove.idx ? liveMove.draft : b))
      : pageBoxes
  const handleBox =
    selectedBoxIdx !== null && !panMode && !processing ? displayBoxes[selectedBoxIdx] : undefined

  const startMoveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const canvas = canvasRef.current
    if (
      !e.isPrimary ||
      e.button !== 0 ||
      panMode ||
      processing ||
      selectedBoxIdx === null ||
      !canvas
    )
      return
    const original = pageBoxes[selectedBoxIdx]
    if (!original) return
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = pointInRect(canvas.getBoundingClientRect(), e.clientX, e.clientY)
    setMoveDrag({
      idx: selectedBoxIdx,
      original,
      draft: original,
      offset: { x: pt.x - original.x, y: pt.y - original.y },
    })
  }

  const moveMoveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const canvas = canvasRef.current
    if (!moveDrag || !canvas) return
    const pt = pointInRect(canvas.getBoundingClientRect(), e.clientX, e.clientY)
    const maxX = Math.max(0, 1 - moveDrag.original.w)
    const maxY = Math.max(0, 1 - moveDrag.original.h)
    const x = Math.min(maxX, Math.max(0, pt.x - moveDrag.offset.x))
    const y = Math.min(maxY, Math.max(0, pt.y - moveDrag.offset.y))
    setMoveDrag({
      ...moveDrag,
      draft: {
        x,
        y,
        w: moveDrag.original.w,
        h: moveDrag.original.h,
      },
    })
  }

  const finishMoveDrag = () => {
    setMoveDrag(null)
    if (!liveMove) return
    if (liveMove.draft.x === liveMove.original.x && liveMove.draft.y === liveMove.original.y) {
      return
    }
    commitRedactions({ ...redactions, [page]: displayBoxes })
  }

  const startResize = (e: React.PointerEvent<HTMLDivElement>, corner: Corner) => {
    const canvas = canvasRef.current
    if (e.button !== 0 || selectedBoxIdx === null || !canvas) return
    const original = pageBoxes[selectedBoxIdx]
    if (!original) return
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    const west = corner.endsWith('w')
    const north = corner.startsWith('n')
    const rect = canvas.getBoundingClientRect()
    setResize({
      idx: selectedBoxIdx,
      original,
      draft: original,
      anchor: {
        x: west ? original.x + original.w : original.x,
        y: north ? original.y + original.h : original.y,
      },
      grab: {
        x: e.clientX - (rect.left + (west ? original.x : original.x + original.w) * rect.width),
        y: e.clientY - (rect.top + (north ? original.y : original.y + original.h) * rect.height),
      },
    })
  }

  const moveResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const canvas = canvasRef.current
    if (!resize || !canvas) return
    const point = pointInRect(
      canvas.getBoundingClientRect(),
      e.clientX - resize.grab.x,
      e.clientY - resize.grab.y,
    )
    // Too small to be a box: keep the last valid shape.
    const draft = normalizeBox(resize.anchor, point)
    if (draft) setResize({ ...resize, draft })
  }

  const finishResize = () => {
    setResize(null)
    if (!liveResize || liveResize.draft === liveResize.original) return
    commitRedactions({ ...redactions, [page]: displayBoxes })
  }

  const boxStyle = (b: Box) => ({
    left: `${b.x * 100}%`,
    top: `${b.y * 100}%`,
    width: `${b.w * 100}%`,
    height: `${b.h * 100}%`,
  })

  const zoomWidthStyle =
    zoom === 'fit' || !canvasAspect
      ? { maxWidth: '100%' }
      : { width: `${Math.round((canvasAspect.width * zoom) / 100)}px` }

  const outputExt = isPdf ? '.pdf' : '.jpg'

  return (
    <Card className="flex flex-col">
      <CardHeader className="gap-3 border-b border-line pb-4">
        {/* PDF Zero-Box Mode Selector: Flatten Pages vs Metadata Scrub Only */}
        {isPdf && totalBoxes === 0 && (
          <div
            role="group"
            aria-label={m.workspace.strategyGroupAriaLabel}
            className="grid gap-2 sm:grid-cols-2"
          >
            <button
              type="button"
              data-testid="mode-flatten-btn"
              disabled={processing}
              onClick={() => onFlattenPdfChange(true)}
              className={cn(
                'flex cursor-pointer flex-col items-start rounded-lg border p-3 text-left text-xs transition-colors',
                effectiveFlatten
                  ? 'border-ink bg-subtle ring-1 ring-ink/15'
                  : 'border-line bg-surface hover:bg-subtle/60',
              )}
            >
              <span className="flex items-center gap-1.5 font-semibold text-ink">
                <Layers className="h-3.5 w-3.5 text-accent-ink" aria-hidden="true" />
                <span>{m.workspace.flattenCardTitle}</span>
              </span>
              <span className="mt-1 text-[11px] leading-relaxed text-ink-soft">
                {m.workspace.flattenCardDesc}
              </span>
            </button>

            <button
              type="button"
              data-testid="mode-scrub-only-btn"
              disabled={processing || requiresFlatten || hasWatermark}
              onClick={() => onFlattenPdfChange(false)}
              className={cn(
                'flex flex-col items-start rounded-lg border p-3 text-left text-xs transition-colors',
                requiresFlatten || hasWatermark
                  ? 'cursor-not-allowed border-line bg-subtle/40 opacity-60'
                  : 'cursor-pointer',
                !effectiveFlatten && !requiresFlatten && !hasWatermark
                  ? 'border-ink bg-subtle ring-1 ring-ink/15'
                  : 'border-line bg-surface hover:bg-subtle/60',
              )}
            >
              <span className="flex items-center gap-1.5 font-semibold text-ink">
                <Sparkles className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                <span>{m.workspace.scrubOnlyCardTitle}</span>
              </span>
              <span className="mt-1 text-[11px] leading-relaxed text-ink-soft">
                {flattenReason === 'encrypted'
                  ? m.workspace.scrubOnlyUnavailableEncrypted
                  : flattenReason === 'visible_annotations'
                    ? m.workspace.scrubOnlyUnavailableAnnotations
                    : requiresFlatten
                      ? m.workspace.scrubOnlyCardUnavailable
                      : hasWatermark
                        ? m.workspace.scrubOnlyUnavailableWatermark
                        : m.workspace.scrubOnlyCardDesc}
              </span>
            </button>
          </div>
        )}

        <div
          data-testid="processing-mode-banner"
          className={cn(
            'flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs',
            totalBoxes > 0 || effectiveFlatten
              ? 'border-ink/20 bg-subtle text-ink'
              : 'border-line bg-subtle/60 text-ink-soft',
          )}
        >
          {totalBoxes > 0 ? (
            <EyeOff className="mt-0.5 h-4 w-4 shrink-0 text-accent-ink" aria-hidden="true" />
          ) : effectiveFlatten ? (
            <Layers className="mt-0.5 h-4 w-4 shrink-0 text-accent-ink" aria-hidden="true" />
          ) : (
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          )}
          <div className="flex-1">
            {totalBoxes > 0 ? (
              <>
                <span className="font-semibold text-ink">
                  {m.workspace.modePixelRedactTitle(totalBoxes)}
                </span>{' '}
                — {m.workspace.modePixelRedactBody}{' '}
                {isPdf
                  ? m.workspace.modePixelRedactPdfDetail
                  : m.workspace.modePixelRedactImageDetail}
              </>
            ) : effectiveFlatten ? (
              <>
                <span className="font-semibold text-ink">{m.workspace.modeFlattenTitle}</span> —{' '}
                {m.workspace.modeFlattenBody}
              </>
            ) : (
              <>
                <span className="font-semibold text-ink">{m.workspace.modeScrubOnlyTitle}</span> —{' '}
                {isPdf ? m.workspace.modeScrubOnlyPdfBody : m.workspace.modeScrubOnlyImageBody}{' '}
                {isPdf && (hasTextLayer || pdfContentRisks.length > 0) && (
                  <span className="font-medium text-ink">
                    {m.workspace.modeScrubOnlyPdfCaution}
                  </span>
                )}
              </>
            )}
          </div>
        </div>

        {/* Workspace Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <div
              className="flex items-center gap-1 rounded-lg border border-line bg-subtle/60 p-1"
              role="group"
              aria-label={m.workspace.toolAriaLabel}
            >
              {(['draw', 'move'] as const).map((id) => {
                const Icon = id === 'draw' ? SquareDashed : Hand
                const active = (panMode ? 'move' : 'draw') === id
                return (
                  <button
                    key={id}
                    type="button"
                    data-testid={`tool-${id}-btn`}
                    aria-pressed={active}
                    aria-keyshortcuts={id === 'draw' ? 'D' : 'M'}
                    title={id === 'draw' ? m.workspace.toolDrawTitle : m.workspace.toolMoveTitle}
                    onClick={() => setTool(id)}
                    className={cn(
                      'pointer-coarse:min-h-11 pointer-coarse:min-w-11 inline-flex cursor-pointer items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors',
                      active
                        ? 'bg-surface text-ink shadow-xs ring-1 ring-line'
                        : 'text-ink-soft hover:text-ink',
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{id === 'draw' ? m.workspace.toolDraw : m.workspace.toolMove}</span>
                  </button>
                )
              })}
            </div>

            {isPdf && (
              <div className="mr-1 flex items-center gap-1.5 rounded-lg border border-line bg-subtle/60 p-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2"
                  data-testid="prev-page-btn"
                  disabled={renderStatus !== 'ready' || page === 0}
                  aria-label={m.workspace.prevPageAriaLabel}
                  onClick={() => goToPage(Math.max(0, page - 1))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{m.workspace.prevPage}</span>
                </Button>
                <span aria-live="polite" className="px-1.5 text-xs font-medium text-ink">
                  {m.workspace.pageOf(page + 1, pageCount)}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2"
                  data-testid="next-page-btn"
                  disabled={renderStatus !== 'ready' || page >= pageCount - 1}
                  aria-label={m.workspace.nextPageAriaLabel}
                  onClick={() => goToPage(Math.min(pageCount - 1, page + 1))}
                >
                  <span>{m.workspace.nextPage}</span>
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            )}

            <div
              className="flex items-center gap-1 rounded-lg border border-line bg-subtle/60 p-1"
              role="group"
              aria-label={m.workspace.zoomAriaLabel}
            >
              <ZoomIn className="ml-1.5 h-3.5 w-3.5 text-muted" aria-hidden="true" />
              {(['fit', 100, 150, 200] as const).map((level) => (
                <button
                  key={String(level)}
                  type="button"
                  data-testid={`zoom-${level}-btn`}
                  aria-pressed={zoom === level}
                  onClick={() => changeZoom(level)}
                  className={cn(
                    'pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition-colors',
                    zoom === level
                      ? 'bg-surface text-ink shadow-xs ring-1 ring-line'
                      : 'text-ink-soft hover:text-ink',
                  )}
                >
                  {level === 'fit' ? m.workspace.zoomFit : `${level}%`}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {isPdf && pageCount > 1 && selectedBox && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="repeat-all-pages-btn"
                disabled={processing}
                onClick={repeatBoxOnAllPages}
              >
                <CopyPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{m.workspace.applyToAllPages}</span>
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="undo-btn"
              disabled={history.length === 0 || processing}
              onClick={handleUndo}
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{m.workspace.undo}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="clear-page-btn"
              disabled={pageBoxes.length === 0 || processing}
              onClick={() => {
                commitRedactions({ ...redactions, [page]: [] })
                setMoveDrag(null)
                setResize(null)
                setSelectedBoxIdx(null)
              }}
            >
              <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{m.workspace.clearPage}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="clear-all-btn"
              disabled={totalBoxes === 0 || processing}
              onClick={() => {
                commitRedactions({})
                setMoveDrag(null)
                setResize(null)
                setSelectedBoxIdx(null)
              }}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{m.workspace.clearAll}</span>
            </Button>
          </div>
        </div>

        {isPdf && pageCount > 1 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {Array.from({ length: pageCount }, (_, idx) => {
              const count = (redactions[idx] ?? []).length
              const active = idx === page
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => goToPage(idx)}
                  className={cn(
                    'pointer-coarse:min-h-11 pointer-coarse:min-w-11 inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                    active
                      ? 'border-ink bg-ink text-surface'
                      : 'border-line bg-surface text-ink-soft hover:bg-subtle',
                  )}
                >
                  <span>{m.workspace.pageButton(idx + 1)}</span>
                  {count > 0 && (
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0 text-[10px]',
                        active ? 'bg-accent text-surface' : 'bg-subtle text-ink',
                      )}
                    >
                      {count}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )}
      </CardHeader>

      <CardContent className="flex flex-col gap-4 pt-5">
        {renderStatus === 'loading' && (
          <div className="flex min-h-72 items-center justify-center rounded-xl border border-line bg-subtle/50 p-8 text-sm text-ink-soft">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-accent-ink" aria-hidden="true" />
            <span>{m.workspace.renderingPreview}</span>
          </div>
        )}

        {(renderStatus === 'error' || pageRenderError) && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl border border-danger/30 bg-danger-subtle p-4 text-sm text-danger"
          >
            <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{m.workspace.renderError}</span>
          </div>
        )}

        <div
          ref={viewportRef}
          data-testid="preview-viewport"
          onPointerEnter={() => {
            hoveringRef.current = true
          }}
          onPointerLeave={() => {
            hoveringRef.current = false
          }}
          onPointerDown={startPan}
          onPointerMove={movePan}
          onPointerUp={endPan}
          onPointerCancel={endPan}
          onLostPointerCapture={endPan}
          className={cn(
            'flex max-h-[540px] overflow-auto rounded-xl border border-line bg-subtle p-4',
            panning ? 'cursor-grabbing select-none' : panMode && 'cursor-grab',
            (renderStatus !== 'ready' || pageRenderError) && 'hidden',
          )}
        >
          <div
            className={cn('relative mx-auto self-start shadow-card', zoom !== 'fit' && 'shrink-0')}
            style={zoomWidthStyle}
          >
            <canvas
              ref={canvasRef}
              data-testid="redact-canvas"
              aria-label={m.workspace.canvasAriaLabel(file.name, page + 1, pageCount)}
              className={cn(
                'block h-auto rounded-sm border border-line-strong bg-white select-none',
                panMode ? 'touch-auto' : 'touch-pinch-zoom',
                panning ? 'cursor-grabbing' : panMode ? 'cursor-grab' : 'cursor-crosshair',
                zoom === 'fit' ? 'max-w-full' : 'w-full',
              )}
              onPointerDown={(e) => {
                // Move mode and non-primary buttons bubble to the viewport instead of drawing.
                if (!e.isPrimary || e.button !== 0 || panMode) return
                if (processing || renderStatus !== 'ready') return
                e.currentTarget.setPointerCapture(e.pointerId)
                const start = readPoint(e)
                setDrag({ start, current: start, origin: { x: e.clientX, y: e.clientY } })
              }}
              onPointerMove={(e) => {
                if (!drag) return
                setDrag({ ...drag, current: readPoint(e) })
              }}
              onPointerUp={finishDrag}
              onPointerCancel={() => setDrag(null)}
            />

            <div className="pointer-events-none absolute inset-0 overflow-hidden">
              {hasWatermark && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden select-none"
                >
                  <span className="-rotate-30 whitespace-nowrap text-lg font-medium text-ink/25">
                    {normalizedWatermark}
                  </span>
                </div>
              )}

              {displayBoxes.map((box, idx) => {
                const selected = idx === selectedBoxIdx
                return (
                  <div
                    key={idx}
                    style={boxStyle(box)}
                    className={cn(
                      'absolute bg-black transition-shadow',
                      selected ? 'ring-2 ring-accent ring-offset-1' : 'ring-1 ring-white/75',
                    )}
                  />
                )
              })}

              {dragPreview && (
                <div
                  style={boxStyle(dragPreview)}
                  className="absolute border-2 border-dashed border-accent bg-black/55"
                />
              )}

              {handleBox && (
                <div
                  aria-hidden="true"
                  data-testid="selected-box-move"
                  style={boxStyle(handleBox)}
                  className="pointer-events-auto absolute cursor-move touch-none"
                  onPointerDown={startMoveDrag}
                  onPointerMove={moveMoveDrag}
                  onPointerUp={finishMoveDrag}
                  onPointerCancel={() => setMoveDrag(null)}
                />
              )}

              {handleBox &&
                CORNERS.map((corner) => (
                  <div
                    key={corner}
                    aria-hidden="true"
                    data-testid={`resize-${corner}`}
                    style={{
                      left: `${(handleBox.x + (corner.endsWith('e') ? handleBox.w : 0)) * 100}%`,
                      top: `${(handleBox.y + (corner.startsWith('s') ? handleBox.h : 0)) * 100}%`,
                    }}
                    className={cn(
                      'pointer-events-auto absolute flex h-6 w-6 pointer-coarse:h-10 pointer-coarse:w-10 -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center',
                      corner === 'nw' || corner === 'se'
                        ? 'cursor-nwse-resize'
                        : 'cursor-nesw-resize',
                    )}
                    onPointerDown={(e) => startResize(e, corner)}
                    onPointerMove={moveResize}
                    onPointerUp={finishResize}
                    onPointerCancel={() => setResize(null)}
                  >
                    <span className="h-3 w-3 rounded-xs border-2 border-accent bg-white" />
                  </div>
                ))}
            </div>
          </div>
        </div>

        {/* Accessible Box List & Hints */}
        {renderStatus === 'ready' && !pageRenderError && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <span>{m.workspace.boxesOnPage(pageBoxes.length, page + 1)}</span>
              <span data-testid="pointer-hints" className="pointer-coarse:hidden">
                {m.workspace.interactionHints}
              </span>
              <span data-testid="touch-hints" className="hidden pointer-coarse:inline">
                {m.workspace.touchHints}
              </span>
            </div>

            {pageBoxes.length > 0 && (
              <ul className="flex flex-wrap gap-1.5" aria-label={m.workspace.boxesListAriaLabel}>
                {pageBoxes.map((box, idx) => {
                  const selected = idx === selectedBoxIdx
                  return (
                    <li
                      key={`${idx}-${box.x}-${box.y}`}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs',
                        selected
                          ? 'border-accent bg-accent/10 text-ink'
                          : 'border-line bg-subtle/60 text-ink-soft',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedBoxIdx(idx)}
                        className="pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer font-medium hover:text-ink"
                      >
                        {m.workspace.boxLabel(idx + 1)}
                      </button>
                      <button
                        type="button"
                        aria-label={m.workspace.removeBoxAriaLabel(idx + 1)}
                        onClick={() => removeBoxAt(idx)}
                        className="pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer rounded px-1 text-muted hover:bg-danger-subtle hover:text-danger"
                      >
                        ×
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        )}

        {/* Optional Diagonal Watermark */}
        <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-subtle/50 p-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="watermark-input" className="font-medium text-ink">
              {m.workspace.watermarkLabel}
            </label>
            <div className="flex min-w-48 flex-1 items-center rounded-md border border-line bg-surface px-2.5 py-1 focus-within:ring-2 focus-within:ring-accent/50">
              <input
                id="watermark-input"
                type="text"
                data-testid="watermark-input"
                value={watermark}
                disabled={processing}
                onChange={(e) => onWatermarkChange(e.target.value)}
                placeholder={m.workspace.watermarkPlaceholder}
                maxLength={MAX_WATERMARK_LENGTH}
                className="w-full bg-transparent text-xs text-ink outline-none placeholder:text-muted"
              />
            </div>
          </div>
          <p className="text-[11px] text-ink-soft">
            {isPdf ? m.workspace.watermarkHintPdf : m.workspace.watermarkHintImage}
          </p>
        </div>

        {/* Filename Privacy Controls */}
        <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-subtle/50 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-ink">
              <input
                type="checkbox"
                data-testid="anonymous-filename-toggle"
                checked={anonymousFileName}
                onChange={(e) => onAnonymousFileNameChange(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-line-strong accent-ink"
              />
              <span>{m.workspace.hideOriginalFilename}</span>
            </label>
            <span className="font-mono text-[11px] text-muted">
              {m.workspace.savingAs}{' '}
              <strong className="text-ink">{effectiveDownloadFileName}</strong>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="output-stem-input" className="text-ink-soft">
              {m.workspace.customNameLabel}
            </label>
            <div className="flex min-w-48 flex-1 items-center rounded-md border border-line bg-surface px-2.5 py-1 focus-within:ring-2 focus-within:ring-accent/50">
              <input
                id="output-stem-input"
                type="text"
                data-testid="output-stem-input"
                value={customOutputStem}
                onChange={(e) => onCustomOutputStemChange(e.target.value)}
                placeholder={effectiveDownloadFileName.replace(/\.(pdf|jpg)$/i, '')}
                maxLength={80}
                className="w-full bg-transparent font-mono text-xs text-ink outline-none placeholder:text-muted"
              />
              <span className="ml-1 font-mono text-xs text-muted">{outputExt}</span>
            </div>
          </div>
        </div>

        {/* Primary Action Footer */}
        <div className="flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="lg"
              data-testid="scrub-verify-btn"
              disabled={processing || renderStatus !== 'ready'}
              onClick={onScrubAndVerify}
            >
              {processing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>
                    {exportProgress && exportProgress.total > 1
                      ? m.workspace.processingPageProgress(
                          exportProgress.current,
                          exportProgress.total,
                        )
                      : m.workspace.processingButton}
                  </span>
                </>
              ) : (
                <>
                  <FileCheck2 className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {totalBoxes > 0
                      ? m.workspace.burnRedactionsButton(totalBoxes)
                      : effectiveFlatten
                        ? m.workspace.flattenButton
                        : m.workspace.scrubButton}
                  </span>
                </>
              )}
            </Button>

            {processedOutput && downloadUrl && !staleOutput && (
              <>
                <Button asChild variant="accent" size="lg">
                  <a
                    data-testid="download-clean-btn"
                    href={downloadUrl}
                    download={effectiveDownloadFileName}
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>{m.workspace.downloadVerifiedCopy}</span>
                  </a>
                </Button>

                {!isPdf &&
                  typeof navigator !== 'undefined' &&
                  typeof navigator.clipboard?.write === 'function' &&
                  typeof ClipboardItem !== 'undefined' && (
                    <Button
                      type="button"
                      variant="outline"
                      size="lg"
                      data-testid="copy-clean-image-btn"
                      disabled={copyingImage}
                      onClick={() => void handleCopyCleanImage()}
                    >
                      {copiedImage ? (
                        <>
                          <Check className="h-4 w-4 text-success" aria-hidden="true" />
                          <span>{m.workspace.copiedImage}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-4 w-4" aria-hidden="true" />
                          <span>{m.workspace.copyImage}</span>
                        </>
                      )}
                    </Button>
                  )}
              </>
            )}
          </div>

          <div className="flex items-center gap-2">
            {staleOutput && <Badge tone="warning">{m.workspace.staleWarning}</Badge>}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="reset-file-btn"
              disabled={processing}
              onClick={onResetFile}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{m.workspace.resetButton}</span>
            </Button>
          </div>
        </div>

        {processedOutput && downloadUrl && !staleOutput && (
          <div className="flex flex-col items-start justify-between gap-2 rounded-lg border border-line bg-subtle/40 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center">
            <div>
              <p className="font-medium text-ink">{m.workspace.vaultPostDownloadPrompt}</p>
              <p className="mt-0.5 text-[11px] text-muted">{m.workspace.vaultPostDownloadNote}</p>
            </div>
            <Button asChild variant="outline" size="sm" className="shrink-0">
              <a
                data-testid="post-download-vault-link"
                href={VAULT_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>{m.workspace.vaultPostDownloadLink}</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
