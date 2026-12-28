/**
 * PWA on the phone (brief-21 §4). The service worker caches the app shell only — never /api or /ws.
 * Plain http on a LAN/Tailscale IP isn't a secure context, so `serviceWorker` is usually missing there (sec-15 S4):
 * feature-detect and fail silently. Registered only in remote mode (the laptop UI stays uncached).
 */
export function registerShell(): void {
  if (import.meta.env.DEV) return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
    // no offline shell — the app still works online
  });
}
