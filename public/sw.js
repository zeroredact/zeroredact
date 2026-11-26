// Same-origin offline cache for ZeroRedact. Never contacts external origins.
const VERSION = self.__SW_VERSION__ || 'dev-v1'
const CACHE_NAME = `zero-redact-${VERSION}`
const PRECACHE_URLS = self.__PRECACHE_MANIFEST__ || [
  '/',
  '/index.html',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/fonts/inter-latin-wght.woff2',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(CACHE_NAME)
        await Promise.allSettled(
          PRECACHE_URLS.map((url) => cache.add(new Request(url, { cache: 'reload' }))),
        )
      } catch {
        // Fail open if browser restricts SW cache population under strict headers.
      }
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

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME)
      const cached = await cache.match(request, {
        ignoreSearch: request.mode === 'navigate',
        ignoreVary: true,
      })
      if (cached) return cached

      if (request.mode === 'navigate') {
        const indexFallback =
          (await cache.match('/index.html', { ignoreVary: true })) ||
          (await cache.match('/', { ignoreVary: true }))
        if (indexFallback && !self.navigator.onLine) return indexFallback
      }

      try {
        const response = await fetch(request)
        if (response && response.ok && response.type === 'basic') {
          await cache.put(request, response.clone())
        }
        return response
      } catch (err) {
        if (request.mode === 'navigate') {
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
