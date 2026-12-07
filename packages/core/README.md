# @zeroredact/core

Client-side metadata scrubbing, pixel-burned redaction, and fail-closed byte verification for PDFs and images (JPEG, PNG, WebP).

## Entry points

- **`@zeroredact/core`**: Full client-side pipeline (`processFile`, `scrubPdf`, `redactPdf`, `stripImage`, `openPdf`, `extractBeforeMetadata`, `configurePdfjsWorker`).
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
})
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
