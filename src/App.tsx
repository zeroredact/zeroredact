import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, EyeOff, FileCheck, Lock, RotateCcw } from 'lucide-react'
import { DropZone } from '~/components/DropZone'
import { MetadataReportPanel, formatByteSize } from '~/components/MetadataReportPanel'
import { RedactWorkspace } from '~/components/RedactWorkspace'
import { ZeroUploadBadge } from '~/components/ZeroUploadBadge'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import {
  buildOutputFileName,
  countBoxes,
  createSampleDirtyPdf,
  createSampleDirtyPhoto,
  inspectImage,
  inspectPdf,
  openPdf,
  processFile,
  validateInputBytes,
} from '~/lib/files'
import { buildPrivacyReport, extractBeforeMetadata } from '~/lib/metadata'
import {
  FREE_MAX_PDF_PAGES,
  MAX_FILE_BYTES,
  MAX_FILE_MB,
  isImageMime,
  type BeforeMetadataSummary,
  type OutputMime,
  type PrivacyDiffReport,
  type ProcessFileOutput,
  type ProcessingMode,
  type Redactions,
  type SupportedMime,
} from '~/types/files'

interface LoadedDocument {
  loadId: number
  file: File
  bytes: Uint8Array
  mime: SupportedMime
  pageCount: number
  before: BeforeMetadataSummary
}

function looksEncryptedPdf(bytes: Uint8Array): boolean {
  const text = new TextDecoder('latin1').decode(bytes)
  return /(?:trailer|<<)[\s\S]{0,4096}\/Encrypt\s+\d+\s+\d+\s+R/.test(text)
}

