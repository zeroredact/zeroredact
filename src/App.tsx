import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, EyeOff, FileCheck, Lock, RotateCcw } from 'lucide-react'
import { DropZone } from '~/components/DropZone'
import type { ExportOptions, ExportResult } from '~/components/ExportControls'
import { LandingFaq } from '~/components/LandingFaq'
import { MetadataReportPanel } from '~/components/MetadataReportPanel'
import { ProFeedback } from '~/components/ProFeedback'
import { RedactWorkspace } from '~/components/RedactWorkspace'
import { ZeroUploadBadge } from '~/components/ZeroUploadBadge'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { LOCALE_LABELS, formatByteSize, formatNumber, type Locale, type Messages } from '~/i18n'
import { useI18n } from '~/i18n/context'
import {
  FREE_MAX_PDF_PAGES,
  MAX_FILE_BYTES,
  MAX_FILE_MB,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  buildOutputFileName,
  buildPrivacyReport,
  countBoxes,
  extractBeforeMetadata,
  inspectImage,
  inspectPdf,
  isImageMime,
  normalizeWatermark,
  openPdf,
  processFile,
  validateInputBytes,
  type BeforeMetadataSummary,
  type OutputMime,
  type PdfHandle,
  type ProcessFileErrorReason,
  type ProcessingMode,
  type Redactions,
  type SupportedMime,
} from '@zeroredact/core'
import { createSampleDirtyPdf, createSampleDirtyPhoto } from '~/lib/sample-files'

export type { ExportOptions, ExportResult }

const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  flattenPdf: false,
  watermark: '',
  anonymousFileName: true,
  customOutputStem: '',
}

interface LoadedDocument {
  loadId: number
  file: File
  bytes: Uint8Array
  mime: SupportedMime
  pageCount: number
  before: BeforeMetadataSummary
  pdfHandle: PdfHandle | null
}

type UiError =
  | {
      kind: 'process'
      reason: ProcessFileErrorReason
      meta?: { pageCount?: number; width?: number; height?: number; fileSize?: number }
    }
  | { kind: 'multi_file'; count: number }
  | { kind: 'simple'; key: 'samplePhotoFailed' | 'samplePdfFailed' | 'unexpectedProcessError' }

function renderUiError(err: UiError, m: Messages, locale: Locale): string {
  if (err.kind === 'multi_file') return m.errors.multiFileDrop(err.count)
  if (err.kind === 'simple') return m.errors[err.key]

  switch (err.reason) {
    case 'empty_file':
      return m.errors.empty_file
    case 'file_too_large':
      return m.errors.file_too_large(
        formatByteSize(err.meta?.fileSize ?? MAX_FILE_BYTES + 1, locale),
        MAX_FILE_MB,
      )
    case 'image_too_large': {
      const w = err.meta?.width
      const h = err.meta?.height
      if (w && h) {
        const mp = ((w * h) / 1_000_000).toFixed(1)
        return m.errors.image_too_large(
          formatNumber(w, locale),
          formatNumber(h, locale),
          mp,
          MAX_IMAGE_PIXELS / 1_000_000,
          formatNumber(MAX_IMAGE_DIMENSION, locale),
        )
      }
      return m.errors.image_decode_failed
    }
    case 'unsupported_mime':
      return m.errors.unsupported_mime
    case 'pdf_encrypted':
      return m.errors.pdf_encrypted
    case 'pdf_too_many_pages':
      return m.errors.pdf_too_many_pages(
        err.meta?.pageCount ?? FREE_MAX_PDF_PAGES + 1,
        FREE_MAX_PDF_PAGES,
      )
    case 'pdf_hidden_layers':
      return m.errors.pdf_hidden_layers
    case 'pdf_visible_annotations':
      return m.errors.pdf_visible_annotations
    case 'pdf_unreadable':
      return m.errors.pdf_unreadable
    case 'image_decode_failed':
      return m.errors.image_decode_failed
    case 'verification_failed':
      return m.errors.verification_failed
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el =
    target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null
  if (!el) return false
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true
  return el.isContentEditable
}

function extractClipboardFiles(data: DataTransfer | null): File[] {
  if (!data) return []
  const direct = Array.from(data.files)
  if (direct.length > 0) return direct
  const items = data.items ? Array.from(data.items) : []
  return items
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null)
}

