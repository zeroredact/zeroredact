import { ShieldCheck } from 'lucide-react'
import { FREE_MAX_PDF_PAGES, MAX_FILE_MB } from '~/types/files'

export function App() {
  return (
    <main className="mx-auto flex min-h-screen max-w-4xl flex-col justify-center px-6 py-16">
      <div className="rounded-xl border border-line bg-surface p-8 shadow-card">
        <div className="inline-flex items-center gap-2 rounded-full border border-line bg-subtle px-3 py-1 text-xs font-medium text-ink-soft">
          <ShieldCheck className="h-3.5 w-3.5 text-success" aria-hidden="true" />
          <span>100% Local · connect-src &apos;none&apos; · Works Offline</span>
        </div>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight text-ink">ZeroRedact</h1>
        <p className="mt-2 text-sm text-ink-soft">
          Client-side PDF &amp; photo metadata scrubber and pixel-burned redactor. Supports single
          photos (JPEG, PNG, WebP) and PDFs up to {FREE_MAX_PDF_PAGES} pages ({MAX_FILE_MB} MiB
          max).
        </p>
      </div>
    </main>
  )
}
