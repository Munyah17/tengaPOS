// TengaPOS service worker -- injectManifest strategy. vite-plugin-pwa bundles
// this file (workbox imports resolve as normal modules), which sidesteps
// workbox-build's generateSW template that can't escape the apostrophe in
// this checkout's path. Behavior mirrors the previous generateSW config:
// precache + SPA fallback + the GET-only Supabase runtime cache.
import { precacheAndRoute, createHandlerBoundToURL, cleanupOutdatedCaches } from 'workbox-precaching'
import { registerRoute, NavigationRoute } from 'workbox-routing'
import { NetworkFirst } from 'workbox-strategies'
import { ExpirationPlugin } from 'workbox-expiration'
import { CacheableResponsePlugin } from 'workbox-cacheable-response'
import { clientsClaim } from 'workbox-core'

precacheAndRoute(self.__WB_MANIFEST)
cleanupOutdatedCaches()

self.skipWaiting()
clientsClaim()

registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), {
  denylist: [/^\/api\//],
}))

// GET only -- the Cache Storage API can't store POST/PATCH/DELETE responses.
// Without method:'GET', every auth token exchange and mutation (all POST)
// hit cache.put(), threw, and surfaced as bare "Failed to fetch" on login
// and every write.
registerRoute(
  /^https:\/\/.*supabase\.co\/.*/i,
  new NetworkFirst({
    cacheName: 'supabase-api',
    networkTimeoutSeconds: 10,
    plugins: [
      new ExpirationPlugin({ maxEntries: 100, maxAgeSeconds: 60 * 60 }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  }),
  'GET'
)
