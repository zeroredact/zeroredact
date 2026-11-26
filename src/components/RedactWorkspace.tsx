import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eraser,
  EyeOff,
  FileCheck2,
  Layers,
  Loader2,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Undo2,
  ZoomIn,
} from 'lucide-react'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardHeader } from '~/components/ui/card'
import { countBoxes, normalizeBox, openPdf, pointInRect, type PdfHandle } from '~/lib/files'
import { cn } from '~/lib/utils'
import {
  isImageMime,
  type Box,
  type PdfContentRisk,
  type ProcessFileOutput,
  type Redactions,
  type SupportedMime,
} from '~/types/files'

const PREVIEW_MAX_SIDE = 1100

type ZoomSetting = 'fit' | 100 | 150 | 200
type Point = { x: number; y: number }

export interface RedactWorkspaceProps {
  file: File
  bytes: Uint8Array
  mime: SupportedMime
  pageCount: number
  hasTextLayer?: boolean
  pdfContentRisks?: PdfContentRisk[]
  flattenPdf: boolean
  onFlattenPdfChange: (flatten: boolean) => void
  redactions: Redactions
  onRedactionsChange: (next: Redactions) => void
  anonymousFileName: boolean
  onAnonymousFileNameChange: (anonymous: boolean) => void
  customOutputStem: string
  onCustomOutputStemChange: (stem: string) => void
  effectiveDownloadFileName: string
  processing: boolean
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
  hasTextLayer,
  pdfContentRisks = [],
  flattenPdf,
  onFlattenPdfChange,
  redactions,
  onRedactionsChange,
  anonymousFileName,
  onAnonymousFileNameChange,
  customOutputStem,
  onCustomOutputStemChange,
  effectiveDownloadFileName,
  processing,
  processedOutput,
  downloadUrl,
  staleOutput,
  onScrubAndVerify,
  onResetFile,
}: RedactWorkspaceProps) {
  const isPdf = !isImageMime(mime)
  const requiresFlatten = pdfContentRisks.some((r) => r.requiresFlatten)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const pdfRef = useRef<PdfHandle | null>(null)

  const [renderStatus, setRenderStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [page, setPage] = useState(0)
  const [zoom, setZoom] = useState<ZoomSetting>('fit')
  const [selectedBoxIdx, setSelectedBoxIdx] = useState<number | null>(null)
  const [drag, setDrag] = useState<{ start: Point; current: Point } | null>(null)
  const [history, setHistory] = useState<Redactions[]>([])
  const [canvasAspect, setCanvasAspect] = useState<{ width: number; height: number } | null>(null)

  const commitRedactions = useCallback(
    (next: Redactions) => {
      setHistory((prev) => [...prev.slice(-39), redactions])
      onRedactionsChange(next)
    },
    [onRedactionsChange, redactions],
  )

  const handleUndo = useCallback(() => {
    setHistory((prev) => {
      if (prev.length === 0) return prev
      const previous = prev[prev.length - 1]!
      onRedactionsChange(previous)
      setSelectedBoxIdx(null)
      return prev.slice(0, -1)
    })
  }, [onRedactionsChange])

  // Open PDF handle OR decode single photo once directly onto the preview canvas, immediately
  // closing the full-resolution ImageBitmap so large photos never stay resident in RAM.
  useEffect(() => {
    let cancelled = false
    const initialCanvasEl = canvasRef.current

    void (async () => {
      try {
        if (isPdf) {
          const handle = await openPdf(bytes)
          if (cancelled) {
            await handle.destroy()
            return
          }
          pdfRef.current = handle
          setRenderStatus('ready')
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
      const pdfHandle = pdfRef.current
      pdfRef.current = null
      if (pdfHandle) void pdfHandle.destroy()

      if (initialCanvasEl) {
        initialCanvasEl.width = 0
        initialCanvasEl.height = 0
      }
    }
  }, [bytes, file, isPdf])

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
          setCanvasAspect({ width: rendered.canvas.width, height: rendered.canvas.height })
        }
      } catch {
        if (!cancelled) setRenderStatus('error')
      }
    })()

    return () => {
      cancelled = true
    }
  }, [isPdf, page, renderStatus])

  const pageBoxes: Box[] = redactions[page] ?? []
  const totalBoxes = countBoxes(redactions)
  const effectiveFlatten = isPdf && (totalBoxes > 0 || flattenPdf || requiresFlatten)

  const removeBoxAt = useCallback(
    (idx: number) => {
      const current = redactions[page] ?? []
      if (idx < 0 || idx >= current.length) return
      const updated = current.filter((_, i) => i !== idx)
      const next = { ...redactions, [page]: updated }
      commitRedactions(next)
      setSelectedBoxIdx(null)
    },
    [commitRedactions, page, redactions],
  )

  // Keyboard shortcuts: Cmd/Ctrl+Z for undo; Delete/Backspace to remove selected box.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return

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

  const readPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point =>
    pointInRect(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY)

  const finishDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drag) return
    const end = readPoint(e)
    const box = normalizeBox(drag.start, end)
    setDrag(null)

    if (box) {
      const nextPageBoxes = [...pageBoxes, box]
      commitRedactions({ ...redactions, [page]: nextPageBoxes })
      setSelectedBoxIdx(nextPageBoxes.length - 1)
      return
    }

    // Short click (< MIN_BOX): hit-test existing boxes from top-most to bottom-most for selection.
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

  const boxStyle = (b: Box) => ({
    left: `${b.x * 100}%`,
    top: `${b.y * 100}%`,
    width: `${b.w * 100}%`,
    height: `${b.h * 100}%`,
  })

  const zoomWidthStyle =
    zoom === 'fit' || !canvasAspect
      ? { maxWidth: '100%' }
      : { width: `${Math.round((canvasAspect.width * zoom) / 100)}px`, maxWidth: 'none' }

  const outputExt = isPdf ? '.pdf' : '.jpg'

  return (
    <Card className="flex flex-col">
      <CardHeader className="gap-3 border-b border-line pb-4">
        {/* PDF Zero-Box Mode Selector: Flatten Pages vs Metadata Scrub Only */}
        {isPdf && totalBoxes === 0 && (
          <div
            role="group"
            aria-label="PDF processing strategy"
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
                <span>Flatten Pages to Pixels (Safer)</span>
              </span>
              <span className="mt-1 text-[11px] leading-relaxed text-ink-soft">
                Rasterizes all pages into flat images. Destroys hidden layers, cropped margins, OCR
                text, and text under existing black boxes.
              </span>
            </button>

            <button
              type="button"
              data-testid="mode-scrub-only-btn"
              disabled={processing || requiresFlatten}
              onClick={() => onFlattenPdfChange(false)}
              className={cn(
                'flex flex-col items-start rounded-lg border p-3 text-left text-xs transition-colors',
                requiresFlatten
                  ? 'cursor-not-allowed border-line bg-subtle/40 opacity-60'
                  : 'cursor-pointer',
                !effectiveFlatten && !requiresFlatten
                  ? 'border-ink bg-subtle ring-1 ring-ink/15'
                  : 'border-line bg-surface hover:bg-subtle/60',
              )}
            >
              <span className="flex items-center gap-1.5 font-semibold text-ink">
                <Sparkles className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                <span>Metadata Scrub Only (Keep Vector Text)</span>
              </span>
              <span className="mt-1 text-[11px] leading-relaxed text-ink-soft">
                {requiresFlatten
                  ? 'Unavailable: PDF has optional content layers (/OCProperties) that require flattening.'
                  : 'Strips metadata & embedded JPEG EXIF while keeping crisp text. Keeps text under prior shapes & crops.'}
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
                  Mode: Pixel-Burned Redaction ({totalBoxes} {totalBoxes === 1 ? 'box' : 'boxes'})
                </span>{' '}
                — Regions redacted by you are burned into solid black pixels.{' '}
                {isPdf
                  ? 'Every PDF page will be flattened into an image-only PDF with 0 selectable text or font layers remaining.'
                  : 'Original pixels under each box are permanently replaced before JPEG encoding.'}
              </>
            ) : effectiveFlatten ? (
              <>
                <span className="font-semibold text-ink">
                  Mode: Flatten Pages to Pixels (0 boxes)
                </span>{' '}
                — Every PDF page will be rasterized into a clean image-only PDF with 0 selectable
                text, 0 hidden layers, and 0 off-crop content. Drag on the preview to add black
                redaction boxes if needed.
              </>
            ) : (
              <>
                <span className="font-semibold text-ink">Mode: Metadata Scrub Only (0 boxes)</span>{' '}
                — Strips container metadata
                {isPdf
                  ? ' and embedded JPEG EXIF while keeping selectable vector PDF text.'
                  : '.'}{' '}
                {isPdf && (hasTextLayer || pdfContentRisks.length > 0) && (
                  <span className="font-medium text-ink">
                    Note: Text under pre-existing rectangles, cropped margins, and OCR text stay
                    selectable unless you choose Flatten Pages or draw a redaction box.
                  </span>
                )}
              </>
            )}
          </div>
        </div>

        {/* Workspace Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {isPdf && (
              <div className="mr-1 flex items-center gap-1.5 rounded-lg border border-line bg-subtle/60 p-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2"
                  data-testid="prev-page-btn"
                  disabled={renderStatus !== 'ready' || page === 0}
                  aria-label="Previous page"
                  onClick={() => {
                    setPage((p) => Math.max(0, p - 1))
                    setSelectedBoxIdx(null)
                  }}
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Prev</span>
                </Button>
                <span aria-live="polite" className="px-1.5 text-xs font-medium text-ink">
                  Page {page + 1} of {pageCount}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2"
                  data-testid="next-page-btn"
                  disabled={renderStatus !== 'ready' || page >= pageCount - 1}
                  aria-label="Next page"
                  onClick={() => {
                    setPage((p) => Math.min(pageCount - 1, p + 1))
                    setSelectedBoxIdx(null)
                  }}
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            )}

            <div
              className="flex items-center gap-1 rounded-lg border border-line bg-subtle/60 p-1"
              role="group"
              aria-label="Zoom level"
            >
              <ZoomIn className="ml-1.5 h-3.5 w-3.5 text-muted" aria-hidden="true" />
              {(['fit', 100, 150, 200] as const).map((level) => (
                <button
                  key={String(level)}
                  type="button"
                  onClick={() => setZoom(level)}
                  className={cn(
                    'cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition-colors',
                    zoom === level
                      ? 'bg-surface text-ink shadow-xs ring-1 ring-line'
                      : 'text-ink-soft hover:text-ink',
                  )}
                >
                  {level === 'fit' ? 'Fit' : `${level}%`}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="undo-btn"
              disabled={history.length === 0 || processing}
              onClick={handleUndo}
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Undo</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="clear-page-btn"
              disabled={pageBoxes.length === 0 || processing}
              onClick={() => {
                commitRedactions({ ...redactions, [page]: [] })
                setSelectedBoxIdx(null)
              }}
            >
              <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear Page</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="clear-all-btn"
              disabled={totalBoxes === 0 || processing}
              onClick={() => {
                commitRedactions({})
                setSelectedBoxIdx(null)
              }}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear All</span>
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
                  onClick={() => {
                    setPage(idx)
                    setSelectedBoxIdx(null)
                  }}
                  className={cn(
                    'inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                    active
                      ? 'border-ink bg-ink text-surface'
                      : 'border-line bg-surface text-ink-soft hover:bg-subtle',
                  )}
                >
                  <span>Page {idx + 1}</span>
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
            <span>Rendering local preview…</span>
          </div>
        )}

        {renderStatus === 'error' && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl border border-danger/30 bg-danger-subtle p-4 text-sm text-danger"
          >
            <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Preview could not be rendered for this file.</span>
          </div>
        )}

        <div
          className={cn(
            'flex max-h-[540px] justify-center overflow-auto rounded-xl border border-line bg-subtle p-4',
            renderStatus !== 'ready' && 'hidden',
          )}
        >
          <div className="relative inline-block self-start shadow-card" style={zoomWidthStyle}>
            <canvas
              ref={canvasRef}
              data-testid="redact-canvas"
              aria-label={`Redaction canvas for ${file.name}, page ${page + 1} of ${pageCount}. Drag to draw a solid black redaction box.`}
              className={cn(
                'block h-auto cursor-crosshair touch-none rounded-sm border border-line-strong bg-white select-none',
                zoom === 'fit' ? 'max-w-full' : 'w-full',
              )}
              onPointerDown={(e) => {
                if (processing || renderStatus !== 'ready') return
                e.currentTarget.setPointerCapture(e.pointerId)
                const start = readPoint(e)
                setDrag({ start, current: start })
              }}
              onPointerMove={(e) => {
                if (!drag) return
                setDrag({ ...drag, current: readPoint(e) })
              }}
              onPointerUp={finishDrag}
              onPointerCancel={() => setDrag(null)}
            />

            <div className="pointer-events-none absolute inset-0">
              {pageBoxes.map((box, idx) => {
                const selected = idx === selectedBoxIdx
                return (
                  <div
                    key={`${idx}-${box.x}-${box.y}-${box.w}-${box.h}`}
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
            </div>
          </div>
        </div>

        {/* Accessible Box List & Hints */}
        {renderStatus === 'ready' && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <span>
                {pageBoxes.length === 0
                  ? `0 redaction boxes on page ${page + 1}`
                  : `${pageBoxes.length} redaction ${pageBoxes.length === 1 ? 'box' : 'boxes'} on page ${page + 1}`}
              </span>
              <span>
                Drag on document to redact · Click box + Backspace to delete · ⌘Z / Ctrl+Z to undo
              </span>
            </div>

            {pageBoxes.length > 0 && (
              <ul className="flex flex-wrap gap-1.5" aria-label="Redaction boxes on current page">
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
                        className="cursor-pointer font-medium hover:text-ink"
                      >
                        Box {idx + 1}
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove redaction box ${idx + 1}`}
                        onClick={() => removeBoxAt(idx)}
                        className="cursor-pointer rounded px-1 text-muted hover:bg-danger-subtle hover:text-danger"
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
              <span>Hide original filename (prevents leaking names/SSNs in filename)</span>
            </label>
            <span className="font-mono text-[11px] text-muted">
              Saving as: <strong className="text-ink">{effectiveDownloadFileName}</strong>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="output-stem-input" className="text-ink-soft">
              Custom name (optional):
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
                  <span>Scrubbing &amp; Verifying Bytes…</span>
                </>
              ) : (
                <>
                  <FileCheck2 className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {totalBoxes > 0
                      ? `Burn ${totalBoxes} ${totalBoxes === 1 ? 'Redaction' : 'Redactions'} & Verify`
                      : effectiveFlatten
                        ? 'Flatten Pages & Verify Clean Copy'
                        : 'Scrub Metadata & Verify Clean Copy'}
                  </span>
                </>
              )}
            </Button>

            {processedOutput && downloadUrl && !staleOutput && (
              <Button asChild variant="accent" size="lg">
                <a
                  data-testid="download-clean-btn"
                  href={downloadUrl}
                  download={effectiveDownloadFileName}
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>Download Verified Copy</span>
                </a>
              </Button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {staleOutput && (
              <Badge tone="warning">Settings changed — re-verify to unlock download</Badge>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="reset-file-btn"
              disabled={processing}
              onClick={onResetFile}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Start Over / New File</span>
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
