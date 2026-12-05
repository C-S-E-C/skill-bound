const CACHE_NAME = "app_files";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** Documents: the bootstrap page itself and every iframe page. */
function isDocumentRequest(request) {
    return request.mode === "navigate" || request.destination === "document";
}

self.addEventListener("fetch", (event) => {
    if (event.request.method !== "GET") return;
    const request = event.request;
    const sameOrigin = new URL(request.url).origin === self.location.origin;

    // Cross-origin assets (analytics, CDN, web fonts) are not ours to cache.
    // Leaving them to the browser means a blocked or offline request fails in
    // the page instead of rejecting this handler (that surfaced as
    // "FetchEvent ... resulted in a network error response").
    if (!sameOrigin) return;

    if (request.cache === "no-store") {
        event.respondWith(fetch(request).catch(() => Response.error()));
        return;
    }

    // Documents are network-first, the rest stays cache-first.
    //
    // The bootstrap page verifies and refreshes the cache, but it cannot replace
    // the document that is already running. Serving /index.html from the cache
    // therefore keeps an old loader alive after a deploy: it refreshes the
    // files, then still navigates to the URLs *it* was built with (for example
    // /app_files/index.html). The cached copy is only for offline use.
    if (isDocumentRequest(request)) {
        event.respondWith(
            fetch(request).catch(() =>
                caches.match(request).then((cached) => cached || Response.error())
            )
        );
        return;
    }

    event.respondWith(
        caches.match(request).then((cached) => cached || fetch(request).then((response) => {
            if (response.ok) {
                const copy = response.clone();
                caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
            }
            return response;
        }).catch(() => Response.error()))
    );
});