export function App() {
  const { availableLocales, locale, m, setLocale } = useI18n()
  const [busyLoading, setBusyLoading] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [exportProgress, setExportProgress] = useState<{ current: number; total: number } | null>(
    null,
  )
  const [uiError, setUiError] = useState<UiError | null>(null)

  const [doc, setDoc] = useState<LoadedDocument | null>(null)
  const [redactions, setRedactions] = useState<Redactions>({})
  const [exportOptions, setExportOptions] = useState<ExportOptions>(DEFAULT_EXPORT_OPTIONS)
  const [exportResult, setExportResult] = useState<ExportResult | null>(null)

  // Keep refs to active byte buffers and PDF handle so reset/replace/unmount can release them cleanly.
  const docBytesRef = useRef<Uint8Array | null>(null)
  const outBytesRef = useRef<Uint8Array | null>(null)
  const pdfHandleRef = useRef<PdfHandle | null>(null)
  const mountedRef = useRef(true)

  const destroyActivePdfHandle = useCallback(() => {
    const active = pdfHandleRef.current
    pdfHandleRef.current = null
    if (active) void active.destroy()
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      destroyActivePdfHandle()
    }
  }, [destroyActivePdfHandle])

  useEffect(() => {
    document.title = m.common.appTitle
  }, [m.common.appTitle])

  useEffect(() => {
    docBytesRef.current = doc?.bytes ?? null
  }, [doc])

  useEffect(() => {
    outBytesRef.current = exportResult?.output.bytes ?? null
  }, [exportResult])

  // Revoke object URL whenever replaced, marked stale, reset, or unmounted.
  useEffect(() => {
    const url = exportResult?.url
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [exportResult?.url])

  const zeroActiveBuffers = useCallback(() => {
    if (docBytesRef.current) {
      docBytesRef.current.fill(0)
      docBytesRef.current = null
    }
    if (outBytesRef.current) {
      outBytesRef.current.fill(0)
      outBytesRef.current = null
    }
  }, [])

  const resetAll = useCallback(() => {
    destroyActivePdfHandle()
    zeroActiveBuffers()
    setDoc(null)
    setRedactions({})
    setExportOptions(DEFAULT_EXPORT_OPTIONS)
    setExportProgress(null)
    setExportResult(null)
    setUiError(null)
  }, [destroyActivePdfHandle, zeroActiveBuffers])

  const loadSingleFile = useCallback(
    async (file: File) => {
      setBusyLoading(true)
      setUiError(null)

      let bytes: Uint8Array | null = null
      let pdfHandle: PdfHandle | null = null

      try {
        if (file.size === 0) {
          setUiError({ kind: 'process', reason: 'empty_file' })
          return
        }
        if (file.size > MAX_FILE_BYTES) {
          setUiError({
            kind: 'process',
            reason: 'file_too_large',
            meta: { fileSize: file.size },
          })
          return
        }

        bytes = new Uint8Array(await file.arrayBuffer())
        // Validates magic bytes AND checks image header dimensions BEFORE any pixel decode!
        const validated = validateInputBytes(bytes)
        if (!validated.ok) {
          bytes.fill(0)
          setUiError({
            kind: 'process',
            reason: validated.reason,
            meta: validated.meta,
          })
          return
        }
        const { mime } = validated

        let pageCount = 1
        if (mime === 'application/pdf') {
          try {
            pdfHandle = await openPdf(bytes)
            pageCount = pdfHandle.pageCount
          } catch (err) {
            bytes.fill(0)
            const msg = err instanceof Error ? err.message.toLowerCase() : ''
            if (msg.includes('password') || msg.includes('encrypt')) {
              setUiError({ kind: 'process', reason: 'pdf_encrypted' })
            } else {
              setUiError({ kind: 'process', reason: 'pdf_unreadable' })
            }
            return
          }

          if (pageCount > FREE_MAX_PDF_PAGES) {
            await pdfHandle.destroy()
            pdfHandle = null
            bytes.fill(0)
            setUiError({
              kind: 'process',
              reason: 'pdf_too_many_pages',
              meta: { pageCount },
            })
            return
          }
        }

        const rawInspection = isImageMime(mime) ? inspectImage(bytes, mime) : inspectPdf(bytes)
        const extractedBefore = await extractBeforeMetadata(bytes, {
          mime,
          fileName: file.name,
          rawInspection,
        })
        if (!mountedRef.current) {
          if (pdfHandle) await pdfHandle.destroy()
          bytes.fill(0)
          return
        }
        // pdf.js can count pages in encrypted files; the metadata parser cannot.
        const before: BeforeMetadataSummary =
          mime === 'application/pdf' ? { ...extractedBefore, pageCount } : extractedBefore

        // Auto-select Flatten Pages mode whenever PDF has hidden content risks (layers, crops, OCR, masks).
        const hasRisks = (before.pdfContentRisks?.length ?? 0) > 0

        destroyActivePdfHandle()
        pdfHandleRef.current = pdfHandle
        zeroActiveBuffers()
        setExportResult(null)
        setRedactions({})
        setExportOptions({ ...DEFAULT_EXPORT_OPTIONS, flattenPdf: hasRisks })
        setExportProgress(null)
        setDoc((prev) => ({
          loadId: (prev?.loadId ?? 0) + 1,
          file,
          bytes: bytes!,
          mime,
          pageCount: before.pageCount,
          before,
          pdfHandle,
        }))
      } catch {
        if (pdfHandle) void pdfHandle.destroy()
        if (bytes) bytes.fill(0)
        setUiError({ kind: 'simple', key: 'unexpectedProcessError' })
      } finally {
        setBusyLoading(false)
      }
    },
    [destroyActivePdfHandle, zeroActiveBuffers],
  )

  const handleFilesSelected = useCallback(
    (files: File[]) => {
      if (files.length > 1) {
        setUiError({ kind: 'multi_file', count: files.length })
        return
      }
      const first = files[0]
      if (first) void loadSingleFile(first)
    },
    [loadSingleFile],
  )

  useEffect(() => {
    if (busyLoading || processing) return
    const onPaste = (e: ClipboardEvent) => {
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return
      const files = extractClipboardFiles(e.clipboardData)
      if (files.length === 0) return
      e.preventDefault()
      handleFilesSelected(files)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [busyLoading, handleFilesSelected, processing])

  const markOutputStale = useCallback(() => {
    setExportResult((prev) => (prev ? { ...prev, url: null, stale: true } : null))
  }, [])

  const handleRedactionsChange = useCallback(
    (next: Redactions) => {
      setRedactions(next)
      markOutputStale()
    },
    [markOutputStale],
  )

  const updateExportOptions = useCallback(
    (patch: Partial<ExportOptions>) => {
      setExportOptions((prev) => ({ ...prev, ...patch }))
      if ('flattenPdf' in patch || 'watermark' in patch) {
        markOutputStale()
      }
    },
    [markOutputStale],
  )

  const activeOutputMime: OutputMime =
    doc && !isImageMime(doc.mime) ? 'application/pdf' : 'image/jpeg'
  const totalBoxes = countBoxes(redactions)
  const requiresFlatten = (doc?.before.pdfContentRisks ?? []).some((r) => r.requiresFlatten)
  const hasWatermark = normalizeWatermark(exportOptions.watermark).length > 0
  const plannedMode: ProcessingMode =
    totalBoxes > 0
      ? 'pixel_redact'
      : doc &&
          !isImageMime(doc.mime) &&
          (exportOptions.flattenPdf || requiresFlatten || hasWatermark)
        ? 'flatten_clean'
        : 'scrub_only'

  const effectiveDownloadFileName = useMemo(() => {
    const mode = exportResult && !exportResult.stale ? exportResult.output.mode : plannedMode
    return buildOutputFileName(doc?.file.name, activeOutputMime, mode, {
      anonymousFileName: exportOptions.anonymousFileName,
      outputStem: exportOptions.customOutputStem.trim()
        ? exportOptions.customOutputStem
        : undefined,
    })
  }, [
    activeOutputMime,
    doc?.file.name,
    exportOptions.anonymousFileName,
    exportOptions.customOutputStem,
    exportResult,
    plannedMode,
  ])

  const handleScrubAndVerify = useCallback(async () => {
    if (!doc) return
    setProcessing(true)
    setExportProgress(null)
    setUiError(null)
    try {
      const result = await processFile(doc.file, {
        redactions,
        flattenPdf: exportOptions.flattenPdf || requiresFlatten,
        watermark: exportOptions.watermark.trim() || undefined,
        onProgress: (current, total) => setExportProgress({ current, total }),
        fileName: doc.file.name,
        anonymousFileName: exportOptions.anonymousFileName,
        outputStem: exportOptions.customOutputStem.trim()
          ? exportOptions.customOutputStem
          : undefined,
      })
      if (!result.ok) {
        setUiError({
          kind: 'process',
          reason: result.reason,
          meta: result.meta,
        })
        return
      }

      const report = buildPrivacyReport(doc.before, result.after)
      const nextUrl = URL.createObjectURL(result.blob)
      if (outBytesRef.current) outBytesRef.current.fill(0)
      setExportResult({ output: result, report, url: nextUrl, stale: false })
    } catch {
      setUiError({ kind: 'simple', key: 'unexpectedProcessError' })
    } finally {
      setExportProgress(null)
      setProcessing(false)
    }
  }, [doc, exportOptions, redactions, requiresFlatten])

  const errorMessage = uiError ? renderUiError(uiError, m, locale) : null

  return (
    <div className="min-h-screen bg-canvas text-ink">
      {/* Persistent Top Header */}
      <header className="border-b border-line bg-surface/90 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            {/* Same artwork as public/favicon.svg. Corners come from `rx` alone: a CSS radius
                on top of it would clip the shape. */}
            <svg viewBox="0 0 512 512" aria-hidden="true" className="h-9 w-9 shrink-0">
              <rect width="512" height="512" rx="112" fill="#1C1917" />
              <rect x="112" y="128" width="288" height="56" rx="14" fill="#FAFAF9" />
              <rect x="112" y="216" width="176" height="80" rx="14" fill="#FAFAF9" />
              <rect x="112" y="328" width="288" height="56" rx="14" fill="#78716C" />
              <circle cx="360" cy="256" r="40" fill="#EA580C" />
            </svg>
            <div>
              <span className="text-base font-semibold tracking-tight text-ink">
                {m.common.brandName}
              </span>
              <p className="hidden text-xs text-muted sm:block">{m.header.tagline}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <ZeroUploadBadge />
            {availableLocales.length > 1 && (
              <select
                data-testid="locale-select"
                aria-label={m.common.languageLabel}
                value={locale}
                onChange={(e) => setLocale(e.target.value as Locale)}
                className="h-8 rounded-lg border border-line-strong bg-surface px-2.5 text-xs font-medium text-ink shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
              >
                {availableLocales.map((loc) => (
                  <option key={loc} value={loc}>
                    {LOCALE_LABELS[loc]}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        {!doc ? (
          <div className="mx-auto max-w-3xl">
            <div className="mb-6 text-center">
              <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
                {m.landing.heroTitle}
              </h1>
              <p className="mx-auto mt-2 max-w-2xl text-sm text-ink-soft">
                {m.landing.heroSubtitle}
              </p>
            </div>

            <DropZone
              busy={busyLoading}
              error={errorMessage}
              onFilesSelected={handleFilesSelected}
              onLoadSamplePhoto={() => {
                void (async () => {
                  setBusyLoading(true)
                  try {
                    const sample = await createSampleDirtyPhoto()
                    await loadSingleFile(sample)
                  } catch {
                    setUiError({ kind: 'simple', key: 'samplePhotoFailed' })
                    setBusyLoading(false)
                  }
                })()
              }}
              onLoadSamplePdf={() => {
                void (async () => {
                  setBusyLoading(true)
                  try {
                    const sample = await createSampleDirtyPdf()
                    await loadSingleFile(sample)
                  } catch {
                    setUiError({ kind: 'simple', key: 'samplePdfFailed' })
                    setBusyLoading(false)
                  }
                })()
              }}
            />

            <section
              aria-label={m.landing.guaranteesAriaLabel}
              className="mt-7 grid gap-6 border-t border-line pt-5 sm:grid-cols-3"
            >
              <div>
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <Lock className="h-4 w-4 text-success" aria-hidden="true" />
                  <span>{m.landing.cards.cspTitle}</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">
                  {m.landing.cards.cspBodyBeforeCode}
                  <code className="font-mono text-ink">{m.landing.cards.cspCode}</code>
                  {m.landing.cards.cspBodyMiddleCode}
                  <code className="font-mono text-ink">{m.landing.cards.cspFetchCode}</code>
                  {m.landing.cards.cspBodyAfterCode}
                </p>
              </div>

              <div>
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <EyeOff className="h-4 w-4 text-accent-ink" aria-hidden="true" />
                  <span>{m.landing.cards.pixelTitle}</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">
                  {m.landing.cards.pixelBody}
                </p>
              </div>

              <div>
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <FileCheck className="h-4 w-4 text-ink" aria-hidden="true" />
                  <span>{m.landing.cards.byteTitle}</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">
                  {m.landing.cards.byteBody}
                </p>
              </div>
            </section>

            <LandingFaq />
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {/* Active Document Summary Strip */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 shadow-xs">
              <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                <Badge tone="neutral">{doc.mime}</Badge>
                <h1 className="truncate text-sm font-semibold text-ink">{doc.file.name}</h1>
                <span className="text-xs text-muted">
                  {formatByteSize(doc.bytes.byteLength, locale)} ·{' '}
                  {doc.mime === 'application/pdf'
                    ? m.header.pagesCount(doc.pageCount)
                    : doc.before.imageDimensions
                      ? `${formatNumber(doc.before.imageDimensions.width, locale)} × ${formatNumber(doc.before.imageDimensions.height, locale)} px`
                      : m.header.singlePhoto}
                </span>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={processing}
                onClick={resetAll}
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{m.header.loadAnotherFile}</span>
              </Button>
            </div>

            {errorMessage && (
              <div
                role="alert"
                data-testid="error-banner"
                className="flex items-start gap-3 rounded-xl border border-danger/30 bg-danger-subtle px-4 py-3 text-sm text-danger"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="flex-1">
                  <p className="font-medium">{m.workspace.processingStopped}</p>
                  <p className="mt-0.5 text-xs text-danger/90">{errorMessage}</p>
                </div>
              </div>
            )}

            <div className="grid items-start gap-6 lg:grid-cols-12">
              <div className="min-w-0 lg:col-span-7">
                <RedactWorkspace
                  key={doc.loadId}
                  file={doc.file}
                  bytes={doc.bytes}
                  mime={doc.mime}
                  pageCount={doc.pageCount}
                  pdfHandle={doc.pdfHandle}
                  hasTextLayer={doc.before.hasTextLayer}
                  pdfContentRisks={doc.before.pdfContentRisks}
                  exportOptions={exportOptions}
                  onExportOptionsChange={updateExportOptions}
                  redactions={redactions}
                  onRedactionsChange={handleRedactionsChange}
                  effectiveDownloadFileName={effectiveDownloadFileName}
                  processing={processing}
                  exportProgress={exportProgress}
                  exportResult={exportResult}
                  onScrubAndVerify={() => void handleScrubAndVerify()}
                  onResetFile={resetAll}
                />
              </div>

              <div className="min-w-0 lg:col-span-5">
                <MetadataReportPanel
                  before={doc.before}
                  report={exportResult?.report ?? null}
                  staleReport={exportResult?.stale ?? false}
                  effectiveFileName={effectiveDownloadFileName}
                />
              </div>
            </div>
          </div>
        )}

        <ProFeedback />

        <footer className="mx-auto mt-6 flex max-w-3xl flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-line pt-4 text-xs text-muted">
          <span>{m.footer.copyright}</span>
          <span aria-hidden="true">·</span>
          <span>{m.footer.license}</span>
          <span aria-hidden="true">·</span>
          <a
            data-testid="source-repo-link"
            href="https://github.com/zeroredact/zeroredact"
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2 transition-colors hover:text-ink"
          >
            {m.footer.sourceRepo}
          </a>
        </footer>
      </main>
    </div>
  )
}
