// Self-cleaning service worker: removes legacy caches and unregisters itself
// so Vercel deployments never serve stale HTML or mismatched Next.js JS chunks.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.registration.unregister())
      .then(() => self.clients.matchAll({ type: "window" }))
      .then((clients) => {
        clients.forEach((client) => {
          client.navigate(client.url);
        });
      })
      .catch(() => {})
  );
});
