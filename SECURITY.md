# Security Policy & Threat Model

ZeroRedact is built for redacting and scrubbing sensitive documents locally inside a browser tab without uploading bytes to any server. This document explains what our architecture guarantees, what remains outside browser control, and how to report vulnerabilities responsibly.

## Threat Model

### What ZeroRedact & Browser HTTP CSP Guarantee

1. **Zero Network Egress from App & PDF Worker (`connect-src 'none'`)**
   - Production responses for HTML, JavaScript, CSS, and the dedicated `pdf.js` Web Worker (`pdf.worker.min-*.mjs`) are served with an HTTP `Content-Security-Policy` header enforcing `connect-src 'none'`, `frame-src 'none'`, `child-src 'none'`, `object-src 'none'`, and `form-action 'none'`.
   - Because dedicated Web Workers are **not** governed by `<meta http-equiv="Content-Security-Policy">` tags, HTTP CSP headers on the worker script itself block `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, and `sendBeacon` inside both the main tab and the PDF worker.
   - `/sw.js` is served with a separate, strictly scoped policy (`default-src 'none'; script-src 'self'; connect-src 'self'`) and `Cache-Control: no-cache` so offline precaching works without weakening the application's `connect-src 'none'` boundary.

2. **Destructive Pixel Flattening & Redaction**
   - **Pixel-Burned Redaction (`≥ 1` box)** and **Flatten Pages to Pixels (`0` boxes)** rasterize every page onto an HTML `<canvas>`, burn `#000000` pixels over redacted regions, and rebuild an image-only PDF with zero fonts, zero selectable text, zero `/OCProperties` layers, zero off-crop `MediaBox`/`CropBox` content, and zero incremental revisions.
   - PDFs containing `/OCProperties` (toggleable layers), form fields/signatures/annotations, or permissions-only encryption automatically require flattening (`scrub_only` is disabled and fails closed).

3. **Post-Export Verification Before Download Unlocks**
   - Exported JPEGs and flattened/redacted PDFs are re-parsed for known metadata, single-revision PDF structure, forbidden PDF keys, and zero remaining font/text layers before download unlocks.
   - Metadata-only scrubbed PDFs pass the same structural and forbidden-metadata checks while preserving vector text (best-effort metadata removal; flatten pages when you need image-only output).

4. **Memory & Filename Guardrails**
   - Image dimensions are parsed from container headers (`SOFn`, `IHDR`, `VP8X`/`VP8`/`VP8L`) _before_ decoding (`createImageBitmap`), rejecting decompression bombs above `50 MP` or `12,000 px` per side.
   - Generic filenames (`redacted-document.pdf`, `flattened-document.pdf`, `clean-photo.jpg`) are used by default so sensitive input filenames are not leaked.
   - Active byte buffers are zeroed (`.fill(0)`) on file reset or replacement.

### Out-of-Scope Threats & Explicit Boundaries

- **Compromised Browser, OS, or Malicious Browser Extensions:** Browser extensions with site permissions can read DOM state, intercept `File`/`Blob` objects, or bypass page CSP. Use a clean browser profile (or offline Private/Incognito window with extensions disabled) when handling highly sensitive documents.
- **WebRTC & Top-Level Navigations:** Browser `connect-src 'none'` does not block `RTCPeerConnection` STUN/ICE UDP probes or user-clicked top-level `<a target="_blank">` navigations. ZeroRedact mitigates these by keeping a minimal dependency tree (`react`, `pdf-lib`, `pdfjs-dist`), zero `RTCPeerConnection` usage, and only two plain outbound links (the GitHub source repository and ZeroRedact Vault on `vault.zeroredact.com`, both opened with `rel="noopener noreferrer"` and loading zero external assets).
- **ICC Color Profiles Retained for Display Fidelity:** During photo re-encoding, non-ICC container metadata (EXIF, GPS, XMP, IPTC, JPEG comments, trailing bytes) is stripped, while ICC color profiles (`APP2` `ICC_PROFILE` in JPEG / `iCCP` in PNG) are intentionally preserved so wide-gamut (e.g., Display P3) photos keep accurate colors. Keep in mind that ICC profile metadata describes the display/color space rather than GPS or camera serial numbers, though rare custom ICC profiles could carry descriptive strings.
- **Manual Redaction Coverage & Verification Scope:** ZeroRedact does **not** automatically detect or classify PII (names, SSNs, account numbers, barcodes), and output verification cannot confirm visual redaction completeness. You must visually inspect every page and confirm every sensitive area is covered before sharing.
- **Sharing Copies vs. Unmodified Originals:** Keep your original file. Stripping metadata or flattening pages to images produces a sharing copy that is not searchable or editable and may be rejected by bank, KYC, or fraud-detection portals that inspect original document metadata.
- **Password-to-Open PDFs:** PDFs requiring a user password to open are rejected; ZeroRedact does not attempt to crack or decrypt user-password-protected PDFs. (Permissions-only encrypted PDFs that open without a password can be flattened/redacted.)

## Reporting a Vulnerability

Please report security vulnerabilities privately rather than opening a public GitHub issue:

1. Go to **[github.com/zeroredact/zeroredact/security/advisories](https://github.com/zeroredact/zeroredact/security/advisories)** and click **"Report a vulnerability"** (GitHub Private Vulnerability Reporting).
2. Include reproduction steps, affected browser/OS versions, and the security impact (for example: metadata leak, unflattened text survival, CSP bypass, or worker network egress).
3. **NEVER attach real sensitive documents, IDs, or personal photos.** Use synthetic files or ZeroRedact's built-in sample files to demonstrate the issue.

We aim to acknowledge reports within 72 hours and coordinate a fix and disclosure timeline with you.
