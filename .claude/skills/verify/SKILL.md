---
name: verify
description: Build, launch and drive ZeroRedact in real browsers to check behaviour at runtime.
---

# Verify ZeroRedact

## Launch

- `pnpm build`, then `node node_modules/vite/bin/vite.js preview --port 4191 --strictPort` (serves the
  production CSP headers). `pnpm dev` is a separate path with a looser CSP.
- Start servers as background tasks and stop them afterwards. A leftover preview server on 4173 gets
  silently reused by Playwright with a stale build.
- Do not use port 4190: WebKit blocks it.

## Drive

- Use Playwright from the repo's `node_modules` (Chromium and WebKit are installed).
- Hooks: `load-sample-photo`, `load-sample-pdf`, `file-input`, `redact-canvas`, `preview-viewport`,
  `scrub-verify-btn`, `download-clean-btn`, `reset-file-btn`, `mode-flatten-btn`.
- Drag inside the visible part of the preview: tall images scroll within it, and the canvas's rounded
  corners are not hit-testable.
- Check downloaded files yourself (inflate PDF streams, walk JPEG segments) instead of trusting the
  app's "Verified Clean" label. Reload outputs into the app to see what a user would see.

## Flows worth driving

Photo and PDF redaction in both engines; PDFs with form fields, stamp annotations, attachments,
rotation and CropBox; undo across pages; offline reload; phone portrait and landscape.
