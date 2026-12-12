(function () {
  "use strict";

  /* Phase 9–10 — PTCB Flashcards PWA:
     1) Study Library unified sticky topbar & collapsible search panel with blur-before-hide keyboard dismissal.
     2) Service Worker registration, offline-readiness indicator and versioned update handling (scoped to ./).
     3) Phase 10 on-device acceptance verified (30/30); deterministic cache bump for update-notice capture.
     4) Phase 11 stage 6: offline readiness is reported only from the active worker's own cache, and only when that
        cache carries its completion marker (an interrupted install never counts). The update notice requires the
        same of the new worker's cache. The result of each check is recorded on <html data-ptcb-offline-ready>. */
  var CACHE_PREFIX = "ptcb-flashcards-";
  var doc = document;
  var root = doc.documentElement;
  var statusEl = doc.getElementById("pwa-status");
  var ready = false;
  var updateReady = false;

  /* ==================== Sticky Topbar & Collapsible Search ==================== */

  function syncBarHeight() {
    var bar = doc.getElementById("topbar");
    if (bar) {
      root.style.setProperty("--bar-h", bar.offsetHeight + "px");
    }
  }

  function initToolbar() {
    var jsControls = doc.querySelectorAll(".js-only");
    for (var i = 0; i < jsControls.length; i++) {
      jsControls[i].hidden = false;
    }

    var searchBtn = doc.getElementById("btn-search");
    var searchPanel = doc.getElementById("search-panel");
    var searchInput = doc.getElementById("q");
    var closeSearchBtn = doc.getElementById("btn-search-close");

    function setSearchOpen(open) {
      if (!searchPanel || !searchBtn) { return; }
      if (!open && searchInput) {
        searchInput.blur();
      }
      searchPanel.hidden = !open;
      searchBtn.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) {
        syncBarHeight();
        if (searchInput) { searchInput.focus(); }
      } else {
        if (searchInput && searchInput.value) {
          searchInput.value = "";
          searchInput.dispatchEvent(new Event("input", { bubbles: true }));
        }
        syncBarHeight();
      }
    }

    if (searchBtn) {
      searchBtn.addEventListener("click", function () {
        setSearchOpen(searchPanel.hidden);
      });
    }
    if (closeSearchBtn) {
      closeSearchBtn.addEventListener("click", function () {
        setSearchOpen(false);
      });
    }
    if (searchInput) {
      searchInput.addEventListener("input", syncBarHeight);
      if (searchInput.value) {
        setSearchOpen(true);
      }
    }
    doc.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && searchPanel && !searchPanel.hidden) {
        setSearchOpen(false);
      }
    });
    window.addEventListener("resize", syncBarHeight);
    syncBarHeight();
  }

  /* ==================== Offline Readiness & Service Worker ==================== */

  function setStatus(kind, text, showReload) {
    if (!statusEl) { return; }
    statusEl.className = "pwa-status" + (kind ? " is-" + kind : "");
    while (statusEl.firstChild) {
      statusEl.removeChild(statusEl.firstChild);
    }
    var msg = doc.createElement("span");
    msg.textContent = text;
    statusEl.appendChild(msg);
    if (showReload) {
      var link = doc.createElement("a");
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
    if (!ready) { return; }
    if (updateReady) {
      setStatus("update", "Updated reference cached for offline use.", true);
      return;
    }
    if (navigator.onLine === false) {
      setStatus("offline", "Offline ready \u00b7 Working offline", false);
    } else {
      setStatus("ready", "Offline ready", false);
    }
  }

  /* Ask the active worker which cache it serves (MessageChannel reply), with a short timeout. */
  function activeCacheInfo(worker) {
    return new Promise(function (resolve) {
      if (!worker) { resolve(null); return; }
      var channel = new MessageChannel();
      var timer = setTimeout(function () { resolve(null); }, 3000);
      channel.port1.onmessage = function (ev) {
        clearTimeout(timer);
        resolve(ev.data && ev.data.cacheName ? ev.data : null);
      };
      try {
        worker.postMessage({ type: "ptcb-cache-name" }, [channel.port2]);
      } catch (err) {
        clearTimeout(timer);
        resolve(null);
      }
    });
  }

  /* A cache is usable offline only if it exists (never created here), carries a valid completion marker for its own
     version (the same test as the worker's) and holds every file the marker lists. */
  function cacheIsComplete(name, markerPath) {
    return window.caches.has(name).then(function (exists) {
      if (!exists) { return false; }
      return window.caches.open(name).then(function (cache) {
        return cache.match(new URL(markerPath, window.location.href).href).then(function (res) {
          if (!res) { return false; }
          return res.json().then(function (m) {
            if (!m || typeof m.version !== "string" || name !== CACHE_PREFIX + m.version ||
                !Array.isArray(m.precache) || m.precache.length === 0) {
              return false;
            }
            return Promise.all(m.precache.map(function (e) {
              return cache.match(new URL(e[0], window.location.href).href);
            })).then(function (hits) {
              return hits.every(Boolean);
            });
          });
        });
      });
    }).catch(function () { return false; });
  }

  function recordReadiness(value) {
    doc.documentElement.setAttribute("data-ptcb-offline-ready", value ? "true" : "false");
    return value;
  }

  /* Whether `worker` (by default the controller or the active worker) serves a complete cache. */
  function hasFlashcardsCache(reg, worker) {
    if (!("caches" in window)) { return Promise.resolve(recordReadiness(false)); }
    worker = worker || navigator.serviceWorker.controller || (reg && reg.active);
    return activeCacheInfo(worker).then(function (info) {
      if (info) { return cacheIsComplete(info.cacheName, info.marker); }
      return false;
    }).then(recordReadiness);
  }

  function initServiceWorker() {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) {
      setStatus("unavailable", "Offline app caching is unavailable in this viewer.", false);
      return;
    }

    var hadController = Boolean(navigator.serviceWorker.controller);
    if (!hadController) {
      setStatus("caching", "Caching reference for offline use\u2026", false);
    }

    navigator.serviceWorker.addEventListener("controllerchange", function () {
      if (hadController) {
        updateReady = true;
      }
      hadController = true;
      hasFlashcardsCache(null).then(function (cached) {
        ready = cached;
        renderReadyState();
      });
    });

    window.addEventListener("online", renderReadyState);
    window.addEventListener("offline", renderReadyState);

    navigator.serviceWorker.register("./sw.js", { scope: "./" }).then(function (reg) {
      reg.addEventListener("updatefound", function () {
        var nw = reg.installing;
        if (!nw) { return; }
        nw.addEventListener("statechange", function () {
          if (nw.state === "installed" && navigator.serviceWorker.controller) {
            hasFlashcardsCache(reg, nw).then(function (cached) {
              if (cached) {
                updateReady = true;
                ready = true;
                renderReadyState();
              }
            });
          }
        });
      });

      return navigator.serviceWorker.ready.then(function () {
        return hasFlashcardsCache(reg).then(function (cached) {
          ready = cached;
          renderReadyState();
        });
      }).then(function () {
        doc.addEventListener("visibilitychange", function () {
          if (doc.visibilityState === "visible" && navigator.onLine !== false) {
            reg.update().catch(function () {});
          }
        });
      });
    }).catch(function () {
      setStatus("unavailable", "Offline app caching could not be enabled.", false);
    });
  }

  function init() {
    initToolbar();
    initServiceWorker();
  }

  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
