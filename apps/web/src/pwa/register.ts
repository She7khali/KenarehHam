/** Registers the service worker (installable app, offline shell, push). Production builds only: in development a worker would cache stale code. */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      /* private window or blocked: the app works the same without it */
    });
  });
}
