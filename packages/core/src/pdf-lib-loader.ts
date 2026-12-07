/** Lazy loader for `pdf-lib` (works in both browsers and Node.js). */
export const loadPdfLib = (): Promise<typeof import('pdf-lib')> => import('pdf-lib')
