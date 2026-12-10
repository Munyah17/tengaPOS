// Stub for `virtual:pwa-register` when building for the Capacitor Android
// wrapper (VITE_CAPACITOR=true in vite.config.js). A bundled WebView app has
// no service worker — the APK's own version IS the update mechanism — so
// registerSW becomes a no-op instead of pulling in the PWA plugin.
export function registerSW() {
  return () => {}
}
