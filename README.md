# ZeroRedact

Client-side PDF and photo metadata scrubber, page flattener, and pixel-burned redactor.

## Security & Privacy Architecture

- **HTTP CSP Covering Both Page & Web Workers (`public/_headers`)**:
  - Dedicated Web Workers (`pdf.worker.min-*.mjs`) are **not** governed by `<meta http-equiv="Content-Security-Policy">` tags — they require an HTTP `Content-Security-Policy` response header on the worker script itself.
  - `public/_headers` (and `vite.config.ts` in `pnpm preview`) serves `connect-src 'none'` on `/*` (covering HTML, JS bundles, and `pdf.worker.min-*.mjs`), while detaching and scoping `default-src 'none'; script-src 'self'; connect-src 'self'` strictly to `/sw.js` so offline precaching works without breaking page loads.
- **Honest Browser CSP Boundaries**:
  - HTTP `connect-src 'none'` blocks `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, and `sendBeacon` in both the main document and the `pdf.js` worker.
  - Browser CSP cannot block WebRTC STUN/ICE UDP candidates or top-level page navigations; ZeroRedact addresses those by keeping a minimal, auditable local dependency tree (`react`, `pdf-lib`, `pdfjs-dist`), zero `RTCPeerConnection` usage, and only two optional outbound links: the [GitHub source repository](https://github.com/zeroredact/zeroredact) and [ZeroRedact Vault](https://vault.zeroredact.com/from-zeroredact), both opened in a new tab with `noopener noreferrer` (zero resources are loaded from either).
- **Output Verification Before Download**:
  - Exported files are re-parsed for known metadata, forbidden PDF structures, and (when flattened) remaining text layers before download unlocks. Verification checks container metadata and structure—not whether your drawn boxes cover every sensitive area. Keep your original file, since exports are sharing copies.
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

## Self-Hosting

ZeroRedact builds to a static `dist/` directory (`pnpm build`), so you can host it on any static web server or CDN. However, **per-path HTTP `Content-Security-Policy` headers are required**:

> **Important:** Dedicated Web Workers (`pdf.worker.min-*.mjs`) are **not** governed by HTML `<meta http-equiv="Content-Security-Policy">` tags, and `/sw.js` requires `connect-src 'self'` to precache `dist/assets/` while the page and PDF worker stay locked to `connect-src 'none'`. Hosts without per-path HTTP CSP headers will either fail to govern the `pdf.js` Web Worker or break `/sw.js` offline precaching.

### Cloudflare Pages (`public/_headers`)

[`public/_headers`](./public/_headers) is copied directly into `dist/_headers` and works out of the box on Cloudflare Pages:

```text
/*
  Content-Security-Policy: default-src 'self'; script-src 'self'; worker-src 'self'; style-src-elem 'self'; style-src-attr 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; media-src 'none'; frame-src 'none'; child-src 'none'; manifest-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Resource-Policy: same-origin

/sw.js
  ! Content-Security-Policy
  Content-Security-Policy: default-src 'none'; script-src 'self'; connect-src 'self'
  Cache-Control: no-cache
```

> **Note on `! Content-Security-Policy`:** The `!` header-detach directive is **Cloudflare Pages–specific**—it removes the inherited `/*` CSP header from `/sw.js` before setting the Service Worker policy (otherwise browsers intersect both policies, reducing `/sw.js` to `connect-src 'none'`). Other hosts that read `_headers` (such as Netlify) do not support `!` detach syntax; configure those hosts with explicit per-route header blocks instead.

### nginx

```nginx
server {
  listen 443 ssl;
  server_name redact.example.com;
  root /var/www/zero-redact/dist;
  index index.html;

  # Service Worker: isolated CSP with connect-src 'self' so precaching works.
  location = /sw.js {
    add_header Content-Security-Policy "default-src 'none'; script-src 'self'; connect-src 'self'" always;
    add_header Cache-Control "no-cache" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "no-referrer" always;
    try_files $uri =404;
  }

  # Static assets & HTML document: strict connect-src 'none' across page and PDF Web Worker.
  location / {
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; worker-src 'self'; style-src-elem 'self'; style-src-attr 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; media-src 'none'; frame-src 'none'; child-src 'none'; manifest-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "DENY" always;
    add_header Referrer-Policy "no-referrer" always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
    add_header Cross-Origin-Opener-Policy "same-origin" always;
    add_header Cross-Origin-Resource-Policy "same-origin" always;
    try_files $uri /index.html;
  }
}
```

### Caddy

```caddyfile
redact.example.com {
  root * /var/www/zero-redact/dist
  file_server

  @sw path /sw.js
  @app not path /sw.js

  header @sw {
    Content-Security-Policy "default-src 'none'; script-src 'self'; connect-src 'self'"
    Cache-Control "no-cache"
    X-Content-Type-Options "nosniff"
    Referrer-Policy "no-referrer"
  }

  header @app {
    Content-Security-Policy "default-src 'self'; script-src 'self'; worker-src 'self'; style-src-elem 'self'; style-src-attr 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; media-src 'none'; frame-src 'none'; child-src 'none'; manifest-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'"
    X-Content-Type-Options "nosniff"
    X-Frame-Options "DENY"
    Referrer-Policy "no-referrer"
    Permissions-Policy "camera=(), microphone=(), geolocation=()"
    Cross-Origin-Opener-Policy "same-origin"
    Cross-Origin-Resource-Policy "same-origin"
  }
}
```

### Customizing Domain & Feedback Links

If you self-host under your own domain or want to remove/replace the hosted links, update these files:

- `index.html` (canonical URL, Open Graph `og:url`/`og:image`, JSON-LD `url`/`image`, and `/llms.txt` link)
- `public/llms.txt` (instance URL and `vault.zeroredact.com` mention)
- `public/robots.txt` and `public/sitemap.xml` (`zeroredact.com` sitemap URLs)
- `src/components/ProFeedback.tsx` (`VAULT_URL` pointing to `vault.zeroredact.com/from-zeroredact`)
- `src/components/RedactWorkspace.tsx` (post-download ZeroRedact Vault link)
- `src/i18n/messages/en.ts` (`pro.*` and `workspace.vaultPostDownload*` copy)

## Development

```bash
pnpm install
pnpm dev          # Start Vite dev server
pnpm typecheck    # TypeScript strict check
pnpm lint         # ESLint check
pnpm format:check # Prettier formatting check
pnpm test         # Vitest unit tests
pnpm build        # Production static build + content-hashed SW manifest
pnpm preview      # Serve dist/ with public/_headers HTTP CSP applied
pnpm test:e2e     # Playwright Chromium & WebKit E2E suite against HTTP-CSP preview server
```

## Licensing & Community

Copyright (c) 2026 Gabriel Viau

ZeroRedact is dual-licensed:

- **Open Source (GNU AGPL v3.0):** Available under the [GNU Affero General Public License v3.0](./LICENSE). You are free to inspect, run, modify, and self-host the code under AGPL-3.0 terms; if you distribute modified versions or offer them over a network, you must make your complete corresponding source code available under the AGPL-3.0.
- **Commercial License:** If you want to embed ZeroRedact's redaction, scrubbing, or output-verification engine inside a closed-source product or internal workflow without AGPL-3.0 copyleft obligations, a commercial license is available—reach out via the [feedback & SDK form](https://tally.so/r/OQG5vp).

### Security, Contributing & CLA

- **Security & Threat Model:** See [SECURITY.md](./SECURITY.md) for the security model, explicit boundaries, and private vulnerability reporting instructions.
- **Contributing:** See [CONTRIBUTING.md](./CONTRIBUTING.md) for development workflow, coding standards, and adding locales.
- **Contributor License Agreement:** To preserve the ability to offer both AGPL-3.0 and commercial licenses, external contributions require agreeing to [CLA.md](./CLA.md), granting copyright holder Gabriel Viau permission to relicense contributed changes. Please open an issue before submitting a large pull request.
