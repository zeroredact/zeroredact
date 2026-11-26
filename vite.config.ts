import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { createHash } from 'node:crypto'
import { defineConfig, type Plugin } from 'vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

function collectDistFiles(dir: string, prefix = ''): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === '_headers' || entry === 'sw.js' || entry.endsWith('.map')) continue
    const full = join(dir, entry)
    const rel = posix.join(prefix, entry)
    if (statSync(full).isDirectory()) {
      results.push(...collectDistFiles(full, rel))
    } else {
      results.push(`/${rel}`)
    }
  }
  return results
}

/** Injects the exact list of built static assets + build version into dist/sw.js for 100% offline use. */
function offlinePrecachePlugin(): Plugin {
  return {
    name: 'zero-redact-offline-precache',
    apply: 'build',
    closeBundle() {
      const distDir = join(process.cwd(), 'dist')
      const swPath = join(distDir, 'sw.js')
      try {
        const urls = ['/', ...collectDistFiles(distDir)].sort()
        const version = createHash('sha256').update(urls.join('\n')).digest('hex').slice(0, 12)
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

export default defineConfig({
  server: { port: 5173 },
  preview: { port: 4173 },
  resolve: { tsconfigPaths: true },
  plugins: [tailwindcss(), viteReact(), offlinePrecachePlugin()],
})
