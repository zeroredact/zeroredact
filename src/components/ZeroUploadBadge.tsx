import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Plane,
  ShieldCheck,
  WifiOff,
  X,
} from 'lucide-react'
import { Button } from '~/components/ui/button'
import { useI18n } from '~/i18n/context'
import {
  SW_HTTP_CSP,
  ZERO_UPLOAD_CSP,
  getSwStatus,
  subscribeSwStatus,
  type SwStatus,
} from '~/lib/pwa'

const SOURCE_REPO_URL = 'https://github.com/GabrielViau/zero-redact'
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function ZeroUploadBadge() {
  const { m } = useI18n()
  const [swStatus, setSwStatus] = useState<SwStatus>(() => getSwStatus())
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  )
  const [open, setOpen] = useState(false)
  const dialogTitleId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    const unsub = subscribeSwStatus(setSwStatus)
    const onOnline = () => setOnline(true)
    const onOffline = () => setOnline(false)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      unsub()
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  useEffect(() => {
    if (!open) {
      if (wasOpenRef.current) {
        wasOpenRef.current = false
        triggerRef.current?.focus()
      }
      return
    }

    wasOpenRef.current = true
    ;(closeButtonRef.current ?? dialogRef.current)?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
        return
      }
      if (e.key !== 'Tab') return

      const dialog = dialogRef.current
      if (!dialog) return
      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.offsetParent !== null || el.getClientRects().length > 0)
      if (focusables.length === 0) {
        e.preventDefault()
        dialog.focus()
        return
      }

      const first = focusables[0]!
      const last = focusables[focusables.length - 1]!
      const active = document.activeElement as HTMLElement | null
      if (e.shiftKey) {
        if (!active || active === first || !dialog.contains(active)) {
          e.preventDefault()
          last.focus()
        }
      } else if (!active || active === last || !dialog.contains(active)) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // Only claim offline support once it's true; otherwise show no status at all.
  const status = !online
    ? m.header.statusOffline
    : swStatus === 'ready'
      ? m.header.statusCacheReady
      : null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-testid="zero-upload-badge"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="inline-flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-full border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink shadow-xs transition-colors hover:bg-subtle focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:outline-none"
      >
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
        <span>{m.header.badgeText}</span>
        <span className="text-ink-soft underline underline-offset-2">{m.header.verifyButton}</span>
        {status && (
          <span className="inline-flex items-center gap-1 border-l border-line pl-2 text-ink-soft">
            {online ? (
              <CheckCircle2 className="h-3 w-3 text-success" aria-hidden="true" />
            ) : (
              <WifiOff className="h-3 w-3 text-accent-ink" aria-hidden="true" />
            )}
            <span>{status}</span>
          </span>
        )}
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-[1px]"
            onClick={(e) => {
              if (e.target === e.currentTarget) setOpen(false)
            }}
          >
            <div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={dialogTitleId}
              tabIndex={-1}
              className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-line bg-surface p-6 shadow-card focus:outline-none"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>{m.modal.eyebrow}</span>
                  </div>
                  <h2 id={dialogTitleId} className="mt-1 text-lg font-semibold text-ink">
                    {m.modal.title}
                  </h2>
                </div>
                <Button asChild variant="ghost" size="sm">
                  <button
                    ref={closeButtonRef}
                    type="button"
                    aria-label={m.modal.closeAriaLabel}
                    onClick={() => setOpen(false)}
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </Button>
              </div>

              <p className="mt-2 text-sm text-ink-soft">{m.modal.intro}</p>

              <div className="mt-4 space-y-3 text-sm">
                <div className="rounded-lg border border-line bg-subtle p-3.5">
                  <p className="font-medium text-ink">{m.modal.step1Title}</p>
                  <p className="mt-1 text-xs text-ink-soft">
                    {m.modal.step1BeforeKbd}
                    <kbd className="rounded border border-line bg-surface px-1">⌥⌘I</kbd>
                    {m.modal.step1Or}
                    <kbd className="rounded border border-line bg-surface px-1">F12</kbd>
                    {m.modal.step1BeforeNetwork}
                    <strong>{m.modal.step1NetworkLabel}</strong>
                    {m.modal.step1BeforeWorker}
                    <code className="font-mono text-ink">pdf.worker.min-*.mjs</code>
                    {m.modal.step1BeforeHeader}
                    <code className="font-mono text-ink">Content-Security-Policy</code>
                    {m.modal.step1BeforeCspValue}
                    <code className="font-mono text-ink">{m.landing.cards.cspCode}</code>
                    {m.modal.step1AfterCspValue}
                    <code className="font-mono text-ink">&lt;meta&gt;</code>
                    {m.modal.step1MetaNote}
                    <strong>{m.modal.step1ZeroRequests}</strong>
                    {m.modal.step1End}
                  </p>
                </div>

                <div className="rounded-lg border border-line bg-subtle p-3.5">
                  <p className="flex items-center gap-1.5 font-medium text-ink">
                    <Plane className="h-4 w-4 text-accent-ink" aria-hidden="true" />
                    <span>{m.modal.step2Title}</span>
                  </p>
                  <p className="mt-1 text-xs text-ink-soft">
                    {m.modal.step2BeforeOffline}
                    <strong>{m.modal.step2OfflineBold}</strong>
                    {m.modal.step2AfterOffline}
                  </p>
                </div>

                <div className="rounded-lg border border-warning/30 bg-warning-subtle/60 p-3.5">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                    <AlertTriangle className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
                    <span>{m.modal.limitsTitle}</span>
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-ink-soft">
                    {m.modal.limitsPrefix}
                    <code className="font-mono text-ink">{m.landing.cards.cspCode}</code>
                    {m.modal.limitsMid1}
                    <code className="font-mono text-ink">fetch</code>,{' '}
                    <code className="font-mono text-ink">XMLHttpRequest</code>,{' '}
                    <code className="font-mono text-ink">WebSocket</code>,{' '}
                    <code className="font-mono text-ink">EventSource</code>
                    {m.modal.limitsAnd}
                    <code className="font-mono text-ink">sendBeacon</code>
                    {m.modal.limitsMid2}
                    <code className="font-mono text-ink">RTCPeerConnection</code>
                    {m.modal.limitsSuffix}
                  </p>
                </div>

                <div>
                  <p className="text-xs font-medium tracking-wide text-muted uppercase">
                    {m.modal.appWorkerCspHeading}
                  </p>
                  <pre className="mt-1.5 overflow-x-auto rounded-lg border border-line bg-ink p-3 font-mono text-xs leading-relaxed text-canvas">
                    {ZERO_UPLOAD_CSP}
                  </pre>
                  <p className="mt-2 text-xs font-medium tracking-wide text-muted uppercase">
                    {m.modal.swCspHeading}
                  </p>
                  <pre className="mt-1.5 overflow-x-auto rounded-lg border border-line bg-ink p-2.5 font-mono text-xs leading-relaxed text-canvas">
                    {SW_HTTP_CSP}
                  </pre>
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                <a
                  data-testid="modal-source-repo-link"
                  href={SOURCE_REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-accent-ink underline underline-offset-2 hover:text-ink"
                >
                  <span>{m.modal.sourceRepoLink}</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
                <Button type="button" onClick={() => setOpen(false)}>
                  {m.modal.done}
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
