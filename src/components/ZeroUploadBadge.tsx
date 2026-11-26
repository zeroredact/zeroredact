import { useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  Plane,
  ShieldCheck,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react'
import { Button } from '~/components/ui/button'
import {
  SW_HTTP_CSP,
  ZERO_UPLOAD_CSP,
  getSwStatus,
  subscribeSwStatus,
  type SwStatus,
} from '~/lib/pwa'

export function ZeroUploadBadge() {
  const [swStatus, setSwStatus] = useState<SwStatus>(() => getSwStatus())
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  )
  const [open, setOpen] = useState(false)
  const dialogTitleId = useId()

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
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const offlineLabel = !online
    ? 'Airplane / Offline Active'
    : swStatus === 'ready'
      ? 'Offline Cache Ready'
      : 'Local Browser Tab'

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div
          data-testid="zero-upload-badge"
          className="inline-flex items-center gap-2 rounded-full border border-line-strong bg-surface px-3 py-1 text-xs font-medium text-ink shadow-xs"
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
          <span>100% Local · connect-src &apos;none&apos; · Works Offline</span>
          <span className="hidden h-3 w-px bg-line sm:inline-block" aria-hidden="true" />
          <span className="hidden items-center gap-1 text-ink-soft sm:inline-flex">
            {online ? (
              <Wifi className="h-3 w-3 text-success" aria-hidden="true" />
            ) : (
              <WifiOff className="h-3 w-3 text-accent-ink" aria-hidden="true" />
            )}
            <span>{offlineLabel}</span>
          </span>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="verify-zero-upload-btn"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <Lock className="h-3.5 w-3.5 text-ink-soft" aria-hidden="true" />
          <span>Verify Zero-Upload</span>
        </Button>
      </div>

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
              role="dialog"
              aria-modal="true"
              aria-labelledby={dialogTitleId}
              className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-line bg-surface p-6 shadow-card"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>Verifiable Local Processing</span>
                  </div>
                  <h2 id={dialogTitleId} className="mt-1 text-lg font-semibold text-ink">
                    How to Verify Zero-Upload &amp; Security Boundaries
                  </h2>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="Close verification dialog"
                  onClick={() => setOpen(false)}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>

              <p className="mt-2 text-sm text-ink-soft">
                ZeroRedact has no backend server, upload endpoints, or analytics. All PDF and image
                bytes are parsed and rebuilt locally inside your browser tab.
              </p>

              <div className="mt-4 space-y-3 text-sm">
                <div className="rounded-lg border border-line bg-subtle p-3.5">
                  <p className="font-medium text-ink">
                    1. Inspect HTTP Headers &amp; Network Traffic in DevTools
                  </p>
                  <p className="mt-1 text-xs text-ink-soft">
                    Open DevTools (
                    <kbd className="rounded border border-line bg-surface px-1">⌥⌘I</kbd> or{' '}
                    <kbd className="rounded border border-line bg-surface px-1">F12</kbd>) →{' '}
                    <strong>Network</strong>. Verify that both the HTML document and{' '}
                    <code className="font-mono text-ink">pdf.worker.min-*.mjs</code> are served with
                    an HTTP <code className="font-mono text-ink">Content-Security-Policy</code>{' '}
                    header containing{' '}
                    <code className="font-mono text-ink">connect-src &apos;none&apos;</code> (a{' '}
                    <code className="font-mono text-ink">&lt;meta&gt;</code> tag alone does not
                    govern dedicated Web Workers). Clear the log and process a file: you will see{' '}
                    <strong>0 requests</strong>.
                  </p>
                </div>

                <div className="rounded-lg border border-line bg-subtle p-3.5">
                  <p className="flex items-center gap-1.5 font-medium text-ink">
                    <Plane className="h-4 w-4 text-accent-ink" aria-hidden="true" />
                    <span>2. Disconnect Wi-Fi / Turn On Airplane Mode</span>
                  </p>
                  <p className="mt-1 text-xs text-ink-soft">
                    Once the offline cache is ready, turn off Wi-Fi or set DevTools Network to{' '}
                    <strong>Offline</strong>. Reloading, scrubbing, flattening, and redacting work
                    entirely offline.
                  </p>
                </div>

                <div className="rounded-lg border border-warning/30 bg-warning-subtle/60 p-3.5">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                    <AlertTriangle className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
                    <span>What Browser CSP Covers — and What It Cannot</span>
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-ink-soft">
                    HTTP <code className="font-mono text-ink">connect-src &apos;none&apos;</code>{' '}
                    blocks <code className="font-mono text-ink">fetch</code>,{' '}
                    <code className="font-mono text-ink">XMLHttpRequest</code>,{' '}
                    <code className="font-mono text-ink">WebSocket</code>,{' '}
                    <code className="font-mono text-ink">EventSource</code>, and{' '}
                    <code className="font-mono text-ink">sendBeacon</code> in both the page and the
                    PDF worker. Browser CSP cannot block WebRTC STUN UDP probes or top-level page
                    navigations; ZeroRedact addresses those by keeping a minimal, auditable
                    dependency set with zero{' '}
                    <code className="font-mono text-ink">RTCPeerConnection</code> usage and zero
                    external links.
                  </p>
                </div>

                <div>
                  <p className="text-xs font-medium tracking-wide text-muted uppercase">
                    App &amp; Worker HTTP CSP (/*)
                  </p>
                  <pre className="mt-1.5 overflow-x-auto rounded-lg border border-line bg-ink p-3 font-mono text-xs leading-relaxed text-canvas">
                    {ZERO_UPLOAD_CSP}
                  </pre>
                  <p className="mt-2 text-xs font-medium tracking-wide text-muted uppercase">
                    Service Worker HTTP CSP (/sw.js only)
                  </p>
                  <pre className="mt-1.5 overflow-x-auto rounded-lg border border-line bg-ink p-2.5 font-mono text-xs leading-relaxed text-canvas">
                    {SW_HTTP_CSP}
                  </pre>
                </div>
              </div>

              <div className="mt-5 flex justify-end">
                <Button type="button" onClick={() => setOpen(false)}>
                  Done
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
