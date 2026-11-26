import { vi } from 'vitest'

// Vitest runs in Node with `import.meta.env.SSR` true; disable SSR flag so browser-targeted
// PDF helpers (`pdf-lib` / `pdfjs-dist`) run in unit tests identically to the client bundle.
vi.stubEnv('SSR', false)
