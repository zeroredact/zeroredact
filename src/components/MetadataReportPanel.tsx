import { useState } from 'react'
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  FileCode2,
  FileText,
  History,
  Layers,
  Link2,
  MapPin,
  ShieldAlert,
  ShieldCheck,
  User,
} from 'lucide-react'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '~/components/ui/card'
import type {
  BeforeMetadataSummary,
  MetadataCategory,
  PrivacyDiffReport,
  TextLayerStatus,
} from '~/types/files'

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

const CATEGORY_META: Record<
  MetadataCategory,
  { label: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  location: { label: 'Location / GPS', Icon: MapPin },
  device: { label: 'Camera & Device', Icon: Camera },
  author: { label: 'Author & Identity', Icon: User },
  timestamps: { label: 'Timestamps', Icon: Clock },
  document: { label: 'Document Info', Icon: FileText },
  revisions: { label: 'Revision History', Icon: History },
  annotations: { label: 'Links & Annotations', Icon: Link2 },
  scripts: { label: 'Scripts & Actions', Icon: Code2 },
  embedded: { label: 'Embedded Content', Icon: Layers },
  other: { label: 'Container Metadata', Icon: FileCode2 },
}

function describeTextLayer(status: TextLayerStatus): string {
  switch (status) {
    case 'removed_flattened':
      return 'Removed (all pages flattened to pixels)'
    case 'preserved_unredacted':
      return 'Preserved (vector text, 0 redaction boxes)'
    case 'none_in_source':
      return 'None in source PDF'
    case 'not_applicable':
      return 'N/A (raster image)'
  }
}

export interface MetadataReportPanelProps {
  before: BeforeMetadataSummary
  report: PrivacyDiffReport | null
  staleReport: boolean
  effectiveFileName?: string
}

