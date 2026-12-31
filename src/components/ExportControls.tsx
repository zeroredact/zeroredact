import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Download, ExternalLink, FileCheck2, Loader2, RotateCcw } from 'lucide-react'
import { VAULT_URL } from '~/components/ProFeedback'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { useI18n } from '~/i18n/context'
import {
  MAX_WATERMARK_LENGTH,
  type PrivacyDiffReport,
  type ProcessFileOutput,
} from '@zeroredact/core'

export interface ExportOptions {
  flattenPdf: boolean
  watermark: string
  anonymousFileName: boolean
  customOutputStem: string
}

export interface ExportResult {
  output: ProcessFileOutput
  report: PrivacyDiffReport
  url: string | null
  stale: boolean
}

export interface ExportControlsProps {
  isPdf: boolean
  renderReady: boolean
  totalBoxes: number
  effectiveFlatten: boolean
  exportOptions: ExportOptions
  onExportOptionsChange: (patch: Partial<ExportOptions>) => void
  effectiveDownloadFileName: string
  processing: boolean
  exportProgress: { current: number; total: number } | null
  exportResult: ExportResult | null
  onScrubAndVerify: () => void
  onResetFile: () => void
}

export function ExportControls({
  isPdf,
  renderReady,
  totalBoxes,
  effectiveFlatten,
  exportOptions,
  onExportOptionsChange,
  effectiveDownloadFileName,
  processing,
  exportProgress,
  exportResult,
  onScrubAndVerify,
  onResetFile,
}: ExportControlsProps) {
  const { m } = useI18n()
  const [copiedOutput, setCopiedOutput] = useState<ProcessFileOutput | null>(null)
  const [copyingImage, setCopyingImage] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  const currentOutput = exportResult?.output ?? null
  const downloadUrl = exportResult?.url ?? null
  const staleOutput = exportResult?.stale ?? false
  const copiedImage = currentOutput !== null && copiedOutput === currentOutput && !staleOutput

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const handleCopyCleanImage = async () => {
    if (!currentOutput || copyingImage) return
    setCopyingImage(true)
    let bitmap: ImageBitmap | null = null
    const canvas = document.createElement('canvas')
    try {
      bitmap = await createImageBitmap(currentOutput.blob)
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
      setCopiedOutput(currentOutput)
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

  const outputExt = isPdf ? '.pdf' : '.jpg'
  const canCopyImage =
    !isPdf &&
    currentOutput !== null &&
    downloadUrl !== null &&
    !staleOutput &&
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function' &&
    typeof ClipboardItem !== 'undefined'

  return (
    <>
      {/* Watermark & Filename Options */}
      <div className="divide-y divide-line rounded-lg border border-line bg-subtle/40 text-xs">
        <div className="flex flex-col gap-1.5 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="watermark-input" className="font-medium text-ink">
              {m.workspace.watermarkLabel}
            </label>
            <div className="flex min-w-48 flex-1 items-center rounded-md border border-line bg-surface px-2.5 py-1 focus-within:ring-2 focus-within:ring-accent/50">
              <input
                id="watermark-input"
                type="text"
                data-testid="watermark-input"
                value={exportOptions.watermark}
                disabled={processing}
                onChange={(e) => onExportOptionsChange({ watermark: e.target.value })}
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

        <div className="flex flex-col gap-2.5 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-ink">
              <input
                type="checkbox"
                data-testid="anonymous-filename-toggle"
                checked={exportOptions.anonymousFileName}
                onChange={(e) => onExportOptionsChange({ anonymousFileName: e.target.checked })}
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
                value={exportOptions.customOutputStem}
                onChange={(e) => onExportOptionsChange({ customOutputStem: e.target.value })}
                placeholder={effectiveDownloadFileName.replace(/\.(pdf|jpg)$/i, '')}
                maxLength={80}
                className="w-full bg-transparent font-mono text-xs text-ink outline-none placeholder:text-muted"
              />
              <span className="ml-1 font-mono text-xs text-muted">{outputExt}</span>
            </div>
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
            disabled={processing || !renderReady}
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

          {currentOutput && downloadUrl && !staleOutput && (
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

              {canCopyImage && (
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

      {currentOutput && downloadUrl && !staleOutput && (
        <>
          <p className="text-[11px] leading-relaxed text-ink-soft">{m.workspace.sharingCopyNote}</p>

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
        </>
      )}
    </>
  )
}
