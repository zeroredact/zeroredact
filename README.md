# ZeroRedact

Client-side PDF and photo metadata scrubber, page flattener, and pixel-burned redactor.

## Security & Privacy Architecture

- **HTTP CSP Covering Both Page & Web Workers (`public/_headers`)**:
  - Dedicated Web Workers (`pdf.worker.min-*.mjs`) are **not** governed by `<meta http-equiv="Content-Security-Policy">` tags — they require an HTTP `Content-Security-Policy` response header on the worker script itself.
  - `public/_headers` (and `vite.config.ts` in `pnpm preview`) serves `connect-src 'none'` on `/*` (covering HTML, JS bundles, and `pdf.worker.min-*.mjs`), while detaching and scoping `default-src 'none'; script-src 'self'; connect-src 'self'` strictly to `/sw.js` so offline precaching works without breaking page loads.
- **Honest Browser CSP Boundaries**:
  - HTTP `connect-src 'none'` blocks `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, and `sendBeacon` in both the main document and the `pdf.js` worker.
  - Browser CSP cannot block WebRTC STUN/ICE UDP candidates or top-level page navigations; ZeroRedact addresses those by keeping a minimal, auditable local dependency tree (`react`, `pdf-lib`, `pdfjs-dist`), zero `RTCPeerConnection` usage, and a single external link (the optional feedback form on `tally.so`, opened by the user in a new tab with `noreferrer`; nothing from it is loaded into the app).
- **PDF Hidden-Content Detection & Page Flattening**:
  - **Flatten Pages to Pixels (0 boxes)** and **Pixel-Burned Redaction (≥ 1 box)** rasterize every page onto `<canvas>` and rebuild an image-only PDF with zero fonts, zero selectable text, zero hidden layers, and zero off-crop content.
  - Detects `/OCProperties` (switched-off layers that become visible if metadata-scrubbed without flattening), `CropBox`/`TrimBox` < `MediaBox`, invisible OCR text (`3 Tr`), and masked/alternate images — automatically defaulting to **Flatten Pages** (`scrubPdf` fails closed on `/OCProperties`).
- **Pre-Decode Image Dimension Guardrails**:
  - Reads JPEG (`SOFn`), PNG (`IHDR`), and WebP (`VP8X`/`VP8 `/`VP8L`) dimensions directly from container headers _before_ calling `createImageBitmap`, rejecting > 50 MP or > 12,000 px decompression bombs in `< 0.1 ms` and releasing full-resolution preview bitmaps immediately after painting.
- **PII-Free Generic Filenames**:
  - Defaults to generic download filenames (`redacted-document.pdf`, `flattened-document.pdf`, `clean-photo.jpg`) with an inline custom rename field so sensitive input filenames never leak by default.

## Forms, Signatures & Encrypted PDFs

PDFs with form fields, signatures or markup annotations, and PDFs encrypted with only a permissions
password, can only be **flattened** or redacted. Scrubbing alone would erase visible content or
cannot decrypt the file.

## Browser Limits

- **1 file at a time** (JPEG, PNG, WebP, or a PDF that opens without a password)
- **Up to 25 pages** per PDF
- **Up to 25 MiB** compressed input size (`<= 50 MP` / `12,000 px` per image side)

## Adding a Locale

ZeroRedact uses a zero-dependency, compile-time-typed translation layer under `src/i18n/` (`connect-src 'none'` and offline-PWA safe, zero extra npm packages):

1. Copy `src/i18n/messages/en.ts` to `src/i18n/messages/<locale>.ts` and type it with `satisfies Messages` (from `src/i18n/types.ts`). TypeScript will reject any missing keys or mismatched formatter parameters.
2. Add the locale code to `SUPPORTED_LOCALES`, `LOCALE_LABELS`, `LOCALE_DIR` (`'ltr'` or `'rtl'`), and `DICTIONARIES` in `src/i18n/index.ts`. Once more than one locale is registered, the language switcher automatically appears in the header.

_(Note: `public/fonts/inter-latin-wght.woff2` covers Latin scripts; non-Latin locales automatically fall back to system UI fonts unless additional self-hosted font subsets are bundled.)_

## Development

```bash
pnpm install
pnpm dev          # Start Vite dev server
pnpm typecheck    # TypeScript strict check
pnpm lint         # ESLint check
pnpm test         # Vitest unit tests
pnpm build        # Production static build + content-hashed SW manifest
pnpm preview      # Serve dist/ with public/_headers HTTP CSP applied
pnpm test:e2e     # Playwright Chromium E2E suite against HTTP-CSP preview server
```

## Licensing

ZeroRedact is dual-licensed:

- **Open Source (GNU AGPL v3.0):** Available under the [GNU Affero General Public License v3.0](./LICENSE). You are free to inspect, run, modify, and self-host the code under AGPL-3.0 terms; if you distribute modified versions or offer them over a network, you must make your complete corresponding source code available under the AGPL-3.0.
- **Commercial License:** If you want to embed ZeroRedact's redaction, scrubbing, or upload-verification engine inside a closed-source product or internal workflow without AGPL-3.0 copyleft obligations, a commercial license is available—reach out via the [feedback & SDK form](https://tally.so/r/OQG5vp).

### Contributions

To preserve the ability to offer both AGPL-3.0 and commercial licenses, external contributions require a Contributor License Agreement (CLA) granting the project copyright holder permission to relicense contributed changes. Please open an issue before submitting a large pull request.
