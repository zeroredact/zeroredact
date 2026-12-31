# @zeroredact/core

Client-side metadata scrubbing, pixel-burned redaction, and fail-closed byte verification for PDFs and images (JPEG, PNG, WebP).

## Entry points

- **`@zeroredact/core`**: Full client-side pipeline (`processFile`, `scrubPdf`, `redactPdf`, `stripImage`, `openPdf`, `extractBeforeMetadata`, `configurePdfjsWorker`) plus normalized box/redaction geometry and search-match helpers (`normalizeBox`, `pointInRect`, `boxToPixels`, `boxesMatch`, `boxCovers`, `hitTestBox`, `createDefaultBox`, `moveBox`, `resizeBox`, `repeatBoxOnPages`, `filterUnboxedMatches`, `applySearchMatches`, `findChangedPages`).
- **`@zeroredact/core/verify`**: Server-safe validation and metadata inspection (`verifyCleanBytes`, `validateInputBytes`, `inspectImage`, `inspectPdf`, `scrubPdf`, `extractBeforeMetadata`) with zero `pdfjs-dist` or DOM dependencies.

## Client-side usage

Configure the `pdf.js` worker URL once at app startup (required for `openPdf`, `redactPdf`, and PDF flattening/redaction in browsers):

```ts
import { configurePdfjsWorker, processFile } from '@zeroredact/core'

// Vite example (same-origin asset for strict CSP)
configurePdfjsWorker(async () => {
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  return workerUrl
})

const result = await processFile(file, {
  flattenPdf: true,
  anonymousFileName: true,
  watermark: 'Copy for Landlord X — Dec 2026',
  onProgress: (current, total) => {
    console.log(`Flattening page ${current} of ${total}`)
  },
})
```

### Local PDF text search

`openPdf()` returns a `PdfHandle` with `searchText(query)` for local, zero-AI text search across all pages (lazily caching extracted page text and returning normalized `[0..1]` `Box` coordinates ready for redaction):

```ts
import { openPdf } from '@zeroredact/core'

const pdf = await openPdf(pdfBytes)
try {
  const matches = await pdf.searchText('4491-8820-3917')
  // Each match has { page, text, box } with 0-based page index
} finally {
  await pdf.destroy()
}
```

## Server-side validation usage

Verify uploaded bytes in Node.js (`>=24`) before persisting or forwarding:

```ts
import { verifyCleanBytes } from '@zeroredact/core/verify'

const check = await verifyCleanBytes(uploadedBytes, {
  maxFileBytes: 25 * 1024 * 1024,
  maxPdfPages: 25,
  requireFlattenedPdf: false,
})

if (!check.ok) {
  throw new Error(check.message)
}
```

### Verification scope

`verifyCleanBytes` checks magic-byte MIME type, container header dimensions, known metadata, single-revision PDF structure, forbidden PDF keys, and (when `requireFlattenedPdf: true`) the absence of font/text layers and detected content risks. It does **not** verify visual redaction completeness, and it is intended for privacy-first sharing or intake rather than KYC/fraud pipelines that require unmodified document metadata.
