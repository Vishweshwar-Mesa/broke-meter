/*
 * Service worker: push notifications + an offline app shell (owner-approved audit P1 #17).
 * Financial data is never stored offline: /api/* and pages are never cached. Only the app's immutable
 * code files (/_next/static/, content-hashed) and a static offline page are kept, so opening the
 * installed app without a connection shows "You're offline" instead of the browser's error page.
 */
const SHELL = "bm-shell-v2"; // v2 (7 Dec): new logo, colours and offline page
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll([OFFLINE_URL, "/icons/icon-192-v2.png"])).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) =>
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  )
);

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return; // data: never touched
  if (req.mode === "navigate") {
    // Pages always come from the network; only when that fails, show the static offline page.
    event.respondWith(fetch(req).catch(() => caches.match(OFFLINE_URL)));
    return;
  }
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.open(SHELL).then(async (c) => {
        const hit = await c.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) c.put(req, res.clone());
        return res;
      })
    );
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = data.title || "Broke Meter"; // payloads always carry a brand-prefixed title from lib/brand.ts
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        body: data.body || "",
        tag: data.tag,
        data: { url: data.url || "/" },
        icon: "/icons/icon-192-v2.png",
        badge: "/icons/icon-192-v2.png",
      }),
      // Tell open app windows (bell wiggle + refresh the recent list). No payload content is passed on.
      self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => list.forEach((c) => c.postMessage({ type: "push" }))),
    ])
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ("focus" in c) {
          c.navigate(url);
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
