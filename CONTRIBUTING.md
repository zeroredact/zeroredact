# Contributing to ZeroRedact

Thank you for helping improve ZeroRedact! Because ZeroRedact handles sensitive documents inside strict browser security boundaries, please follow the workflow and standards below before submitting a pull request.

## Local Development Workflow

Prerequisites: **Node.js >= 24** and **pnpm 11** (`packageManager` in `package.json`).

```bash
pnpm install
pnpm dev              # Start Vite dev server (http://localhost:5173)
```

### Verification Commands

Run all checks locally before opening a pull request:

```bash
pnpm typecheck        # TypeScript strict check (tsc --noEmit)
pnpm lint             # ESLint check
pnpm format:check     # Prettier formatting check (run `pnpm format` to fix)
pnpm test             # Vitest unit & security regression tests
pnpm build            # Production static build + precache manifest in dist/sw.js
pnpm preview          # Serve dist/ locally with public/_headers HTTP CSP applied
pnpm test:e2e         # Playwright E2E suite against HTTP-CSP preview server
```

To run only Chromium E2E tests (as in CI):

```bash
pnpm exec playwright install --with-deps chromium
pnpm exec playwright test --project=chromium
```

## Coding Standards

- **Strict TypeScript:** `strict: true`, `noUncheckedIndexedAccess: true`, and `@typescript-eslint/no-explicit-any: error` are enforced.
- **Formatting & Linting:** All code must pass `pnpm format:check` (Prettier) and `pnpm lint` (ESLint including React Hooks rules).
- **Minimal Supply Chain / Zero New Dependencies:** ZeroRedact intentionally keeps a minimal runtime dependency tree (`react`, `react-dom`, `pdf-lib`, `pdfjs-dist`, `lucide-react`, and styling utilities) so users can audit the bundle and verify `connect-src 'none'` compliance. Do not add new runtime dependencies without opening an issue and getting maintainer approval first.
- **CSP & Offline Safe:** Never introduce network calls (`fetch`, `XHR`, `WebSocket`, external fonts/CDNs, analytics, or `RTCPeerConnection`). Remember that `File`/`Blob` bytes must be read via `blob.arrayBuffer()` or `createImageBitmap(blob)`—never `fetch(blobUrl)`, which is blocked under `connect-src 'none'`.
- **Test Coverage:** Bug fixes and new file-format or redaction features must include Vitest unit tests (and Playwright E2E tests when UI, CSP, or worker behavior is affected). Use synthetic test fixtures only—never real personal documents.

## Adding a Locale

ZeroRedact uses a zero-dependency, compile-time-checked i18n dictionary under `src/i18n/`:

1. Copy `src/i18n/messages/en.ts` to `src/i18n/messages/<locale>.ts` and type the exported dictionary with `satisfies Messages` (from `src/i18n/types.ts`). TypeScript verifies complete key and formatter parameter parity at compile time.
2. Register the locale in `SUPPORTED_LOCALES`, `LOCALE_LABELS`, `LOCALE_DIR` (`'ltr'` or `'rtl'`), and `DICTIONARIES` in `src/i18n/index.ts`. Once more than one locale is registered, the language switcher automatically appears in the header.

## Contributor License Agreement (CLA)

ZeroRedact is dual-licensed under **GNU AGPL v3.0** and commercial terms. To keep dual-licensing legally possible, all external contributors must agree to the [Individual Contributor License Agreement](./CLA.md) before their pull request can be merged.
