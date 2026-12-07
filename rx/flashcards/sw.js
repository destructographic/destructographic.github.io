"use strict";

/*
 * PTCB Flashcards Service Worker
 * Scope: ./ (/rx/flashcards/, derived dynamically from self.registration.scope)
 *
 * Cache isolation contract:
 *   - ptcb-flashcards-* : Complete flashcards reference and PWA assets only.
 *   - On activate, prunes ONLY outdated ptcb-flashcards-* caches; never touches
 *     sibling apps (such as the Study Library) or unrelated caches.
 */

var CACHE_PREFIX = "ptcb-flashcards-";
var CACHE_NAME = "ptcb-flashcards-1e078724955c";

/* Precached files (index.html is stored once and served for both "./" and "index.html"). */
var PRECACHE_PATHS = [
  "index.html",
  "pwa.css",
  "pwa.js",
  "manifest.webmanifest",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "icons/apple-touch-icon.png"
];

var ASSET_SET = new Set([""].concat(PRECACHE_PATHS));

function scopeBase() {
  return new URL(self.registration.scope);
}

self.addEventListener("install", function (event) {
  var base = scopeBase();
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      var reqs = PRECACHE_PATHS.map(function (rel) {
        var target = new URL(rel, base).href;
        return new Request(target, { cache: "reload" });
      });
      return cache.addAll(reqs);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.map(function (name) {
          if (name.indexOf(CACHE_PREFIX) === 0 && name !== CACHE_NAME) {
            return caches.delete(name);
          }
          return Promise.resolve(false);
        })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

async function handleAssetRequest(request, relPath, baseUrl) {
  var cache = await caches.open(CACHE_NAME);
  var cacheKey = (relPath === "" || relPath === "index.html") ? "index.html" : relPath;
  var canonical = new URL(cacheKey, baseUrl).href;
  var cached = await cache.match(canonical);
  if (cached) {
    return cached;
  }

  try {
    var netRes = await fetch(request);
    if (netRes && netRes.ok) {
      cache.put(canonical, netRes.clone());
    }
    return netRes;
  } catch (err) {
    if (request.mode === "navigate") {
      var offlineIndex = await cache.match(new URL("index.html", baseUrl).href);
      if (offlineIndex) {
        return offlineIndex;
      }
    }
    return new Response("Offline", {
      status: 503,
      statusText: "Service Unavailable",
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }
}

self.addEventListener("fetch", function (event) {
  if (event.request.method !== "GET") {
    return;
  }

  var baseUrl = scopeBase();
  var reqUrl;
  try {
    reqUrl = new URL(event.request.url);
  } catch (err) {
    return;
  }

  if (reqUrl.origin !== baseUrl.origin || reqUrl.pathname.indexOf(baseUrl.pathname) !== 0) {
    return;
  }

  var relPath = reqUrl.pathname.slice(baseUrl.pathname.length);
  if (ASSET_SET.has(relPath)) {
    event.respondWith(handleAssetRequest(event.request, relPath, baseUrl));
  }
});
