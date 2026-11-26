# ZeroRedact

100% client-side PDF and photo metadata scrubber and pixel-burned redactor.

## Privacy & Security Architecture

- **Verifiable Zero-Upload (`connect-src 'none'`)**: Enforced via `<meta http-equiv="Content-Security-Policy">` in `index.html` and HTTP headers in `public/_headers`. The browser is cryptographically and policy-blocked from opening `fetch`, `XHR`, `WebSocket`, or `EventSource` connections.
- **Offline-Ready PWA**: Self-hosted Inter Variable font and bundled `pdf.js` / `pdf-lib` assets run entirely from same-origin static files and work in Airplane Mode.
- **Byte-Level Verification**: Every scrubbed image (`inspectImage`) and rebuilt PDF (`inspectPdf`) is verified against a strict binary/structural allowlist before download is enabled.
- **Pixel-Burned Redaction**: Drawing redaction boxes rasterizes pages onto `<canvas>`, burns solid `#000` pixels over sensitive regions, zeroes backing canvas memory immediately, and outputs an image-only JPEG or PDF with zero underlying text or font layers.

## Free Version Limits

- **1 file at a time** (JPEG, PNG, WebP, or unencrypted PDF)
- **Up to 5 pages** per PDF
- **Up to 25 MiB** input file size

## Development

```bash
pnpm install
pnpm dev          # Start Vite dev server
pnpm typecheck    # TypeScript strict check
pnpm lint         # ESLint check
pnpm test         # Vitest unit tests
pnpm build        # Production static build + offline SW manifest
pnpm test:e2e     # Playwright Chromium E2E suite against vite preview
```
