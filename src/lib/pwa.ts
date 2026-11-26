/**
 * Exact Content-Security-Policy enforced by `index.html` and `public/_headers`.
 * Note: Under `connect-src 'none'`, never call `fetch(blobUrl)` — always read `File`/`Blob`
 * instances directly with `blob.arrayBuffer()` or `createImageBitmap(blob)`.
 */
export const ZERO_UPLOAD_CSP =
  "default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'"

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
    await navigator.serviceWorker.register('/sw.js', { scope: '/' })
    await navigator.serviceWorker.ready
    notify('ready')
    return 'ready'
  } catch {
    notify('failed')
    return 'failed'
  }
}
