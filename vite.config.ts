import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import viteReact from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const DEV_HTTP_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; worker-src 'self'; style-src-elem 'self' 'unsafe-inline'; style-src-attr 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; media-src 'none'; frame-src 'none'; child-src 'none'; manifest-src 'self'; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; form-action 'none'"

const PROD_META_CSP =
  "default-src 'self'; script-src 'self'; worker-src 'self'; style-src-elem 'self'; style-src-attr 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; media-src 'none'; frame-src 'none'; child-src 'none'; manifest-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'"

interface HeaderRule {
  pattern: string
  detach: string[]
  set: Array<[string, string]>
}

/**
 * Parses `_headers` rules, including Cloudflare Pages `! Header-Name` detach directives (Netlify
 * does not support `!` header detachment) so `/sw.js` can replace `/*`'s `Content-Security-Policy`
 * instead of intersecting with it.
 */
export function parseHeadersFile(source: string): HeaderRule[] {
  const rules: HeaderRule[] = []
  let current: HeaderRule | null = null

  for (const rawLine of source.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const isIndented = /^\s/.test(rawLine)
    if (!isIndented) {
      current = { pattern: trimmed, detach: [], set: [] }
      rules.push(current)
      continue
    }

    if (!current) continue
    if (trimmed.startsWith('!')) {
      const headerName = trimmed.slice(1).trim().toLowerCase()
      if (headerName) current.detach.push(headerName)
      continue
    }

    const colon = trimmed.indexOf(':')
    if (colon === -1) continue
    const name = trimmed.slice(0, colon).trim()
    const value = trimmed.slice(colon + 1).trim()
    if (name && value) current.set.push([name, value])
  }

  return rules
}

function matchesHeaderPattern(pattern: string, pathname: string): boolean {
  if (pattern === '/*') return true
  if (pattern.endsWith('*')) {
    return pathname.startsWith(pattern.slice(0, -1))
  }
  return pathname === pattern
}

export function resolveHeadersForPath(rules: HeaderRule[], pathname: string): Map<string, string> {
  const resolved = new Map<string, { displayName: string; values: string[] }>()

  for (const rule of rules) {
    if (!matchesHeaderPattern(rule.pattern, pathname)) continue
    for (const detached of rule.detach) {
      resolved.delete(detached)
    }
    for (const [name, value] of rule.set) {
      const key = name.toLowerCase()
      const existing = resolved.get(key)
      if (existing) {
        existing.values.push(value)
      } else {
        resolved.set(key, { displayName: name, values: [value] })
      }
    }
  }

  const out = new Map<string, string>()
  for (const { displayName, values } of resolved.values()) {
    out.set(displayName, values.join(', '))
  }
  return out
}

/** Only link-preview crawlers, search engines and AI agents fetch these, so keep them out of the offline download. */
const CRAWLER_ONLY_FILES = ['og-image.png', 'robots.txt', 'sitemap.xml', 'llms.txt']

function collectDistFiles(dir: string, prefix = ''): Array<{ url: string; fullPath: string }> {
  const results: Array<{ url: string; fullPath: string }> = []
  for (const entry of readdirSync(dir)) {
    if (
      ['_headers', 'sw.js', 'OFL.txt', ...CRAWLER_ONLY_FILES].includes(entry) ||
      entry.endsWith('.map')
    ) {
      continue
    }
    const full = join(dir, entry)
    const rel = posix.join(prefix, entry)
    if (statSync(full).isDirectory()) {
      results.push(...collectDistFiles(full, rel))
    } else {
      results.push({ url: `/${rel}`, fullPath: full })
    }
  }
  return results
}

/** Applies a dev-safe HTTP CSP during `vite serve` so HMR WebSockets, React Refresh, and Tailwind `<style>` tags work while blocking external origins. */
function devCspPlugin(): Plugin {
  return {
    name: 'zero-redact-dev-csp',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Content-Security-Policy', DEV_HTTP_CSP)
        next()
      })
    },
  }
}

/** Injects strict fallback `<meta>` CSP into `dist/index.html` and content-hashed precache entries into `dist/sw.js`. */
function prodBuildPlugin(): Plugin {
  return {
    name: 'zero-redact-prod-build',
    apply: 'build',
    transformIndexHtml(html) {
      return {
        html,
        tags: [
          {
            tag: 'meta',
            attrs: {
              'http-equiv': 'Content-Security-Policy',
              content: PROD_META_CSP,
            },
            injectTo: 'head-prepend',
          },
        ],
      }
    },
    closeBundle() {
      const distDir = join(process.cwd(), 'dist')
      const swPath = join(distDir, 'sw.js')
      try {
        const files = collectDistFiles(distDir).sort((a, b) => a.url.localeCompare(b.url))
        const hash = createHash('sha256')
        for (const file of files) {
          hash.update(file.url)
          hash.update('\0')
          hash.update(readFileSync(file.fullPath))
          hash.update('\0')
        }
        const urls = ['/', ...files.map((f) => f.url)]
        const version = hash.digest('hex').slice(0, 12)
        const swSource = readFileSync(swPath, 'utf8')
        const injected =
          `self.__SW_VERSION__ = ${JSON.stringify(version)};\n` +
          `self.__PRECACHE_MANIFEST__ = ${JSON.stringify(urls)};\n` +
          swSource
        writeFileSync(swPath, injected, 'utf8')
      } catch {
        // Ignore if dist/sw.js is absent in partial builds.
      }
    },
  }
}

/** Applies `public/_headers` (including per-path `/sw.js` CSP override) in `vite preview` so local preview and E2E enforce production HTTP CSP headers. */
function previewHeadersPlugin(): Plugin {
  return {
    name: 'zero-redact-preview-headers',
    configurePreviewServer(server) {
      const distHeaders = join(process.cwd(), 'dist', '_headers')
      const publicHeaders = join(process.cwd(), 'public', '_headers')
      const headersPath = existsSync(distHeaders) ? distHeaders : publicHeaders
      const rules = existsSync(headersPath)
        ? parseHeadersFile(readFileSync(headersPath, 'utf8'))
        : []

      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? '/'
        const pathname = rawUrl.split('?')[0] || '/'
        const headers = resolveHeadersForPath(rules, pathname)
        for (const [name, value] of headers) {
          res.setHeader(name, value)
        }
        next()
      })
    },
  }
}

export default defineConfig({
  server: { port: 5173 },
  preview: { port: 4173 },
  resolve: { tsconfigPaths: true },
  plugins: [tailwindcss(), viteReact(), devCspPlugin(), prodBuildPlugin(), previewHeadersPlugin()],
})
