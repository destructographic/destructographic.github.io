(function () {
  "use strict";

  /* Phase 9 — PTCB Flashcards PWA registration, offline-readiness indicator and update handling.
     Strictly scoped to ./ (never touches sibling apps or caches). */
  var CACHE_PREFIX = "ptcb-flashcards-";
  var statusEl = document.getElementById("pwa-status");
  var ready = false;
  var updateReady = false;

  function setStatus(kind, text, showReload) {
    if (!statusEl) { return; }
    statusEl.className = "pwa-status" + (kind ? " is-" + kind : "");
    while (statusEl.firstChild) {
      statusEl.removeChild(statusEl.firstChild);
    }
    var msg = document.createElement("span");
    msg.textContent = text;
    statusEl.appendChild(msg);
    if (showReload) {
      var link = document.createElement("a");
      link.className = "pwa-reload";
      link.href = "./";
      link.textContent = "Reload";
      link.addEventListener("click", function (ev) {
        ev.preventDefault();
        window.location.reload();
      });
      statusEl.appendChild(link);
    }
    statusEl.hidden = false;
  }

  function renderReadyState() {
    if (updateReady) {
      setStatus("update", "Updated reference cached for offline use.", true);
      return;
    }
    if (!ready) { return; }
    if (navigator.onLine === false) {
      setStatus("offline", "Offline ready \u00b7 Working offline", false);
    } else {
      setStatus("ready", "Offline ready", false);
    }
  }

  function hasFlashcardsCache() {
    if (!("caches" in window)) { return Promise.resolve(false); }
    return window.caches.keys().then(function (keys) {
      var own = keys.filter(function (k) { return k.indexOf(CACHE_PREFIX) === 0; });
      if (!own.length) { return false; }
      return window.caches.open(own[own.length - 1]).then(function (cache) {
        return cache.match(new URL("./", window.location.href).href).then(function (hit) {
          if (hit) { return true; }
          return cache.match(new URL("index.html", window.location.href).href).then(Boolean);
        });
      });
    }).catch(function () { return false; });
  }

  function init() {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) {
      setStatus("unavailable", "Offline app caching is unavailable in this viewer.", false);
      return;
    }

    var hadController = Boolean(navigator.serviceWorker.controller);
    if (hadController) {
      ready = true;
      renderReadyState();
    } else {
      setStatus("caching", "Caching reference for offline use\u2026", false);
    }

    navigator.serviceWorker.addEventListener("controllerchange", function () {
      if (hadController) {
        updateReady = true;
        ready = true;
        renderReadyState();
      } else {
        hadController = true;
        ready = true;
        renderReadyState();
      }
    });

    window.addEventListener("online", renderReadyState);
    window.addEventListener("offline", renderReadyState);

    navigator.serviceWorker.register("./sw.js", { scope: "./" }).then(function (reg) {
      reg.addEventListener("updatefound", function () {
        var nw = reg.installing;
        if (!nw) { return; }
        nw.addEventListener("statechange", function () {
          if (nw.state === "installed" && navigator.serviceWorker.controller) {
            updateReady = true;
            ready = true;
            renderReadyState();
          }
        });
      });

      return navigator.serviceWorker.ready.then(function () {
        return hasFlashcardsCache().then(function (cached) {
          ready = Boolean(cached || navigator.serviceWorker.controller || reg.active);
          if (ready) {
            renderReadyState();
          }
        });
      }).then(function () {
        document.addEventListener("visibilitychange", function () {
          if (document.visibilityState === "visible" && navigator.onLine !== false) {
            reg.update().catch(function () {});
          }
        });
      });
    }).catch(function () {
      setStatus("unavailable", "Offline app caching could not be enabled.", false);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
