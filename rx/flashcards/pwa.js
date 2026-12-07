(function () {
  "use strict";

  /* Phase 9–10 — PTCB Flashcards PWA:
     1) Study Library unified sticky topbar & collapsible search panel with blur-before-hide keyboard dismissal.
     2) Service Worker registration, offline-readiness indicator and versioned update handling (scoped to ./).
     3) Phase 10 on-device acceptance verified (30/30); deterministic cache bump for update-notice capture. */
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

  function initServiceWorker() {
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