export function MetadataReportPanel({
  before,
  report,
  staleReport,
  effectiveFileName,
}: MetadataReportPanelProps) {
  const [copied, setCopied] = useState(false)

  const sensitiveCount = before.fields.filter((f) => f.sensitive).length
  const isPdf = before.mime === 'application/pdf'
  const pdfRisks = before.pdfContentRisks ?? []

  const copySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Ignore clipboard permission restrictions in headless contexts.
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {report && !staleReport && (
        <Card
          data-testid="after-report-panel"
          className="border-success/35 bg-surface ring-1 ring-success/15"
        >
          <CardHeader className="pb-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge tone="success">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Allowlist Byte Check: Verified Clean</span>
              </Badge>
              <span className="text-xs font-medium text-success">
                {report.removedFields.length} {report.removedFields.length === 1 ? 'item' : 'items'}{' '}
                removed → {report.after.remainingMetadataCount} remaining
              </span>
            </div>
            <CardTitle className="mt-1 text-base">Before vs. After Privacy Proof</CardTitle>
            <CardDescription>
              Output bytes passed both container allowlist inspection and metadata re-parsing before
              download was enabled.
            </CardDescription>
          </CardHeader>

          <CardContent className="flex flex-col gap-4">
            <dl className="grid grid-cols-2 gap-2.5 rounded-lg border border-line bg-subtle p-3.5 text-xs">
              <div>
                <dt className="text-muted">Download Filename</dt>
                <dd
                  className="mt-0.5 truncate font-medium text-ink"
                  title={effectiveFileName ?? report.after.fileName}
                >
                  {effectiveFileName ?? report.after.fileName}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Size Change</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {formatByteSize(report.before.byteLength)} →{' '}
                  {formatByteSize(report.after.byteLength)}{' '}
                  <span className="text-muted">
                    ({report.byteDelta >= 0 ? '+' : ''}
                    {formatByteSize(Math.abs(report.byteDelta))})
                  </span>
                </dd>
              </div>
              {report.after.revisionCount !== undefined && (
                <div>
                  <dt className="text-muted">PDF Revisions</dt>
                  <dd className="mt-0.5 font-medium text-ink">
                    {report.before.revisionCount ?? 1} → {report.after.revisionCount} (single clean
                    xref)
                  </dd>
                </div>
              )}
              <div className={report.after.revisionCount !== undefined ? '' : 'col-span-2'}>
                <dt className="text-muted">Text &amp; Layer State</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {describeTextLayer(report.after.textLayerStatus)}
                </dd>
              </div>
            </dl>

            <div className="rounded-lg border border-line bg-subtle/60 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-soft">Output SHA-256 Digest</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={() => void copySha(report.after.sha256)}
                >
                  {copied ? (
                    <>
                      <Check className="h-3 w-3 text-success" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" aria-hidden="true" />
                      <span>Copy</span>
                    </>
                  )}
                </Button>
              </div>
              <code
                data-testid="output-sha256"
                className="mt-1 block break-all font-mono text-[11px] leading-relaxed text-ink"
              >
                {report.after.sha256}
              </code>
            </div>

            {report.removedFields.length > 0 && (
              <div>
                <p className="mb-2 text-xs font-medium text-ink-soft">
                  Eliminated Metadata &amp; Hidden Structures ({report.removedFields.length})
                </p>
                <ul className="max-h-44 space-y-1.5 overflow-y-auto pr-1 text-xs">
                  {report.removedFields.map((field) => (
                    <li
                      key={field.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-line bg-subtle/50 px-2.5 py-1.5"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="font-medium text-ink-soft line-through">
                          {field.label}:
                        </span>{' '}
                        <span className="truncate text-muted line-through">{field.value}</span>
                      </div>
                      <Badge tone="success" className="shrink-0 text-[10px]">
                        Stripped
                      </Badge>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card data-testid="before-metadata-panel">
        <CardHeader className="pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {before.fields.length > 0 || !before.rawInspection.ok ? (
              <Badge tone={sensitiveCount > 0 ? 'danger' : 'warning'}>
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {before.fields.length} hidden {before.fields.length === 1 ? 'item' : 'items'}{' '}
                  detected
                </span>
              </Badge>
            ) : (
              <Badge tone="success">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>0 metadata tags detected</span>
              </Badge>
            )}

            {sensitiveCount > 0 && (
              <span className="text-xs font-medium text-danger">
                {sensitiveCount} high-sensitivity PII / tracking{' '}
                {sensitiveCount === 1 ? 'tag' : 'tags'}
              </span>
            )}
          </div>

          <CardTitle className="mt-1 text-base">
            Original File Metadata (&ldquo;Before&rdquo;)
          </CardTitle>
          <CardDescription>
            Byte-level scan of <span className="font-medium text-ink">{before.fileName}</span> (
            {formatByteSize(before.byteLength)}
            {before.imageDimensions
              ? ` · ${before.imageDimensions.width} × ${before.imageDimensions.height} px`
              : ''}
            {isPdf ? ` · ${before.pageCount} ${before.pageCount === 1 ? 'page' : 'pages'}` : ''}).
          </CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-3">
          {isPdf && (
            <div className="flex flex-wrap gap-2 rounded-lg border border-line bg-subtle px-3 py-2 text-xs text-ink-soft">
              <span>
                Revisions: <strong className="text-ink">{before.revisionCount ?? 1}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Embedded JPEGs w/ EXIF:{' '}
                <strong className="text-ink">{before.dirtyEmbeddedJpegCount ?? 0}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Text Layer:{' '}
                <strong className="text-ink">
                  {before.hasTextLayer ? 'Present (selectable)' : 'None detected'}
                </strong>
              </span>
            </div>
          )}

          {pdfRisks.length > 0 && (
            <div
              data-testid="pdf-content-risk-banner"
              className="space-y-2 rounded-lg border border-warning/40 bg-warning-subtle p-3 text-xs text-ink"
            >
              <div className="flex items-center gap-1.5 font-semibold text-ink">
                <ShieldAlert className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                <span>Hidden PDF Content Hazards Detected — Flatten Pages Recommended</span>
              </div>
              <ul className="space-y-1.5 pl-5 list-disc text-ink-soft">
                {pdfRisks.map((risk) => (
                  <li key={risk.code}>
                    <strong className="text-ink">{risk.title}:</strong> {risk.detail}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {before.fields.length === 0 ? (
            <div className="rounded-lg border border-line bg-subtle/60 p-4 text-xs text-ink-soft">
              {before.rawInspection.ok ? (
                <p>
                  No EXIF, GPS, XMP, author tags, or hidden revisions were found in this file. You
                  can still flatten pages or draw pixel-burned redaction boxes.
                </p>
              ) : (
                <p>
                  Non-allowlisted container segment detected ({before.rawInspection.detail}).
                  Scrubbing will strip it completely.
                </p>
              )}
            </div>
          ) : (
            <ul className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
              {before.fields.map((field) => {
                const meta = CATEGORY_META[field.category]
                const Icon = meta.Icon
                return (
                  <li
                    key={field.id}
                    className="rounded-lg border border-line bg-subtle/40 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 font-medium text-ink">
                        <Icon className="h-3.5 w-3.5 shrink-0 text-ink-soft" aria-hidden="true" />
                        <span>{field.label}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {field.source && (
                          <span className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted">
                            {field.source}
                          </span>
                        )}
                        {field.sensitive && (
                          <Badge tone="danger" className="px-2 py-0 text-[10px]">
                            Sensitive
                          </Badge>
                        )}
                      </div>
                    </div>
                    <p className="mt-1.5 break-words font-mono text-xs text-ink-soft">
                      {field.value}
                    </p>
                  </li>
                )
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
