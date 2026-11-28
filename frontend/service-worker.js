const CACHE_NAME = "sixtechx-shell-v2";
const APP_SHELL = ["/", "/index.html", "/style.css", "/script.js", "/manifest.webmanifest", "/icon.svg"];

self.addEventListener("install", event => {
    event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)));
    self.skipWaiting();
});

self.addEventListener("activate", event => {
    event.waitUntil(caches.keys().then(keys => Promise.all(
        keys.filter(key => key.startsWith("sixtechx-shell-") && key !== CACHE_NAME).map(key => caches.delete(key))
    )));
    self.clients.claim();
});

self.addEventListener("fetch", event => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

    event.respondWith(fetch(request).then(response => {
        if (response.ok && response.type === "basic") {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
    }).catch(async () => {
        const fallback = request.mode === "navigate" ? "/index.html" : request;
        return (await caches.match(fallback)) || Response.error();
    }));
});
