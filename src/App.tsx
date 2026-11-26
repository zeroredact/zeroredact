import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, EyeOff, FileCheck, Lock, RotateCcw } from 'lucide-react'
import { DropZone } from '~/components/DropZone'
import { MetadataReportPanel, formatByteSize } from '~/components/MetadataReportPanel'
import { RedactWorkspace } from '~/components/RedactWorkspace'
import { ZeroUploadBadge } from '~/components/ZeroUploadBadge'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import {
  createSampleDirtyPdf,
  createSampleDirtyPhoto,
  inspectImage,
  inspectPdf,
  openPdf,
  processFile,
  sniffMime,
} from '~/lib/files'
import { buildPrivacyReport, extractBeforeMetadata } from '~/lib/metadata'
import {
  FREE_MAX_PDF_PAGES,
  MAX_FILE_BYTES,
  MAX_FILE_MB,
  isImageMime,
  type BeforeMetadataSummary,
  type PrivacyDiffReport,
  type ProcessFileOutput,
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
  const [processedOutput, setProcessedOutput] = useState<ProcessFileOutput | null>(null)
  const [privacyReport, setPrivacyReport] = useState<PrivacyDiffReport | null>(null)
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null)
  const [staleOutput, setStaleOutput] = useState(false)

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

  const resetAll = useCallback(() => {
    clearOutputUrl()
    setDoc(null)
    setRedactions({})
    setProcessedOutput(null)
    setPrivacyReport(null)
    setStaleOutput(false)
    setError(null)
  }, [clearOutputUrl])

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
        const mime = sniffMime(bytes)
        if (!mime) {
          setError(
            'Unsupported file format. ZeroRedact accepts PDF, JPEG, PNG, and WebP files (verified by magic bytes).',
          )
          return
        }

        let pageCount = 1
        if (mime === 'application/pdf') {
          if (looksEncryptedPdf(bytes)) {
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
            setError(
              `This PDF has ${pageCount} pages. The Free version supports PDFs up to ${FREE_MAX_PDF_PAGES} pages.`,
            )
            return
          }
        } else {
          try {
            const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
            bmp.close()
          } catch {
            setError('Could not decode this image file. It may be corrupted or unsupported.')
            return
          }
        }

        const rawInspection = isImageMime(mime) ? inspectImage(bytes, mime) : inspectPdf(bytes)
        const before = await extractBeforeMetadata(bytes, {
          mime,
          fileName: file.name,
          rawInspection,
        })

        clearOutputUrl()
        setProcessedOutput(null)
        setPrivacyReport(null)
        setStaleOutput(false)
        setRedactions({})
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
    [clearOutputUrl],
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

  const handleRedactionsChange = useCallback(
    (next: Redactions) => {
      setRedactions(next)
      if (processedOutput) {
        clearOutputUrl()
        setStaleOutput(true)
      }
    },
    [clearOutputUrl, processedOutput],
  )

  const handleScrubAndVerify = useCallback(async () => {
    if (!doc) return
    setProcessing(true)
    setError(null)
    try {
      const result = await processFile(doc.file, {
        redactions,
        fileName: doc.file.name,
      })
      if (!result.ok) {
        setError(result.message)
        return
      }

      const report = buildPrivacyReport(doc.before, result.after)
      const nextUrl = URL.createObjectURL(result.blob)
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
  }, [doc, redactions])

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
                Zero-upload PDF &amp; photo metadata scrubber and pixel-burned redactor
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
                flattens, and byte-verifies your file entirely inside your browser.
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
                  <span>Network Locked Off</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">
                  Enforced via{' '}
                  <code className="font-mono text-ink">connect-src &apos;none&apos;</code>. Zero
                  XHR, fetch, WebSocket, or analytics calls can leave this page.
                </p>
              </div>

              <div className="rounded-xl border border-line bg-surface p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <EyeOff className="h-4 w-4 text-accent-ink" aria-hidden="true" />
                  <span>Pixel-Burned Redaction</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">
                  Redacted PDFs are rasterized to pixels and rebuilt as image-only documents with
                  zero underlying font or text layers left to copy.
                </p>
              </div>

              <div className="rounded-xl border border-line bg-surface p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <FileCheck className="h-4 w-4 text-ink" aria-hidden="true" />
                  <span>Byte-Allowlist Verified</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">
                  Every output JPEG and PDF — including embedded JPEG streams — is verified against
                  a strict binary allowlist before download unlocks.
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
                  redactions={redactions}
                  onRedactionsChange={handleRedactionsChange}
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
                />
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
