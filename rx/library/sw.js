"use strict";

/*
 * Offline Study Library Service Worker
 * Scope: /rx/library/ (derived dynamically from self.registration.scope)
 *
 * Cache isolation contract:
 *   - study-lib-shell-*  : App shell assets only. Old shell caches are pruned on activate.
 *   - study-lib-meta     : Active library manifest pointer (__meta__/active.json). Never deleted by SW.
 *   - study-lib-books-*  : Imported textbook HTML files. Never deleted by SW.
 *
 * Privacy contract:
 *   - Requests under books/ or __meta__/ NEVER initiate network fetches.
 *   - Missing textbook entries fail locally with a 404 HTML response.
 */

var SHELL_CACHE_PREFIX = "study-lib-shell-";
var SHELL_CACHE = "study-lib-shell-v1";
var META_CACHE = "study-lib-meta";
var BOOKS_CACHE_PREFIX = "study-lib-books-";

var SHELL_PATHS = [
  "",
  "index.html",
  "styles.css",
  "app.js",
  "vendor/fflate.min.js",
  "manifest.webmanifest",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png"
];

var SHELL_SET = new Set(SHELL_PATHS);

function scopeBase() {
  return new URL(self.registration.scope);
}

self.addEventListener("install", function (event) {
  var base = scopeBase();
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      var reqs = SHELL_PATHS.map(function (rel) {
        var target = new URL(rel || "./", base).href;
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
          if (name.indexOf(SHELL_CACHE_PREFIX) === 0 && name !== SHELL_CACHE) {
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

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function localMissingResponse(relPath, baseUrl, hasLibrary) {
  var homeHref = baseUrl.pathname;
  var cssHref = new URL("styles.css", baseUrl).pathname;
  var displayName = escapeHtml(relPath || "requested page");
  var detail = hasLibrary
    ? "This file is not in your imported offline library. No network request was made."
    : "No offline library is currently imported on this device. No network request was made.";

  var html =
    "<!DOCTYPE html>\n" +
    "<html lang=\"en\">\n" +
    "<head>\n" +
    "  <meta charset=\"utf-8\">\n" +
    "  <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'\">\n" +
    "  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n" +
    "  <title>Textbook Not Found — Offline Study Library</title>\n" +
    "  <link rel=\"stylesheet\" href=\"" + escapeHtml(cssHref) + "\">\n" +
    "</head>\n" +
    "<body>\n" +
    "  <div class=\"app-shell\">\n" +
    "    <header class=\"app-header\">\n" +
    "      <div class=\"app-brand\">OFFLINE STUDY LIBRARY</div>\n" +
    "    </header>\n" +
    "    <main class=\"app-main\">\n" +
    "      <h1 class=\"hero-title\">Not in local library</h1>\n" +
    "      <p class=\"hero-sub\">" + detail + "</p>\n" +
    "      <div class=\"import-card\">\n" +
    "        <p class=\"import-sub\"><code>" + displayName + "</code></p>\n" +
    "        <a class=\"btn btn-primary\" href=\"" + escapeHtml(homeHref) + "\">← Return to library</a>\n" +
    "      </div>\n" +
    "    </main>\n" +
    "  </div>\n" +
    "</body>\n" +
    "</html>\n";

  return new Response(html, {
    status: 404,
    statusText: "Not Found",
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store"
    }
  });
}

async function handleBookRequest(relPath, baseUrl) {
  var bookRel = relPath === "books" ? "" : relPath.slice("books/".length);
  var lower = bookRel.toLowerCase();

  /* Relative <a href="index.html"> inside textbooks returns to the PWA library shell. */
  if (lower === "" || lower === "index.html" || lower === "index.htm") {
    return Response.redirect(baseUrl.href, 302);
  }

  /* Reject path traversal or nested segments immediately without network access. */
  if (bookRel.indexOf("/") !== -1 || bookRel.indexOf("\\") !== -1 || bookRel.indexOf("..") !== -1) {
    return localMissingResponse(bookRel, baseUrl, false);
  }

  var metaUrl = new URL("__meta__/active.json", baseUrl).href;
  var metaCache = await caches.open(META_CACHE);
  var metaRes = await metaCache.match(metaUrl);
  if (!metaRes) {
    return localMissingResponse(bookRel, baseUrl, false);
  }

  var meta;
  try {
    meta = await metaRes.json();
  } catch (err) {
    return localMissingResponse(bookRel, baseUrl, false);
  }

  if (!meta || typeof meta.activeCache !== "string" || meta.activeCache.indexOf(BOOKS_CACHE_PREFIX) !== 0) {
    return localMissingResponse(bookRel, baseUrl, false);
  }

  var booksCache = await caches.open(meta.activeCache);
  var exactUrl = new URL("books/" + bookRel, baseUrl).href;
  var hit = await booksCache.match(exactUrl);
  if (hit) {
    return hit;
  }

  try {
    var normalized = encodeURIComponent(decodeURIComponent(bookRel));
    if (normalized !== bookRel) {
      var normUrl = new URL("books/" + normalized, baseUrl).href;
      hit = await booksCache.match(normUrl);
      if (hit) {
        return hit;
      }
    }
  } catch (err) {
    /* Malformed percent-encoding: fall through to local 404. */
  }

  return localMissingResponse(bookRel, baseUrl, true);
}

async function handleShellRequest(request, relPath, baseUrl) {
  var shellCache = await caches.open(SHELL_CACHE);
  var canonical = new URL(relPath || "./", baseUrl).href;
  var cached = await shellCache.match(canonical);
  if (cached) {
    return cached;
  }

  if (relPath === "" || relPath === "index.html") {
    var fallbackIndex = await shellCache.match(new URL("index.html", baseUrl).href);
    if (fallbackIndex) {
      return fallbackIndex;
    }
  }

  try {
    var netRes = await fetch(request);
    if (netRes && netRes.ok) {
      shellCache.put(canonical, netRes.clone());
    }
    return netRes;
  } catch (err) {
    if (request.mode === "navigate") {
      var offlineHome = await shellCache.match(new URL("./", baseUrl).href);
      if (offlineHome) {
        return offlineHome;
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

  /* Virtual textbook URLs: strictly local Cache Storage, never network. */
  if (relPath === "books" || relPath.indexOf("books/") === 0) {
    event.respondWith(handleBookRequest(relPath, baseUrl));
    return;
  }

  /* Internal metadata namespace: never expose over HTTP or network. */
  if (relPath === "__meta__" || relPath.indexOf("__meta__/") === 0) {
    event.respondWith(
      new Response("Not found", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      })
    );
    return;
  }

  /* Known PWA shell assets: cache-first with safe fallback. */
  if (SHELL_SET.has(relPath)) {
    event.respondWith(handleShellRequest(event.request, relPath, baseUrl));
    return;
  }

  /* Any other path under /rx/library/ fails locally so missing textbook links never hit the network. */
  event.respondWith(localMissingResponse(relPath, baseUrl, false));
});
