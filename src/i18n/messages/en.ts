import type { MetadataCategory, PdfContentRiskCode, TextLayerStatus } from '@zeroredact/core'

/**
 * Canonical English translation dictionary for ZeroRedact.
 *
 * Keep every UI string and small pure formatter function here so `Messages` (`src/i18n/types.ts`)
 * automatically enforces complete key and parameter parity across all future locales at compile time.
 */
export const en = {
  common: {
    brandName: 'ZeroRedact',
    appTitle: 'ZeroRedact — Local PDF & Photo Redactor',
    languageLabel: 'Language',
  },
  header: {
    tagline: 'Local PDF & photo metadata scrubber and pixel-burned redactor',
    badgeText: 'Files stay on your device',
    statusOffline: 'Offline',
    statusCacheReady: 'Ready offline',
    verifyButton: 'How to verify',
    loadAnotherFile: 'Change file',
    singlePhoto: 'Single photo',
    pagesCount: (count: number) => `${count} ${count === 1 ? 'page' : 'pages'}`,
  },
  landing: {
    heroTitle: 'Black out sensitive docs without uploading them',
    heroSubtitle:
      'Black rectangles in desktop PDF viewers often leave selectable text underneath, and cloud tools upload your files. ZeroRedact scrubs hidden metadata, flattens pages, and burns redactions into pixels right in your browser tab.',
    guaranteesAriaLabel: 'Privacy guarantees',
    cards: {
      cspTitle: 'Zero Uploads (Locked by CSP)',
      cspBodyBeforeCode: 'HTTP ',
      cspCode: "connect-src 'none'",
      cspBodyMiddleCode: ' blocks ',
      cspFetchCode: 'fetch',
      cspBodyAfterCode:
        ', XHR, and WebSockets in both the page and PDF worker—no backend, no analytics, and zero WebRTC. Only optional links to GitHub and ZeroRedact Vault.',
      pixelTitle: 'Nothing Left Underneath',
      pixelBody:
        'Flatten or redact PDFs into image-only documents—destroying hidden layers, cropped margins, OCR text, and text under existing black boxes.',
      byteTitle: 'Checked Before Download',
      byteBody:
        'Exported files are re-parsed for known metadata, forbidden PDF structures, and remaining text layers before download unlocks.',
    },
    faqTitle: 'Common questions',
    faq: [
      {
        q: 'Why do black boxes in Preview or PDF editors still leak text?',
        a: 'Drawing a rectangle in most viewers only places a shape on top of the text layer, leaving underlying text selectable and copyable. ZeroRedact rasterizes pages onto a canvas, burns solid black pixels directly into the image, and rebuilds an image-only PDF with zero fonts or text layers.',
      },
      {
        q: 'How can I verify ZeroRedact never uploads my file?',
        a: "Both the page and the PDF worker are served with HTTP Content-Security-Policy: connect-src 'none', blocking fetch, XHR, and WebSockets. Open your browser's DevTools Network tab while processing a file to confirm 0 requests, or switch on Airplane Mode once cached.",
      },
      {
        q: 'When should I flatten pages vs. scrub metadata only?',
        a: 'Scrub metadata only strips EXIF, XMP, author tags, and prior revisions while keeping crisp searchable text. Flatten to images rasterizes every page, which is safer for PDFs with hidden layers, cropped margins, invisible OCR text, forms, signatures, or pre-existing black boxes, and happens automatically whenever you draw redaction boxes or add a watermark.',
      },
      {
        q: 'What are the file limits, and where does my file go?',
        a: 'ZeroRedact processes 1 file at a time: JPEG, PNG, WebP, or PDF up to 25 pages and 25 MB, with images up to 50 MP. Everything stays strictly inside your browser tab memory, and active byte buffers are zeroed when you reset or load another file.',
      },
    ],
  },
  dropzone: {
    unableToLoad: 'Unable to load file',
    ariaLabel:
      'Drop a single photo or PDF here, paste from clipboard (Cmd/Ctrl+V), or press Enter to browse files',
    inspecting: 'Inspecting file locally…',
    prompt: 'Drop a photo or PDF here, or click to browse',
    subtitle: 'Or paste from clipboard (Cmd/Ctrl+V). Processed locally in your browser tab.',
    limitsSummary: (pages: number, mb: number) =>
      `1 file at a time · PDF up to ${pages} pages · JPEG, PNG, WebP up to ${mb} MB`,
    testInstantlyLabel: 'Try a sample:',
    testInstantlyDesc:
      'Load a synthetic file with planted GPS, camera EXIF, and hidden PDF metadata.',
    samplePhotoBtn: 'Sample photo',
    samplePdfBtn: 'Sample PDF',
  },
  pro: {
    title: 'Need 50–200 page PDFs or expiring, revocable share links?',
    features:
      'ZeroRedact Vault adds hybrid redaction for large PDFs, client-side PII search, an append-only timeline, and revocable disclosure links—with zero trackers.',
    note: 'Opens vault.zeroredact.com in a new tab. Files are never sent.',
    button: 'Explore ZeroRedact Vault',
  },
  footer: {
    copyright: '© 2026 Gabriel Viau',
    license: 'GNU AGPL v3.0',
    sourceRepo: 'Source code on GitHub',
  },
  workspace: {
    strategyGroupAriaLabel: 'PDF processing strategy',
    flattenCardTitle: 'Flatten to images',
    flattenCardDesc:
      'Rasterizes all pages into flat images. Destroys hidden layers, cropped margins, OCR text, and text under existing black boxes.',
    scrubOnlyCardTitle: 'Scrub metadata only',
    scrubOnlyCardUnavailable:
      'Unavailable: PDF has optional content layers (/OCProperties) that require flattening.',
    scrubOnlyUnavailableEncrypted:
      'Unavailable: this PDF is encrypted. Flattening makes an unencrypted image copy.',
    scrubOnlyUnavailableAnnotations:
      'Unavailable: it would erase form entries, signatures or markup. Flatten keeps them visible.',
    scrubOnlyUnavailableWatermark:
      'Unavailable: adding a pixel-burned watermark requires flattening pages to pixels.',
    scrubOnlyCardDesc:
      'Strips metadata & embedded JPEG EXIF while keeping crisp text. Keeps text under prior shapes & crops.',
    modePixelRedactTitle: (boxes: number) =>
      `Mode: Pixel-Burned Redaction (${boxes} ${boxes === 1 ? 'box' : 'boxes'})`,
    modePixelRedactBody: 'Regions redacted by you are burned into solid black pixels.',
    modePixelRedactPdfDetail:
      'Every PDF page will be flattened into an image-only PDF with 0 selectable text or font layers remaining.',
    modePixelRedactImageDetail:
      'Original pixels under each box are permanently replaced before JPEG encoding.',
    modeFlattenTitle: 'Mode: Flatten Pages to Pixels (0 boxes)',
    modeFlattenBody:
      'Every PDF page will be rasterized into a clean image-only PDF with 0 selectable text, 0 hidden layers, and 0 off-crop content. Drag on the preview to add black redaction boxes if needed.',
    modeScrubOnlyTitle: 'Mode: Metadata Scrub Only (0 boxes)',
    modeScrubOnlyImageBody:
      'Strips container metadata. Drag anywhere on the preview to draw pixel-burned black boxes.',
    modeScrubOnlyPdfBody:
      'Strips container metadata and embedded JPEG EXIF while keeping selectable vector PDF text.',
    modeScrubOnlyPdfCaution:
      'Note: Text under pre-existing rectangles, cropped margins, and OCR text stay selectable unless you choose Flatten Pages or draw a redaction box.',
    prevPage: 'Prev',
    prevPageAriaLabel: 'Previous page',
    nextPage: 'Next',
    nextPageAriaLabel: 'Next page',
    pageOf: (current: number, total: number) => `Page ${current} of ${total}`,
    pageButton: (pageNumber: number) => `Page ${pageNumber}`,
    zoomAriaLabel: 'Zoom level',
    zoomFit: 'Fit',
    toolAriaLabel: 'Pointer tool',
    toolDraw: 'Draw',
    toolDrawTitle: 'Draw redaction boxes (D)',
    toolMove: 'Move',
    toolMoveTitle: 'Drag to move around the preview (M, or hold Space)',
    undo: 'Undo',
    applyToAllPages: 'Apply to all pages',
    clearPage: 'Clear page',
    clearAll: 'Clear all',
    searchAriaLabel: 'Find text in PDF',
    searchPlaceholder: 'Find text to redact…',
    searchClearAriaLabel: 'Clear search',
    searchSearching: 'Searching…',
    searchNoMatches: 'No matches',
    searchNoTextLayer: 'No selectable text',
    searchManyMatches: (limit: number) => `${limit}+ matches`,
    searchMatchSummary: (matches: number, pages: number) =>
      `${matches} ${matches === 1 ? 'match' : 'matches'} on ${pages} ${pages === 1 ? 'page' : 'pages'}`,
    searchBoxMatches: (count: number) => (count === 1 ? 'Box 1 match' : `Box ${count} matches`),
    searchAllBoxed: 'All boxed',
    searchGoToPage: (pageNumber: number) => `Go to page ${pageNumber}`,
    renderingPreview: 'Rendering local preview…',
    renderError: 'Preview could not be rendered for this file.',
    canvasAriaLabel: (fileName: string, pageNumber: number, pageCount: number) =>
      `Redaction canvas for ${fileName}, page ${pageNumber} of ${pageCount}. Drag to draw a solid black redaction box.`,
    boxesOnPage: (count: number, pageNumber: number) =>
      `${count} redaction ${count === 1 ? 'box' : 'boxes'} on page ${pageNumber}`,
    interactionHints:
      'Drag to redact · Move tool (M), Space-drag or middle-drag to pan · Click a box to move, resize its corners, or press Backspace to delete · ⌘Z / Ctrl+Z to undo',
    touchHints:
      'Drag with one finger to redact · Pick Move to scroll or pinch-zoom · Tap a box to move or resize its corners · Use × to delete',
    boxesListAriaLabel: 'Redaction boxes on current page',
    boxLabel: (index: number) => `Box ${index}`,
    removeBoxAriaLabel: (index: number) => `Remove redaction box ${index}`,
    hideOriginalFilename: 'Hide original filename (prevents leaking names/SSNs in filename)',
    savingAs: 'Saving as:',
    customNameLabel: 'Custom name (optional):',
    watermarkLabel: 'Watermark (optional):',
    watermarkPlaceholder: 'e.g. Copy for Landlord X — Dec 2026',
    watermarkHintImage: 'Burned diagonally into pixels under any redaction boxes.',
    watermarkHintPdf:
      'Burned diagonally into pixels under any redaction boxes. Flattens pages to pixels.',
    processingButton: 'Verifying…',
    processingPageProgress: (current: number, total: number) =>
      `Flattening page ${current} of ${total}…`,
    burnRedactionsButton: (boxes: number) =>
      boxes === 1 ? 'Apply 1 redaction' : `Apply ${boxes} redactions`,
    flattenButton: 'Flatten & verify',
    scrubButton: 'Scrub & verify',
    downloadVerifiedCopy: 'Download',
    copyImage: 'Copy image',
    copiedImage: 'Copied',
    staleWarning: 'Settings changed — re-verify to unlock download',
    resetButton: 'Reset',
    processingStopped: 'Processing stopped',
    sharingCopyNote:
      'Keep your original file. This export is a sharing copy—flattened pages are not searchable or editable, and portals that require unmodified originals (such as some banks or KYC checks) may reject altered files.',
    vaultPostDownloadPrompt: 'Need to send this via an expiring, revocable link instead of email?',
    vaultPostDownloadLink: 'Open ZeroRedact Vault',
    vaultPostDownloadNote: 'Opens vault.zeroredact.com in a new tab. Your file stays local.',
  },
  report: {
    verifiedCleanBadge: 'No hidden data found',
    scrubbedMetadataBadge: 'Known metadata removed',
    itemsRemoved: (removed: number, remaining: number) =>
      `${removed} ${removed === 1 ? 'item' : 'items'} removed → ${remaining} remaining`,
    afterTitle: 'Output check',
    afterDesc:
      'No known metadata, forbidden structures, or selectable text layers were found on re-parse. Check every page to confirm all sensitive areas are covered.',
    afterDescScrubOnly:
      'Known metadata and embedded JPEG EXIF were removed while keeping selectable vector text. Check every page to confirm no sensitive content remains.',
    downloadFilenameLabel: 'Download Filename',
    sizeChangeLabel: 'Size Change',
    pdfRevisionsLabel: 'PDF Revisions',
    revisionsTransition: (beforeCount: number, afterCount: number) =>
      `${beforeCount} → ${afterCount} (single clean xref)`,
    textAndLayerLabel: 'Text & Layer State',
    sha256Label: 'Output SHA-256 Digest',
    copy: 'Copy',
    copied: 'Copied',
    eliminatedHeading: (count: number) => `Eliminated Metadata & Hidden Structures (${count})`,
    strippedBadge: 'Stripped',
    hiddenItemsDetected: (count: number) =>
      `${count} hidden ${count === 1 ? 'item' : 'items'} detected`,
    zeroMetadataDetected: '0 metadata tags detected',
    sensitiveTagsCount: (count: number) =>
      `${count} high-sensitivity PII / tracking ${count === 1 ? 'tag' : 'tags'}`,
    beforeTitle: 'Detected metadata',
    beforeScanPrefix: 'Byte-level scan of',
    revisionsLabel: 'Revisions:',
    embeddedJpegsLabel: 'Embedded JPEGs w/ EXIF:',
    textLayerLabel: 'Text Layer:',
    textLayerPresent: 'Present (selectable)',
    textLayerNone: 'None detected',
    hazardsBannerTitle: 'Hidden content detected — flattening recommended',
    cleanInputNote:
      'No EXIF, GPS, XMP, author tags, or hidden revisions were found in this file. You can still flatten pages or draw pixel-burned redaction boxes.',
    nonAllowlistedSegment: (detail: string) =>
      `Disallowed container metadata or structure detected (${detail}). Scrubbing will strip it.`,
    sensitiveBadge: 'Sensitive',
  },
  modal: {
    eyebrow: 'Verifiable Local Processing',
    title: 'How to Verify Zero-Upload & Security Boundaries',
    closeAriaLabel: 'Close verification dialog',
    intro:
      'ZeroRedact has no backend server, upload endpoints, or analytics. All PDF and image bytes are parsed and rebuilt locally inside your browser tab.',
    step1Title: '1. Inspect HTTP Headers & Network Traffic in DevTools',
    step1BeforeKbd: 'Open DevTools (',
    step1Or: ' or ',
    step1BeforeNetwork: ') → ',
    step1NetworkLabel: 'Network',
    step1BeforeWorker: '. Verify that both the HTML document and ',
    step1BeforeHeader: ' are served with an HTTP ',
    step1BeforeCspValue: ' header containing ',
    step1AfterCspValue: ' (a ',
    step1MetaNote:
      ' tag alone does not govern dedicated Web Workers). Clear the log and process a file: you will see ',
    step1ZeroRequests: '0 requests',
    step1End: '.',
    step2Title: '2. Disconnect Wi-Fi / Turn On Airplane Mode',
    step2BeforeOffline:
      'Once the offline cache is ready, turn off Wi-Fi or set DevTools Network to ',
    step2OfflineBold: 'Offline',
    step2AfterOffline: '. Reloading, scrubbing, flattening, and redacting work entirely offline.',
    limitsTitle: 'What Browser CSP Covers — and What It Cannot',
    limitsPrefix: 'HTTP ',
    limitsMid1: ' blocks ',
    limitsAnd: ', and ',
    limitsMid2:
      ' in both the page and the PDF worker. Browser CSP cannot block WebRTC STUN UDP probes or top-level page navigations; ZeroRedact addresses those by keeping a minimal, auditable dependency set with zero ',
    limitsSuffix:
      ' usage. The only external links are the GitHub source repository and ZeroRedact Vault—both open in a new tab with no referrer and load zero resources into the app.',
    appWorkerCspHeading: 'App & Worker HTTP CSP (/*)',
    swCspHeading: 'Service Worker HTTP CSP (/sw.js only)',
    sourceRepoLink: 'Inspect source on GitHub',
    done: 'Done',
  },
  errors: {
    empty_file: 'This file is empty (0 bytes). Choose a non-empty PDF, JPEG, PNG, or WebP file.',
    file_too_large: (sizeFormatted: string, maxMb: number) =>
      `This file is ${sizeFormatted}, which exceeds the ${maxMb} MB browser memory limit.`,
    image_too_large: (
      widthFormatted: string,
      heightFormatted: string,
      megapixels: string,
      maxMp: number,
      maxDimFormatted: string,
    ) =>
      `Image dimensions (${widthFormatted} × ${heightFormatted} px, ${megapixels} MP) exceed the ${maxMp} MP / ${maxDimFormatted} px memory limit.`,
    unsupported_mime:
      'Unsupported file format. ZeroRedact accepts PDF, JPEG, PNG, and WebP files (verified by magic bytes).',
    pdf_encrypted:
      'This PDF needs a password to open. Save an unlocked copy first, then try again.',
    pdf_too_many_pages: (pageCount: number, maxPages: number) =>
      `This PDF has ${pageCount} pages. Browser processing supports PDFs up to ${maxPages} pages.`,
    pdf_visible_annotations:
      'This PDF has form fields, signatures or markup that scrubbing would erase. Use Flatten Pages mode instead.',
    pdf_hidden_layers:
      'This PDF contains optional content layers (/OCProperties). Stripping metadata alone would make switched-off layers visible — use Flatten Pages mode instead.',
    pdf_unreadable: 'This PDF could not be read. It may be corrupted or truncated.',
    image_decode_failed:
      'Could not decode this image in your browser. Choose a standard JPEG, PNG, or WebP file.',
    verification_failed:
      'Output verification found remaining metadata or disallowed structures. Download blocked.',
    multiFileDrop: (count: number) =>
      `You dropped ${count} files. ZeroRedact processes 1 file at a time — please select a single photo or PDF.`,
    samplePhotoFailed: 'Could not generate sample photo.',
    samplePdfFailed: 'Could not generate sample PDF.',
    unexpectedProcessError: 'An unexpected error occurred while scrubbing and verifying this file.',
  },
  risks: {
    optional_content_layers: () => ({
      title: 'Switched-off / toggleable PDF layers (/OCProperties) detected',
      detail:
        'Stripping layer metadata without flattening causes PDF viewers to display content inside switched-off layers. Flatten Pages mode is required.',
    }),
    cropped_pages: (pagesLabel: string) => ({
      title: 'Non-destructive page crop detected',
      detail: `Page ${pagesLabel} defines a CropBox/TrimBox different from MediaBox. Content outside the visible crop stays inside the PDF unless flattened to pixels.`,
    }),
    invisible_text_layer: () => ({
      title: 'Invisible text layer (OCR / 3 Tr) detected',
      detail:
        'Hidden searchable text exists underneath page graphics and remains copyable unless pages are flattened to pixels.',
    }),
    masked_or_alternate_images: () => ({
      title: 'Masked or alternate embedded images detected',
      detail:
        'Images using /SMask, /Mask, or /Alternates may retain cropped or unmasked source pixels unless pages are flattened.',
    }),
    visible_annotations: () => ({
      title: 'Form fields, signatures or markup on the page',
      detail:
        'Scrubbing alone would erase this visible content. Flatten Pages mode keeps it as part of the page image.',
    }),
    encrypted: () => ({
      title: 'Encrypted PDF (permissions restrictions)',
      detail:
        'Hidden metadata cannot be listed while the file is encrypted. Flatten Pages mode rebuilds it from page images only.',
    }),
  } satisfies Record<PdfContentRiskCode, (...args: never[]) => { title: string; detail: string }>,
  categories: {
    location: 'Location / GPS',
    device: 'Camera & Device',
    author: 'Author & Identity',
    timestamps: 'Timestamps',
    document: 'Document Info',
    revisions: 'Revision History',
    annotations: 'Links & Annotations',
    scripts: 'Scripts & Actions',
    embedded: 'Embedded Content',
    other: 'Container Metadata',
  } satisfies Record<MetadataCategory, string>,
  textLayer: {
    removed_flattened: 'Removed (all pages flattened to pixels)',
    preserved_unredacted: 'Preserved (vector text, 0 redaction boxes)',
    none_in_source: 'None in source PDF',
    not_applicable: 'N/A (raster image)',
  } satisfies Record<TextLayerStatus, string>,
  metadataLabels: {
    'exif.gps': 'GPS Coordinates',
    'exif.GPSDateStamp': 'GPS Date',
    'exif.Make': 'Camera Make',
    'exif.Model': 'Camera Model',
    'exif.LensMake': 'Lens Make',
    'exif.LensModel': 'Lens Model',
    'exif.BodySerialNumber': 'Camera Serial Number',
    'exif.HostComputer': 'Host Computer',
    'exif.Artist': 'Artist / Author',
    'exif.Copyright': 'Copyright',
    'exif.CameraOwnerName': 'Camera Owner',
    'exif.Software': 'Software',
    'exif.ImageDescription': 'Image Description',
    'exif.DateTime': 'Modify Date',
    'exif.DateTimeOriginal': 'Date Taken',
    'exif.DateTimeDigitized': 'Date Digitized',
    'exif.UserComment': 'EXIF User Comment',
    'exif.thumbnail': 'Embedded EXIF Thumbnail',
    'exif.raw': 'EXIF Metadata Segment',
    'exif.present': 'EXIF Metadata Segment',
    'xmp.creator': 'XMP Creator',
    'xmp.creatorTool': 'XMP Creator Tool',
    'xmp.packet': 'XMP Metadata Packet',
    'iptc.byline': 'IPTC Author / By-line',
    'iptc.copyright': 'IPTC Copyright',
    'iptc.caption': 'IPTC Caption',
    'iptc.block': 'IPTC / Photoshop Metadata',
    'jpeg.com': 'JPEG Comment',
    'jpeg.trailing': 'Trailing Bytes After EOI',
    'png.tIME': 'Last Modified (tIME)',
    'png.animation': 'Animated PNG Frames (APNG)',
    'png.trailing': 'Trailing Bytes After IEND',
    'webp.animation': 'Animated WebP Frames',
    'webp.trailing': 'Trailing Bytes After RIFF',
    'pdf.revisions': 'Incremental Revisions',
    'pdf.info.Author': 'Author',
    'pdf.info.Title': 'Title',
    'pdf.info.Subject': 'Subject',
    'pdf.info.Keywords': 'Keywords',
    'pdf.info.Creator': 'Creator Application',
    'pdf.info.Producer': 'PDF Producer',
    'pdf.info.CreationDate': 'Creation Date',
    'pdf.info.ModDate': 'Modification Date',
    'pdf.ocproperties': 'Optional Content Layers (/OCProperties)',
    'pdf.encrypted': 'Encryption (/Encrypt)',
    'pdf.alternates': 'Alternate Image Streams (/Alternates)',
    'pdf.geopdf': 'Geospatial Coordinates (/VP / /Measure)',
    'pdf.opi': 'Prepress File Path (/OPI)',
    'pdf.structTree': 'Tagged Structure Tree (/StructTreeRoot)',
    'pdf.uri': 'External Link (/URI)',
    'pdf.annots': 'Page Annotations (/Annots)',
    'pdf.script': 'Embedded Action / Script',
    'pdf.acroform': 'Interactive Form (/AcroForm)',
    'pdf.attachment': 'Embedded File Attachment',
    'pdf.embeddedFiles': 'Embedded Files (/EmbeddedFiles)',
    'pdf.lastModified': 'Page Last Modified',
    'pdf.pieceInfo': 'Application Private Data (/PieceInfo)',
  } as Record<string, string>,
}
