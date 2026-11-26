import { useEffect, useId, useState } from 'react'
import { CheckCircle2, Lock, Plane, ShieldCheck, Wifi, WifiOff, X } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { ZERO_UPLOAD_CSP, getSwStatus, subscribeSwStatus, type SwStatus } from '~/lib/pwa'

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
      : 'Local Browser Sandbox'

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

      {open && (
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
            className="w-full max-w-xl rounded-xl border border-line bg-surface p-6 shadow-card"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>Browser-Enforced Network Isolation</span>
                </div>
                <h2 id={dialogTitleId} className="mt-1 text-lg font-semibold text-ink">
                  Verify Zero-Upload in 10 Seconds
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
              ZeroRedact has no backend database, no file upload endpoints, and no analytics
              scripts. Your browser enforces a strict Content Security Policy that blocks all
              outbound network connections.
            </p>

            <div className="mt-4 space-y-3 text-sm">
              <div className="rounded-lg border border-line bg-subtle p-3.5">
                <p className="font-medium text-ink">1. Check Browser DevTools → Network</p>
                <p className="mt-1 text-xs text-ink-soft">
                  Open DevTools (
                  <kbd className="rounded border border-line bg-surface px-1">⌥⌘I</kbd> or{' '}
                  <kbd className="rounded border border-line bg-surface px-1">F12</kbd>), switch to
                  the <strong>Network</strong> tab, clear the log, and drop any photo or PDF. You
                  will see <strong>0 requests</strong> during inspection, redaction, and download.
                </p>
              </div>

              <div className="rounded-lg border border-line bg-subtle p-3.5">
                <p className="flex items-center gap-1.5 font-medium text-ink">
                  <Plane className="h-4 w-4 text-accent-ink" aria-hidden="true" />
                  <span>2. Turn On Airplane Mode / Disconnect Wi-Fi</span>
                </p>
                <p className="mt-1 text-xs text-ink-soft">
                  Disable Wi-Fi or set DevTools Network throttling to <strong>Offline</strong>.
                  Every feature — metadata parsing, PDF rasterization, pixel burning, and SHA-256
                  verification — continues to work locally on your device.
                </p>
              </div>

              <div>
                <p className="text-xs font-medium tracking-wide text-muted uppercase">
                  Active Content-Security-Policy
                </p>
                <pre className="mt-1.5 overflow-x-auto rounded-lg border border-line bg-ink p-3 font-mono text-xs leading-relaxed text-canvas">
                  {ZERO_UPLOAD_CSP}
                </pre>
              </div>
            </div>

            <div className="mt-5 flex justify-end">
              <Button type="button" onClick={() => setOpen(false)}>
                Done
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
