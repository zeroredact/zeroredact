// Lazy loaders for pdf-lib and pdf.js. Both run strictly in the client without external network calls.
// In the browser, the pdf.js worker is bound to Vite's bundled same-origin asset URL so `worker-src 'self'`
// and `connect-src 'none'` are satisfied with zero CDN traffic.

export const loadPdfLib = () =>
  import.meta.env.SSR ? Promise.reject(new Error('pdf-lib is browser-only')) : import('pdf-lib')

export const loadPdfjs = async () => {
  if (import.meta.env.SSR) throw new Error('pdf.js is browser-only')
  const pdfjs = await import('pdfjs-dist')
  if (typeof window !== 'undefined') {
    const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
  }
  return pdfjs
}
