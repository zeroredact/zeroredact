// Same-origin offline cache for ZeroRedact.
// Must be served with its own `Content-Security-Policy: default-src 'none'; script-src 'self'; connect-src 'self'`
// header (see `public/_headers`) so precaching works while app & pdf.js worker scripts keep `connect-src 'none'`.
const VERSION = self.__SW_VERSION__ || 'dev-v1'
const CACHE_NAME = `zero-redact-${VERSION}`
const PRECACHE_URLS = self.__PRECACHE_MANIFEST__ || [
  '/',
  '/index.html',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/fonts/inter-latin-wght.woff2',
]
const PRECACHE_SET = new Set(PRECACHE_URLS)

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME)
      // Fail closed (`Promise.all`): if any asset fails to cache (e.g. misconfigured host header),
      // abort SW installation instead of claiming clients with an incomplete or empty cache.
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          const response = await fetch(new Request(url, { cache: 'reload' }))
          if (!response.ok) {
            throw new Error(`Precache failed for ${url} (${response.status})`)
          }
          await cache.put(url, response)
        }),
      )
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(
        keys
          .filter((key) => key.startsWith('zero-redact-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      )
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  const isNavigation = request.mode === 'navigate'
  if (!isNavigation && !PRECACHE_SET.has(url.pathname)) return

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME)
      const cached = await cache.match(request, {
        ignoreSearch: isNavigation,
        ignoreVary: true,
      })
      if (cached) return cached

      if (isNavigation) {
        const indexFallback =
          (await cache.match('/index.html', { ignoreVary: true })) ||
          (await cache.match('/', { ignoreVary: true }))
        if (indexFallback && !self.navigator.onLine) return indexFallback
      }

      try {
        const response = await fetch(request)
        if (
          response &&
          response.ok &&
          response.type === 'basic' &&
          PRECACHE_SET.has(url.pathname)
        ) {
          await cache.put(url.pathname, response.clone())
        }
        return response
      } catch (err) {
        if (isNavigation) {
          const fallback =
            (await cache.match('/index.html', { ignoreVary: true })) ||
            (await cache.match('/', { ignoreVary: true }))
          if (fallback) return fallback
        }
        throw err
      }
    })(),
  )
})
