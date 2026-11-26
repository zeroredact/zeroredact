import { useRef, useState } from 'react'
import { AlertCircle, FileSpreadsheet, FileUp, Image as ImageIcon, Loader2 } from 'lucide-react'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'
import { cn } from '~/lib/utils'
import { FREE_MAX_PDF_PAGES, MAX_FILE_MB } from '~/types/files'

export interface DropZoneProps {
  busy: boolean
  error: string | null
  onFilesSelected: (files: File[]) => void
  onLoadSamplePhoto: () => void
  onLoadSamplePdf: () => void
}

export function DropZone({
  busy,
  error,
  onFilesSelected,
  onLoadSamplePhoto,
  onLoadSamplePdf,
}: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setDragging(false)
    if (busy) return
    const dropped = Array.from(e.dataTransfer.files)
    if (dropped.length > 0) {
      onFilesSelected(dropped)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <div
          role="alert"
          data-testid="error-banner"
          className="flex items-start gap-3 rounded-xl border border-danger/30 bg-danger-subtle px-4 py-3.5 text-sm text-danger"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="flex-1">
            <p className="font-medium">Unable to load file</p>
            <p className="mt-0.5 text-xs text-danger/90">{error}</p>
          </div>
        </div>
      )}

      <Card className="overflow-hidden">
        <CardContent className="p-6 sm:p-8">
          <div
            role="button"
            tabIndex={busy ? -1 : 0}
            aria-disabled={busy}
            aria-label="Drop a single photo or PDF here, or press Enter to browse files"
            onDragEnter={(e) => {
              e.preventDefault()
              if (!busy) setDragging(true)
            }}
            onDragOver={(e) => {
              e.preventDefault()
              if (!busy) setDragging(true)
            }}
            onDragLeave={(e) => {
              e.preventDefault()
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
              setDragging(false)
            }}
            onDrop={handleDrop}
            onClick={() => {
              if (!busy) inputRef.current?.click()
            }}
            onKeyDown={(e) => {
              if (busy) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                inputRef.current?.click()
              }
            }}
            className={cn(
              'group relative flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2',
              dragging
                ? 'border-accent bg-accent/5'
                : 'border-line-strong bg-subtle/50 hover:border-ink-soft hover:bg-subtle',
              busy && 'pointer-events-none opacity-60',
            )}
          >
            <input
              ref={inputRef}
              data-testid="file-input"
              type="file"
              multiple
              accept="application/pdf,image/jpeg,image/png,image/webp,.pdf,.jpg,.jpeg,.png,.webp"
              className="sr-only"
              disabled={busy}
              onChange={(e) => {
                const chosen = e.target.files ? Array.from(e.target.files) : []
                e.target.value = ''
                if (chosen.length > 0) {
                  onFilesSelected(chosen)
                }
              }}
            />

            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-line bg-surface shadow-xs transition-transform group-hover:scale-105">
              {busy ? (
                <Loader2 className="h-5 w-5 animate-spin text-accent-ink" aria-hidden="true" />
              ) : (
                <FileUp className="h-5 w-5 text-ink" aria-hidden="true" />
              )}
            </div>

            <p className="mt-4 text-base font-semibold text-ink">
              {busy ? 'Inspecting file locally…' : 'Drop a photo or PDF here, or click to browse'}
            </p>
            <p className="mt-1 max-w-md text-xs text-ink-soft">
              Processed 100% inside your browser tab. Nothing is uploaded or stored on any server.
            </p>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <Badge tone="neutral">1 file at a time</Badge>
              <Badge tone="neutral">PDF up to {FREE_MAX_PDF_PAGES} pages</Badge>
              <Badge tone="neutral">JPEG, PNG, WebP up to {MAX_FILE_MB} MB</Badge>
            </div>
          </div>

          <div className="mt-5 flex flex-col justify-between gap-3 rounded-lg border border-line bg-subtle/70 px-4 py-3 sm:flex-row sm:items-center">
            <div className="text-xs text-ink-soft">
              <span className="font-medium text-ink">Test instantly:</span> Load a synthetic file
              with planted GPS, camera EXIF, and hidden PDF metadata.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                data-testid="load-sample-photo"
                onClick={onLoadSamplePhoto}
              >
                <ImageIcon className="h-3.5 w-3.5 text-accent-ink" aria-hidden="true" />
                <span>Try Sample Photo (GPS + EXIF)</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                data-testid="load-sample-pdf"
                onClick={onLoadSamplePdf}
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-accent-ink" aria-hidden="true" />
                <span>Try Sample PDF (2-Page Statement)</span>
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
