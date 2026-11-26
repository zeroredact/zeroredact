/**
 * HTTP Content-Security-Policy served on document, JS, CSS, and Web Worker (`pdf.worker.min.mjs`)
 * responses via `public/_headers`.
 *
 * Important security boundaries:
 * 1. Dedicated Web Workers (`new Worker('/assets/pdf.worker...')`) are governed by the HTTP CSP
 *    header on the worker script response — a `<meta>` tag in `index.html` only covers the main
 *    document and does NOT restrict workers.
 * 2. `/sw.js` is served with `SW_HTTP_CSP` (`connect-src 'self'`) so precaching works without
 *    breaking page loads, while app & worker scripts stay locked to `connect-src 'none'`.
 * 3. Under `connect-src 'none'`, never call `fetch(blobUrl)`; read `File`/`Blob` via
 *    `blob.arrayBuffer()` or `createImageBitmap(blob)`.
 */
export const ZERO_UPLOAD_CSP =
  "default-src 'self'; script-src 'self'; worker-src 'self'; style-src-elem 'self'; style-src-attr 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; media-src 'none'; frame-src 'none'; child-src 'none'; manifest-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'"

export const SW_HTTP_CSP = "default-src 'none'; script-src 'self'; connect-src 'self'"

export type SwStatus = 'unsupported' | 'idle' | 'registering' | 'ready' | 'failed'

let currentSwStatus: SwStatus = 'idle'
const listeners = new Set<(status: SwStatus) => void>()

function notify(status: SwStatus) {
  currentSwStatus = status
  for (const listener of listeners) listener(status)
}

export function getSwStatus(): SwStatus {
  return currentSwStatus
}

export function subscribeSwStatus(listener: (status: SwStatus) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Registers `/sw.js` in production builds (`vite build` / `vite preview`) so the static app
 * works with Wi-Fi / Airplane Mode turned off after initial load. Skipped in `vite dev` so HMR
 * and unbundled modules are never stale-cached.
 */
export async function registerServiceWorker(): Promise<SwStatus> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    notify('unsupported')
    return 'unsupported'
  }
  if (!import.meta.env.PROD) {
    notify('idle')
    return 'idle'
  }
  if (currentSwStatus === 'ready' || currentSwStatus === 'registering') {
    return currentSwStatus
  }

  notify('registering')
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
    // Wait until a worker reaches `activated` (if `install` rejects, `register` or state transition fails).
    const candidate = reg.installing ?? reg.waiting ?? reg.active
    if (!candidate) {
      notify('failed')
      return 'failed'
    }
    if (candidate.state !== 'activated') {
      await new Promise<void>((resolve, reject) => {
        const onStateChange = () => {
          if (candidate.state === 'activated') {
            candidate.removeEventListener('statechange', onStateChange)
            resolve()
          } else if (candidate.state === 'redundant') {
            candidate.removeEventListener('statechange', onStateChange)
            reject(new Error('Service worker installation failed and became redundant'))
          }
        }
        candidate.addEventListener('statechange', onStateChange)
      })
    }
    await navigator.serviceWorker.ready
    notify('ready')
    return 'ready'
  } catch {
    notify('failed')
    return 'failed'
  }
}
