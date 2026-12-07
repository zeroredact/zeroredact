import type { PdfjsWorkerSrc } from './types.js'

let configuredWorkerSrc: PdfjsWorkerSrc | null = null

/**
 * Configures the `pdf.js` worker URL used by `openPdf` and `redactPdf` in browser environments.
 * Call once at app startup (e.g. in Vite:
 * `configurePdfjsWorker(async () => (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default)`).
 */
export function configurePdfjsWorker(workerSrc: PdfjsWorkerSrc | null): void {
  configuredWorkerSrc = workerSrc
}

export async function loadPdfjs(
  options: { workerSrc?: PdfjsWorkerSrc } = {},
): Promise<typeof import('pdfjs-dist')> {
  const pdfjs = await import('pdfjs-dist')
  if (typeof window !== 'undefined') {
    const source = options.workerSrc ?? configuredWorkerSrc
    if (source) {
      const resolved = typeof source === 'function' ? await source() : source
      if (resolved) pdfjs.GlobalWorkerOptions.workerSrc = resolved
    } else if (!pdfjs.GlobalWorkerOptions.workerSrc) {
      throw new Error(
        'pdf.js worker URL is not configured. Call configurePdfjsWorker(workerUrl) at app startup or pass options.pdfjsWorkerSrc.',
      )
    }
  }
  return pdfjs
}
