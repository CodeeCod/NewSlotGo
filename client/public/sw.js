const CACHE_NAME = "slotgo-shell-v1";
const OFFLINE_URL = "/offline.html";
const PRECACHE_URLS = [OFFLINE_URL, "/site.webmanifest", "/favicon.svg", "/apple-touch-icon.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("slotgo-") && key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  event.waitUntil(self.registration.showNotification(
    typeof data.title === "string" ? data.title : "SlotGo",
    { body: typeof data.body === "string" ? data.body : "У вас новая запись.",
      icon: "/favicon.svg", badge: "/favicon.svg",
      tag: typeof data.tag === "string" ? data.tag : "slotgo-notification",
      data: { url: typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/" },
      renotify: false }
  ));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) if (client.url.startsWith(self.location.origin) && "focus" in client) {
      await client.navigate(target); return client.focus();
    }
    return self.clients.openWindow(target);
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never store API responses, user avatars, booking data or authenticated pages.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/avatars/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => (await caches.match(OFFLINE_URL)) || Response.error())
    );
    return;
  }

  // Cache only versioned/static frontend resources. HTML and data remain network-only.
  if (["script", "style", "font", "image"].includes(request.destination)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok && response.type === "basic" && !response.headers.get("Cache-Control")?.includes("no-store")) {
          await cache.put(request, response.clone());
        }
        return response;
      })
    );
  }
});