export function App() {
  const [busyLoading, setBusyLoading] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [doc, setDoc] = useState<LoadedDocument | null>(null)
  const [redactions, setRedactions] = useState<Redactions>({})
  const [flattenPdf, setFlattenPdf] = useState(false)
  const [anonymousFileName, setAnonymousFileName] = useState(true)
  const [customOutputStem, setCustomOutputStem] = useState('')

  const [processedOutput, setProcessedOutput] = useState<ProcessFileOutput | null>(null)
  const [privacyReport, setPrivacyReport] = useState<PrivacyDiffReport | null>(null)
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null)
  const [staleOutput, setStaleOutput] = useState(false)

  // Keep refs to active byte buffers so reset/replace can zero sensitive plaintext in JS heap.
  const docBytesRef = useRef<Uint8Array | null>(null)
  const outBytesRef = useRef<Uint8Array | null>(null)

  useEffect(() => {
    docBytesRef.current = doc?.bytes ?? null
  }, [doc])

  useEffect(() => {
    outBytesRef.current = processedOutput?.bytes ?? null
  }, [processedOutput])

  // Revoke object URL whenever replaced or unmounted.
  useEffect(() => {
    return () => {
      if (downloadUrl) URL.revokeObjectURL(downloadUrl)
    }
  }, [downloadUrl])

  const clearOutputUrl = useCallback(() => {
    setDownloadUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev)
      return null
    })
  }, [])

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
    clearOutputUrl()
    zeroActiveBuffers()
    setDoc(null)
    setRedactions({})
    setFlattenPdf(false)
    setAnonymousFileName(true)
    setCustomOutputStem('')
    setProcessedOutput(null)
    setPrivacyReport(null)
    setStaleOutput(false)
    setError(null)
  }, [clearOutputUrl, zeroActiveBuffers])

  const loadSingleFile = useCallback(
    async (file: File) => {
      setBusyLoading(true)
      setError(null)

      try {
        if (file.size === 0) {
          setError('This file is empty (0 bytes). Choose a non-empty PDF, JPEG, PNG, or WebP file.')
          return
        }
        if (file.size > MAX_FILE_BYTES) {
          setError(
            `This file is ${formatByteSize(file.size)}, which exceeds the ${MAX_FILE_MB} MB Free-tier limit.`,
          )
          return
        }

        const bytes = new Uint8Array(await file.arrayBuffer())
        // Validates magic bytes AND checks image header dimensions BEFORE any pixel decode!
        const validated = validateInputBytes(bytes)
        if (!validated.ok) {
          bytes.fill(0)
          setError(validated.message)
          return
        }
        const { mime } = validated

        let pageCount = 1
        if (mime === 'application/pdf') {
          if (looksEncryptedPdf(bytes)) {
            bytes.fill(0)
            setError(
              'Encrypted or password-protected PDFs cannot be scrubbed. Unlock the PDF locally first, then try again.',
            )
            return
          }

          let pdfHandle: Awaited<ReturnType<typeof openPdf>> | null = null
          try {
            pdfHandle = await openPdf(bytes)
            pageCount = pdfHandle.pageCount
          } catch (err) {
            bytes.fill(0)
            const msg = err instanceof Error ? err.message.toLowerCase() : ''
            if (msg.includes('password') || msg.includes('encrypt')) {
              setError(
                'Encrypted or password-protected PDFs cannot be scrubbed. Unlock the PDF locally first, then try again.',
              )
            } else {
              setError('This PDF could not be read. It may be corrupted or truncated.')
            }
            return
          } finally {
            if (pdfHandle) await pdfHandle.destroy()
          }

          if (pageCount > FREE_MAX_PDF_PAGES) {
            bytes.fill(0)
            setError(
              `This PDF has ${pageCount} pages. The Free version supports PDFs up to ${FREE_MAX_PDF_PAGES} pages.`,
            )
            return
          }
        }

        const rawInspection = isImageMime(mime) ? inspectImage(bytes, mime) : inspectPdf(bytes)
        const before = await extractBeforeMetadata(bytes, {
          mime,
          fileName: file.name,
          rawInspection,
        })

        // Auto-select Flatten Pages mode whenever PDF has hidden content risks (layers, crops, OCR, masks).
        const hasRisks = (before.pdfContentRisks?.length ?? 0) > 0

        clearOutputUrl()
        zeroActiveBuffers()
        setProcessedOutput(null)
        setPrivacyReport(null)
        setStaleOutput(false)
        setRedactions({})
        setFlattenPdf(hasRisks)
        setAnonymousFileName(true)
        setCustomOutputStem('')
        setDoc((prev) => ({
          loadId: (prev?.loadId ?? 0) + 1,
          file,
          bytes,
          mime,
          pageCount: before.pageCount || pageCount,
          before,
        }))
      } finally {
        setBusyLoading(false)
      }
    },
    [clearOutputUrl, zeroActiveBuffers],
  )

  const handleFilesSelected = useCallback(
    (files: File[]) => {
      if (files.length > 1) {
        setError(
          `You dropped ${files.length} files. The Free version processes 1 file at a time — please select a single photo or PDF.`,
        )
        return
      }
      const first = files[0]
      if (first) void loadSingleFile(first)
    },
    [loadSingleFile],
  )

  const markOutputStale = useCallback(() => {
    if (processedOutput) {
      clearOutputUrl()
      setStaleOutput(true)
    }
  }, [clearOutputUrl, processedOutput])

  const handleRedactionsChange = useCallback(
    (next: Redactions) => {
      setRedactions(next)
      markOutputStale()
    },
    [markOutputStale],
  )

  const handleFlattenPdfChange = useCallback(
    (next: boolean) => {
      setFlattenPdf(next)
      markOutputStale()
    },
    [markOutputStale],
  )

  const activeOutputMime: OutputMime =
    doc && !isImageMime(doc.mime) ? 'application/pdf' : 'image/jpeg'
  const totalBoxes = countBoxes(redactions)
  const requiresFlatten = (doc?.before.pdfContentRisks ?? []).some((r) => r.requiresFlatten)
  const plannedMode: ProcessingMode =
    totalBoxes > 0
      ? 'pixel_redact'
      : doc && !isImageMime(doc.mime) && (flattenPdf || requiresFlatten)
        ? 'flatten_clean'
        : 'scrub_only'

  const effectiveDownloadFileName = useMemo(() => {
    const mode = processedOutput && !staleOutput ? processedOutput.mode : plannedMode
    return buildOutputFileName(doc?.file.name, activeOutputMime, mode, {
      anonymousFileName,
      outputStem: customOutputStem.trim() ? customOutputStem : undefined,
    })
  }, [
    activeOutputMime,
    anonymousFileName,
    customOutputStem,
    doc?.file.name,
    plannedMode,
    processedOutput,
    staleOutput,
  ])

  const handleScrubAndVerify = useCallback(async () => {
    if (!doc) return
    setProcessing(true)
    setError(null)
    try {
      const result = await processFile(doc.file, {
        redactions,
        flattenPdf: flattenPdf || requiresFlatten,
        fileName: doc.file.name,
        anonymousFileName,
        outputStem: customOutputStem.trim() ? customOutputStem : undefined,
      })
      if (!result.ok) {
        setError(result.message)
        return
      }

      const report = buildPrivacyReport(doc.before, result.after)
      const nextUrl = URL.createObjectURL(result.blob)
      if (outBytesRef.current) outBytesRef.current.fill(0)
      setDownloadUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev)
        return nextUrl
      })
      setProcessedOutput(result)
      setPrivacyReport(report)
      setStaleOutput(false)
    } catch {
      setError('An unexpected error occurred while scrubbing and verifying this file.')
    } finally {
      setProcessing(false)
    }
  }, [anonymousFileName, customOutputStem, doc, flattenPdf, redactions, requiresFlatten])

  return (
    <div className="min-h-screen bg-canvas text-ink">
      {/* Persistent Top Header */}
      <header className="border-b border-line bg-surface/90 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <svg viewBox="0 0 512 512" aria-hidden="true" className="h-8 w-8 shrink-0 rounded-lg">
              <rect
                x="12"
                y="12"
                width="488"
                height="488"
                rx="108"
                fill="#FAFAF9"
                stroke="#D6D3D1"
                strokeWidth="20"
              />
              <rect x="116" y="132" width="280" height="52" rx="12" fill="#1C1917" />
              <rect x="116" y="218" width="208" height="76" rx="12" fill="#1C1917" />
              <rect x="116" y="328" width="280" height="52" rx="12" fill="#E7E5E4" />
              <circle cx="368" cy="256" r="32" fill="#EA580C" />
            </svg>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-semibold tracking-tight text-ink">ZeroRedact</span>
                <Badge tone="neutral" className="text-[11px]">
                  Free Edition
                </Badge>
              </div>
              <p className="hidden text-xs text-muted sm:block">
                Local PDF &amp; photo metadata scrubber, page flattener, and pixel-burned redactor
              </p>
            </div>
          </div>

          <ZeroUploadBadge />
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        {!doc ? (
          <div className="mx-auto max-w-3xl">
            <div className="mb-6 text-center">
              <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
                Strip hidden metadata &amp; burn redactions locally
              </h1>
              <p className="mx-auto mt-2 max-w-2xl text-sm text-ink-soft">
                Cloud PDF tools upload your documents to remote servers, and black rectangles drawn
                in desktop preview apps often leave selectable text underneath. ZeroRedact inspects,
                flattens, and byte-verifies your file inside your browser tab.
              </p>
            </div>

            <DropZone
              busy={busyLoading}
              error={error}
              onFilesSelected={handleFilesSelected}
              onLoadSamplePhoto={() => {
                void (async () => {
                  setBusyLoading(true)
                  try {
                    const sample = await createSampleDirtyPhoto()
                    await loadSingleFile(sample)
                  } catch {
                    setError('Could not generate sample photo.')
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
                    setError('Could not generate sample PDF.')
                    setBusyLoading(false)
                  }
                })()
              }}
            />

            <section aria-label="Privacy guarantees" className="mt-6 grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-line bg-surface p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <Lock className="h-4 w-4 text-success" aria-hidden="true" />
                  <span>HTTP CSP + Minimal Codebase</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">
                  HTTP <code className="font-mono text-ink">connect-src &apos;none&apos;</code>{' '}
                  locks down <code className="font-mono text-ink">fetch</code>, XHR, and WebSockets
                  in both the page and PDF worker, backed by a small, auditable local dependency
                  tree with zero WebRTC or external links.
                </p>
              </div>

              <div className="rounded-xl border border-line bg-surface p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <EyeOff className="h-4 w-4 text-accent-ink" aria-hidden="true" />
                  <span>Pixel-Burned &amp; Flattened</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">
                  Flatten or redact PDFs into image-only documents to eliminate hidden layers,
                  cropped-out margins, OCR text, and text under pre-existing rectangles.
                </p>
              </div>

              <div className="rounded-xl border border-line bg-surface p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <FileCheck className="h-4 w-4 text-ink" aria-hidden="true" />
                  <span>Byte-Allowlist Verified</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">
                  Every output JPEG and PDF — including embedded JPEG streams — is re-parsed and
                  checked against a strict binary allowlist before download unlocks.
                </p>
              </div>
            </section>
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {/* Active Document Summary Strip */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 shadow-xs">
              <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                <Badge tone="neutral">{doc.mime}</Badge>
                <h1 className="truncate text-sm font-semibold text-ink">{doc.file.name}</h1>
                <span className="text-xs text-muted">
                  {formatByteSize(doc.bytes.byteLength)} ·{' '}
                  {doc.mime === 'application/pdf'
                    ? `${doc.pageCount} ${doc.pageCount === 1 ? 'page' : 'pages'}`
                    : doc.before.imageDimensions
                      ? `${doc.before.imageDimensions.width} × ${doc.before.imageDimensions.height} px`
                      : 'Single photo'}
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
                <span>Load Another File</span>
              </Button>
            </div>

            {error && (
              <div
                role="alert"
                data-testid="error-banner"
                className="flex items-start gap-3 rounded-xl border border-danger/30 bg-danger-subtle px-4 py-3 text-sm text-danger"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="flex-1">
                  <p className="font-medium">Processing stopped</p>
                  <p className="mt-0.5 text-xs text-danger/90">{error}</p>
                </div>
              </div>
            )}

            <div className="grid items-start gap-6 lg:grid-cols-12">
              <div className="lg:col-span-7">
                <RedactWorkspace
                  key={doc.loadId}
                  file={doc.file}
                  bytes={doc.bytes}
                  mime={doc.mime}
                  pageCount={doc.pageCount}
                  hasTextLayer={doc.before.hasTextLayer}
                  pdfContentRisks={doc.before.pdfContentRisks}
                  flattenPdf={flattenPdf}
                  onFlattenPdfChange={handleFlattenPdfChange}
                  redactions={redactions}
                  onRedactionsChange={handleRedactionsChange}
                  anonymousFileName={anonymousFileName}
                  onAnonymousFileNameChange={setAnonymousFileName}
                  customOutputStem={customOutputStem}
                  onCustomOutputStemChange={setCustomOutputStem}
                  effectiveDownloadFileName={effectiveDownloadFileName}
                  processing={processing}
                  processedOutput={processedOutput}
                  downloadUrl={downloadUrl}
                  staleOutput={staleOutput}
                  onScrubAndVerify={() => void handleScrubAndVerify()}
                  onResetFile={resetAll}
                />
              </div>

              <div className="lg:col-span-5">
                <MetadataReportPanel
                  before={doc.before}
                  report={privacyReport}
                  staleReport={staleOutput}
                  effectiveFileName={effectiveDownloadFileName}
                />
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
