import { useEffect, useRef, useState } from 'react'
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
import { formatByteSize, formatNumber, translateMetadataLabel } from '~/i18n'
import { useI18n } from '~/i18n/context'
import type {
  BeforeMetadataSummary,
  MetadataCategory,
  PdfContentRisk,
  PrivacyDiffReport,
} from '@zeroredact/core'

const CATEGORY_ICONS: Record<MetadataCategory, React.ComponentType<{ className?: string }>> = {
  location: MapPin,
  device: Camera,
  author: User,
  timestamps: Clock,
  document: FileText,
  revisions: History,
  annotations: Link2,
  scripts: Code2,
  embedded: Layers,
  other: FileCode2,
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
  const { locale, m } = useI18n()
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const sensitiveCount = before.fields.filter((f) => f.sensitive).length
  const isPdf = before.mime === 'application/pdf'
  const pdfRisks = before.pdfContentRisks ?? []

  const copySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      setCopied(true)
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopied(false)
      }, 1800)
    } catch {
      // Ignore clipboard permission restrictions in headless contexts.
    }
  }

  const renderRiskCopy = (risk: PdfContentRisk): { title: string; detail: string } => {
    if (risk.code === 'cropped_pages') {
      const pagesLabel = risk.pages && risk.pages.length > 0 ? risk.pages.join(', ') : '1'
      return m.risks.cropped_pages(pagesLabel)
    }
    return m.risks[risk.code]()
  }

  const isScrubOnlyPdf =
    report?.after.mode === 'scrub_only' && report.after.mime === 'application/pdf'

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
                <span>
                  {isScrubOnlyPdf ? m.report.scrubbedMetadataBadge : m.report.verifiedCleanBadge}
                </span>
              </Badge>
              <span className="text-xs font-medium text-success">
                {m.report.itemsRemoved(
                  report.removedFields.length,
                  report.after.remainingMetadataCount,
                )}
              </span>
            </div>
            <CardTitle className="mt-1 text-base">{m.report.afterTitle}</CardTitle>
            <CardDescription>
              {isScrubOnlyPdf ? m.report.afterDescScrubOnly : m.report.afterDesc}
            </CardDescription>
          </CardHeader>

          <CardContent className="flex flex-col gap-4">
            <dl className="grid grid-cols-2 gap-2.5 rounded-lg border border-line bg-subtle p-3.5 text-xs">
              <div>
                <dt className="text-muted">{m.report.downloadFilenameLabel}</dt>
                <dd
                  className="mt-0.5 truncate font-medium text-ink"
                  title={effectiveFileName ?? report.after.fileName}
                >
                  {effectiveFileName ?? report.after.fileName}
                </dd>
              </div>
              <div>
                <dt className="text-muted">{m.report.sizeChangeLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {formatByteSize(report.before.byteLength, locale)} →{' '}
                  {formatByteSize(report.after.byteLength, locale)}{' '}
                  <span className="text-muted">
                    ({report.byteDelta > 0 ? '+' : report.byteDelta < 0 ? '-' : ''}
                    {formatByteSize(Math.abs(report.byteDelta), locale)})
                  </span>
                </dd>
              </div>
              {report.after.revisionCount !== undefined && (
                <div>
                  <dt className="text-muted">{m.report.pdfRevisionsLabel}</dt>
                  <dd className="mt-0.5 font-medium text-ink">
                    {m.report.revisionsTransition(
                      report.before.revisionCount ?? 1,
                      report.after.revisionCount,
                    )}
                  </dd>
                </div>
              )}
              <div className={report.after.revisionCount !== undefined ? '' : 'col-span-2'}>
                <dt className="text-muted">{m.report.textAndLayerLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {m.textLayer[report.after.textLayerStatus]}
                </dd>
              </div>
            </dl>

            <div className="rounded-lg border border-line bg-subtle/60 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-soft">{m.report.sha256Label}</span>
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
                      <span>{m.report.copied}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" aria-hidden="true" />
                      <span>{m.report.copy}</span>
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
                  {m.report.eliminatedHeading(report.removedFields.length)}
                </p>
                <ul className="max-h-44 divide-y divide-line overflow-y-auto border-t border-line pr-1 text-xs">
                  {report.removedFields.map((field) => (
                    <li key={field.id} className="flex items-center justify-between gap-2 py-2">
                      <div className="min-w-0 flex-1 break-words">
                        <span className="font-medium text-ink-soft line-through">
                          {translateMetadataLabel(m, field)}:
                        </span>{' '}
                        <span className="text-muted line-through">{field.value}</span>
                      </div>
                      <span className="shrink-0 text-[11px] font-medium text-success">
                        {m.report.strippedBadge}
                      </span>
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
                <span>{m.report.hiddenItemsDetected(before.fields.length)}</span>
              </Badge>
            ) : (
              <Badge tone="success">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{m.report.zeroMetadataDetected}</span>
              </Badge>
            )}

            {sensitiveCount > 0 && (
              <span className="text-xs font-medium text-danger">
                {m.report.sensitiveTagsCount(sensitiveCount)}
              </span>
            )}
          </div>

          <CardTitle className="mt-1 text-base">{m.report.beforeTitle}</CardTitle>
          <CardDescription>
            {m.report.beforeScanPrefix}{' '}
            <span className="font-medium text-ink">{before.fileName}</span> (
            {formatByteSize(before.byteLength, locale)}
            {before.imageDimensions
              ? ` · ${formatNumber(before.imageDimensions.width, locale)} × ${formatNumber(before.imageDimensions.height, locale)} px`
              : ''}
            {isPdf ? ` · ${m.header.pagesCount(before.pageCount)}` : ''}).
          </CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-3">
          {/* None of these counts can be known while a file is encrypted. */}
          {isPdf && !pdfRisks.some((r) => r.code === 'encrypted') && (
            <div className="flex flex-wrap gap-2 rounded-lg border border-line bg-subtle px-3 py-2 text-xs text-ink-soft">
              <span>
                {m.report.revisionsLabel}{' '}
                <strong className="text-ink">{before.revisionCount ?? 1}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {m.report.embeddedJpegsLabel}{' '}
                <strong className="text-ink">{before.dirtyEmbeddedJpegCount ?? 0}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {m.report.textLayerLabel}{' '}
                <strong className="text-ink">
                  {before.hasTextLayer ? m.report.textLayerPresent : m.report.textLayerNone}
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
                <span>{m.report.hazardsBannerTitle}</span>
              </div>
              <ul className="list-disc space-y-1.5 pl-5 text-ink-soft">
                {pdfRisks.map((risk) => {
                  const localized = renderRiskCopy(risk)
                  return (
                    <li key={risk.code}>
                      <strong className="text-ink">{localized.title}:</strong> {localized.detail}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          {before.fields.length === 0 ? (
            <div className="rounded-lg border border-line bg-subtle/60 p-4 text-xs text-ink-soft">
              {before.rawInspection.ok ? (
                <p>{m.report.cleanInputNote}</p>
              ) : (
                <p>{m.report.nonAllowlistedSegment(before.rawInspection.detail)}</p>
              )}
            </div>
          ) : (
            <ul className="max-h-[420px] divide-y divide-line overflow-y-auto border-t border-line pr-1">
              {before.fields.map((field) => {
                const Icon = CATEGORY_ICONS[field.category]
                const categoryTitle = m.categories[field.category]
                return (
                  <li key={field.id} className="py-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div
                        className="flex items-center gap-1.5 font-medium text-ink"
                        title={categoryTitle}
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0 text-ink-soft" aria-hidden="true" />
                        <span>{translateMetadataLabel(m, field)}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {field.source && (
                          <span className="font-mono text-[11px] text-muted">{field.source}</span>
                        )}
                        {field.sensitive && (
                          <span className="text-[11px] font-medium text-danger">
                            {m.report.sensitiveBadge}
                          </span>
                        )}
                      </div>
                    </div>
                    <p className="mt-1 break-words font-mono text-xs text-ink-soft">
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
