(function () {
  "use strict";

  var META_CACHE = "study-lib-meta";
  var BOOKS_CACHE_PREFIX = "study-lib-books-";
  var BASE_URL = new URL("./", window.location.href);
  var META_URL = new URL("__meta__/active.json", BASE_URL).href;
  var SOURCE_INDEX_URL = new URL("__meta__/source-index.html", BASE_URL).href;

  /* Safety limits for client-side archive and file import */
  var LIMITS = {
    maxZipBytes: 100 * 1024 * 1024,       /* 100 MB compressed archive */
    maxFileBytes: 50 * 1024 * 1024,       /* 50 MB single decompressed HTML */
    maxTotalBytes: 150 * 1024 * 1024,     /* 150 MB total decompressed library */
    maxFiles: 64,
    maxFilenameLen: 120,
    metadataSliceChars: 96 * 1024
  };

  var RESERVED_NAMES = new Set([
    "sw.js",
    "app.js",
    "styles.css",
    "manifest.webmanifest"
  ]);

  /* DOM references */
  var el = {
    btnSettings: document.getElementById("btn-settings"),
    btnSettingsClose: document.getElementById("btn-settings-close"),
    settingsPanel: document.getElementById("settings-panel"),
    alertBanner: document.getElementById("alert-banner"),
    fileInput: document.getElementById("file-input"),
    viewEmpty: document.getElementById("view-empty"),
    viewLibrary: document.getElementById("view-library"),
    bookList: document.getElementById("book-list"),
    btnChooseFiles: document.getElementById("btn-choose-files"),
    btnReplace: document.getElementById("btn-replace"),
    btnExport: document.getElementById("btn-export"),
    btnRequestPersist: document.getElementById("btn-request-persist"),
    btnRemove: document.getElementById("btn-remove"),
    removeConfirm: document.getElementById("remove-confirm"),
    btnRemoveConfirm: document.getElementById("btn-remove-confirm"),
    btnRemoveCancel: document.getElementById("btn-remove-cancel"),
    statSw: document.getElementById("stat-sw"),
    statLibrary: document.getElementById("stat-library"),
    statStorage: document.getElementById("stat-storage"),
    statPersist: document.getElementById("stat-persist"),
    statImportMeta: document.getElementById("stat-import-meta"),
    footerEmpty: document.getElementById("footer-empty"),
    footerLibrary: document.getElementById("footer-library"),
    footerLibraryText: document.getElementById("footer-library-text"),
    footerMeta: document.getElementById("footer-meta")
  };

  var state = {
    busy: false,
    meta: null,
    swReady: false,
    swError: "",
    persisted: null,     /* true | false | null (unsupported) */
    storageEstimate: null
  };

  /* ==================== Formatting & UI Helpers ==================== */

  function formatBytes(bytes) {
    if (typeof bytes !== "number" || !isFinite(bytes) || bytes < 0) {
      return "—";
    }
    if (bytes < 1024) {
      return bytes + " B";
    }
    if (bytes < 1024 * 1024) {
      return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + " KB";
    }
    if (bytes < 1024 * 1024 * 1024) {
      return (bytes / (1024 * 1024)).toFixed(bytes < 100 * 1024 * 1024 ? 1 : 0) + " MB";
    }
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  }

  function formatDate(iso) {
    if (!iso) { return ""; }
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) { return ""; }
      return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
    } catch (e) {
      return "";
    }
  }

  function nextPaint() {
    return new Promise(function (resolve) {
      window.requestAnimationFrame(function () {
        window.requestAnimationFrame(resolve);
      });
    });
  }

  function showAlert(message, kind) {
    if (!message) {
      el.alertBanner.hidden = true;
      el.alertBanner.textContent = "";
      el.alertBanner.className = "alert-banner";
      return;
    }
    el.alertBanner.className = "alert-banner is-" + (kind || "info");
    el.alertBanner.textContent = message;
    el.alertBanner.hidden = false;
  }

  function setBusy(busy) {
    state.busy = busy;
    var controls = [
      el.btnChooseFiles,
      el.btnReplace,
      el.btnExport,
      el.btnRemove,
      el.btnRemoveConfirm,
      el.btnRequestPersist
    ];
    for (var i = 0; i < controls.length; i++) {
      if (controls[i]) {
        controls[i].disabled = busy;
      }
    }
  }

  function setSettingsOpen(open) {
    el.settingsPanel.hidden = !open;
    el.btnSettings.setAttribute("aria-expanded", open ? "true" : "false");
    if (!open) {
      el.removeConfirm.hidden = true;
    } else {
      refreshStorageInfo();
    }
  }

  function createCheckSvg() {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "status-check");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.1");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    var circle = document.createElementNS(ns, "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "9.5");
    svg.appendChild(circle);

    var path = document.createElementNS(ns, "path");
    path.setAttribute("d", "m8.5 12.2 2.4 2.4 4.8-4.8");
    svg.appendChild(path);
    return svg;
  }

  /* ==================== Reading Progress Integration ==================== */

  function readBookProgress(slug) {
    if (!slug) { return null; }
    try {
      var raw = window.localStorage ? window.localStorage.getItem("ptcb-tb:pos:" + slug) : null;
      if (!raw) { return null; }
      var pos = JSON.parse(raw);
      if (pos && typeof pos.y === "number" && pos.y > 120) {
        return {
          title: typeof pos.title === "string" ? pos.title : "",
          pct: typeof pos.pct === "number" ? pos.pct : 0
        };
      }
    } catch (e) {
      /* Storage unavailable or malformed JSON */
    }
    return null;
  }

  /* ==================== Cache Storage & Active Manifest ==================== */

  async function loadActiveMeta() {
    if (!("caches" in window)) {
      return null;
    }
    try {
      var metaCache = await caches.open(META_CACHE);
      var res = await metaCache.match(META_URL);
      if (!res) {
        return null;
      }
      var data = await res.json();
      if (!data || typeof data.activeCache !== "string" || !Array.isArray(data.books) || data.books.length === 0) {
        return null;
      }
      var hasCache = await caches.has(data.activeCache);
      if (!hasCache) {
        return null;
      }
      return data;
    } catch (e) {
      return null;
    }
  }

  async function refreshStorageInfo() {
    if (navigator.storage && typeof navigator.storage.persisted === "function") {
      try {
        state.persisted = await navigator.storage.persisted();
      } catch (e) {
        state.persisted = null;
      }
    } else {
      state.persisted = null;
    }

    if (navigator.storage && typeof navigator.storage.estimate === "function") {
      try {
        state.storageEstimate = await navigator.storage.estimate();
      } catch (e) {
        state.storageEstimate = null;
      }
    } else {
      state.storageEstimate = null;
    }

    renderStatus();
  }

  async function requestPersistentStorage(quiet) {
    if (!navigator.storage || typeof navigator.storage.persist !== "function") {
      state.persisted = null;
      renderStatus();
      if (!quiet) {
        showAlert("This browser does not expose the Persistent Storage API.", "warn");
      }
      return false;
    }

    try {
      var granted = await navigator.storage.persist();
      state.persisted = Boolean(granted);
      await refreshStorageInfo();
      if (!quiet) {
        if (granted) {
          showAlert("Persistent browser storage granted. Your library is protected from automatic eviction.", "success");
        } else {
          showAlert("Persistent storage was not granted yet. Installing the app to your home screen usually enables it.", "warn");
        }
      }
      return granted;
    } catch (e) {
      if (!quiet) {
        showAlert("Could not request persistent storage: " + (e && e.message ? e.message : "unknown error"), "warn");
      }
      return false;
    }
  }

  /* ==================== Service Worker Setup ==================== */

  async function initServiceWorker() {
    if (!("serviceWorker" in navigator)) {
      state.swReady = false;
      state.swError = "Service Workers are not supported in this browser or context.";
      renderStatus();
      return;
    }

    try {
      var reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });

      navigator.serviceWorker.addEventListener("controllerchange", function () {
        state.swReady = Boolean(navigator.serviceWorker.controller);
        renderStatus();
      });

      await navigator.serviceWorker.ready;
      state.swReady = Boolean(navigator.serviceWorker.controller || reg.active);
      state.swError = "";
      renderStatus();
    } catch (err) {
      state.swReady = false;
      state.swError = err && err.message ? err.message : "Failed to register service worker.";
      renderStatus();
    }
  }

  /* ==================== Validation & Dynamic Metadata ==================== */

  function isIgnoredZipEntry(rawName) {
    if (!rawName || rawName.endsWith("/")) {
      return true;
    }
    var parts = rawName.split("/");
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === "__MACOSX") {
        return true;
      }
    }
    var base = parts[parts.length - 1];
    if (base === ".DS_Store" || base === "Thumbs.db" || base.indexOf("._") === 0) {
      return true;
    }
    return false;
  }

  function validateRawPathSafety(rawName) {
    if (!rawName || typeof rawName !== "string") {
      throw new Error("Archive contains an empty filename.");
    }
    if (rawName.indexOf("\0") !== -1 || /[\x00-\x1f\x7f]/.test(rawName)) {
      throw new Error("Archive contains a filename with invalid control characters.");
    }
    if (rawName.indexOf("\\") !== -1) {
      throw new Error("Archive contains an unsafe backslash path: " + rawName);
    }
    if (rawName.startsWith("/")) {
      throw new Error("Archive contains an absolute path: " + rawName);
    }
    var segments = rawName.split("/");
    for (var i = 0; i < segments.length; i++) {
      if (segments[i] === ".." || segments[i] === ".") {
        throw new Error("Archive contains a disallowed path traversal entry: " + rawName);
      }
      if (segments[i] === "") {
        throw new Error("Archive contains a malformed path: " + rawName);
      }
    }
  }

  function validateSafeFilename(name) {
    if (!name || name.length > LIMITS.maxFilenameLen) {
      throw new Error("Invalid filename length: " + name);
    }
    if (name.indexOf("/") !== -1 || name.indexOf("\\") !== -1 || name.indexOf("..") !== -1) {
      throw new Error("Nested folders or relative paths are not supported: " + name);
    }
    if (!/^[A-Za-z0-9._ -]+$/.test(name)) {
      throw new Error("Filename contains unsupported characters: " + name);
    }
    var lower = name.toLowerCase();
    if (!lower.endsWith(".html") && !lower.endsWith(".htm")) {
      throw new Error("Only self-contained .html files are supported (found: " + name + ").");
    }
    if (RESERVED_NAMES.has(lower)) {
      throw new Error("Filename conflicts with an application shell file: " + name);
    }
  }

  function stripSingleRootFolder(entries) {
    if (entries.length === 0) {
      return entries;
    }
    var hasNested = entries.some(function (e) { return e.rawName.indexOf("/") !== -1; });
    if (!hasNested) {
      return entries.map(function (e) {
        return { name: e.rawName, bytes: e.bytes };
      });
    }

    var firstSeg = entries[0].rawName.split("/")[0];
    var allUnderSameSingleDir = entries.every(function (e) {
      var segs = e.rawName.split("/");
      return segs.length === 2 && segs[0] === firstSeg && segs[1].length > 0;
    });

    if (!allUnderSameSingleDir) {
      throw new Error("Archive contains nested subdirectories. Place all textbook HTML files in the archive root or a single folder.");
    }

    return entries.map(function (e) {
      return { name: e.rawName.split("/")[1], bytes: e.bytes };
    });
  }

  function decodeAndValidateHtml(filename, bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      throw new Error("File is empty: " + filename);
    }
    if (bytes.byteLength > LIMITS.maxFileBytes) {
      throw new Error("File exceeds the " + formatBytes(LIMITS.maxFileBytes) + " limit: " + filename);
    }
    /* Reject binary NUL bytes quickly */
    var probeLen = Math.min(bytes.byteLength, 8192);
    for (var i = 0; i < probeLen; i++) {
      if (bytes[i] === 0) {
        throw new Error("File does not appear to be valid HTML text: " + filename);
      }
    }

    var text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (err) {
      throw new Error("File is not valid UTF-8 HTML: " + filename);
    }

    var headProbe = text.slice(0, 4096).replace(/^\uFEFF/, "").trimStart();
    if (!/^<!doctype\s+html\b/i.test(headProbe) && !/^<html[\s>]/i.test(headProbe)) {
      throw new Error("File is not a valid HTML document: " + filename);
    }
    if (!/<body[\s>]/i.test(text.slice(0, LIMITS.metadataSliceChars)) && !/<body[\s>]/i.test(text)) {
      throw new Error("HTML document is missing a <body> element: " + filename);
    }

    return text;
  }

  function humanizeFilename(filename) {
    return filename
      .replace(/\.html?$/i, "")
      .replace(/[-_]+/g, " ")
      .replace(/\b\w/g, function (c) { return c.toUpperCase(); })
      .trim();
  }

  function parseIndexHints(indexHtmlText) {
    var hints = Object.create(null);
    var order = [];
    try {
      var doc = new DOMParser().parseFromString(indexHtmlText, "text/html");
      var cards = doc.querySelectorAll(".book-card[href], a[href]");
      for (var i = 0; i < cards.length; i++) {
        var href = (cards[i].getAttribute("href") || "").trim();
        if (!href || href.startsWith("#") || /^[a-z]+:/i.test(href)) {
          continue;
        }
        var cleanHref = href.replace(/^\.\//, "").split("#")[0].split("?")[0];
        if (!/\.html?$/i.test(cleanHref)) {
          continue;
        }
        var key = cleanHref.toLowerCase();
        if (order.indexOf(key) === -1) {
          order.push(key);
        }
        var titleEl = cards[i].querySelector(".book-card-title");
        var edEl = cards[i].querySelector(".book-card-ed");
        var descEl = cards[i].querySelector(".book-card-desc");
        if (!hints[key]) {
          hints[key] = {
            title: titleEl ? titleEl.textContent.trim() : "",
            edition: edEl ? edEl.textContent.trim() : "",
            description: descEl ? descEl.textContent.trim() : ""
          };
        }
      }
    } catch (e) {
      /* Optional hints only */
    }
    return { hints: hints, order: order };
  }

  function extractBookMetadata(filename, htmlText, byteLength, indexHint) {
    var slice = htmlText.length > LIMITS.metadataSliceChars
      ? htmlText.slice(0, LIMITS.metadataSliceChars)
      : htmlText;

    var doc = new DOMParser().parseFromString(slice, "text/html");
    var body = doc.body;
    var slugAttr = body ? (body.getAttribute("data-book") || "").trim() : "";
    var slug = slugAttr || filename.replace(/\.html?$/i, "");

    var h1Book = doc.querySelector("h1.book-title");
    var titleEl = doc.querySelector("title");
    var firstH1 = doc.querySelector("h1");
    var title = (h1Book && h1Book.textContent.trim())
      || (titleEl && titleEl.textContent.trim())
      || (firstH1 && firstH1.textContent.trim())
      || (indexHint && indexHint.title)
      || humanizeFilename(filename);

    var edition = "";
    var eyebrow = doc.querySelector(".book-eyebrow");
    if (eyebrow) {
      var rawEye = eyebrow.textContent.trim();
      var dotIdx = rawEye.indexOf("·");
      var candidate = (dotIdx >= 0 ? rawEye.slice(0, dotIdx) : rawEye).trim();
      if (candidate && candidate.length <= 32 && !/^offline/i.test(candidate)) {
        edition = candidate;
      }
    }
    if (!edition && indexHint && indexHint.edition) {
      edition = indexHint.edition;
    }

    var stats = [];
    var pills = doc.querySelectorAll(".book-meta .meta-pill");
    for (var i = 0; i < pills.length && stats.length < 4; i++) {
      var txt = pills[i].textContent.trim();
      if (txt) {
        stats.push(txt);
      }
    }

    var metaDesc = doc.querySelector('meta[name="description"]');
    var description = (metaDesc && metaDesc.getAttribute("content") ? metaDesc.getAttribute("content").trim() : "")
      || (indexHint && indexHint.description)
      || "";

    return {
      filename: filename,
      slug: slug,
      title: title,
      edition: edition,
      description: description,
      stats: stats,
      bytes: byteLength
    };
  }

  function hasZipMagic(bytes) {
    if (!bytes || bytes.byteLength < 4) {
      return false;
    }
    return bytes[0] === 0x50 && bytes[1] === 0x4b && (
      (bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08)
    );
  }

  async function extractZipFile(file) {
    if (typeof window.fflate === "undefined" || typeof window.fflate.unzipSync !== "function") {
      throw new Error("ZIP library failed to load. Refresh the page and try again.");
    }
    if (file.size === 0) {
      throw new Error("The selected ZIP archive is empty.");
    }
    if (file.size > LIMITS.maxZipBytes) {
      throw new Error("ZIP archive exceeds the " + formatBytes(LIMITS.maxZipBytes) + " limit.");
    }

    var ab = await file.arrayBuffer();
    var zipBytes = new Uint8Array(ab);
    if (!hasZipMagic(zipBytes)) {
      throw new Error("Selected file is not a valid ZIP archive.");
    }

    var declaredCount = 0;
    var declaredTotal = 0;
    var unzipped;

    try {
      unzipped = window.fflate.unzipSync(zipBytes, {
        filter: function (entry) {
          if (isIgnoredZipEntry(entry.name)) {
            return false;
          }
          validateRawPathSafety(entry.name);

          declaredCount += 1;
          if (declaredCount > LIMITS.maxFiles) {
            throw new Error("Archive contains more than " + LIMITS.maxFiles + " files.");
          }

          var base = entry.name.split("/").pop();
          var lowerBase = base.toLowerCase();
          if (!lowerBase.endsWith(".html") && !lowerBase.endsWith(".htm")) {
            throw new Error("Archive contains an unsupported file type: " + entry.name);
          }

          if (typeof entry.originalSize === "number") {
            if (entry.originalSize > LIMITS.maxFileBytes) {
              throw new Error("Archive entry exceeds the " + formatBytes(LIMITS.maxFileBytes) + " limit: " + entry.name);
            }
            declaredTotal += entry.originalSize;
            if (declaredTotal > LIMITS.maxTotalBytes) {
              throw new Error("Decompressed archive exceeds the " + formatBytes(LIMITS.maxTotalBytes) + " total limit.");
            }
          }
          return true;
        }
      });
    } catch (err) {
      if (err && err.message && (
        err.message.indexOf("Archive ") === 0 ||
        err.message.indexOf("Decompressed ") === 0
      )) {
        throw err;
      }
      throw new Error("Could not extract ZIP archive (file may be corrupted or encrypted).");
    }

    var rawNames = Object.keys(unzipped);
    if (rawNames.length === 0) {
      throw new Error("ZIP archive does not contain any HTML textbook files.");
    }

    var rawEntries = rawNames.map(function (name) {
      return { rawName: name, bytes: unzipped[name] };
    });

    return stripSingleRootFolder(rawEntries);
  }

  async function readDirectHtmlFiles(fileList) {
    if (fileList.length > LIMITS.maxFiles) {
      throw new Error("Too many files selected (maximum " + LIMITS.maxFiles + ").");
    }
    var entries = [];
    var total = 0;
    for (var i = 0; i < fileList.length; i++) {
      var f = fileList[i];
      validateSafeFilename(f.name);
      if (f.size > LIMITS.maxFileBytes) {
        throw new Error("File exceeds the " + formatBytes(LIMITS.maxFileBytes) + " limit: " + f.name);
      }
      total += f.size;
      if (total > LIMITS.maxTotalBytes) {
        throw new Error("Selected files exceed the " + formatBytes(LIMITS.maxTotalBytes) + " total limit.");
      }
      var ab = await f.arrayBuffer();
      entries.push({ name: f.name, bytes: new Uint8Array(ab) });
    }
    return entries;
  }

  /* ==================== Atomic Import Pipeline ==================== */

  function randomTag() {
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      var arr = new Uint8Array(4);
      window.crypto.getRandomValues(arr);
      return Array.from(arr, function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    }
    return Math.random().toString(16).slice(2, 10);
  }

  async function importFiles(fileList) {
    if (state.busy || !fileList || fileList.length === 0) {
      return;
    }

    if (!("caches" in window)) {
      showAlert("Cache Storage is unavailable in this browser context. Open this page over HTTPS.", "error");
      return;
    }

    setBusy(true);
    showAlert("Validating selected files…", "info");
    await nextPaint();

    var stagingCacheName = null;

    try {
      var files = Array.prototype.slice.call(fileList);
      var zipFiles = files.filter(function (f) {
        var n = f.name.toLowerCase();
        return n.endsWith(".zip") || f.type === "application/zip" || f.type === "application/x-zip-compressed";
      });

      var entries;
      var sourceName;
      var sourceKind;

      if (zipFiles.length === 1 && files.length === 1) {
        showAlert("Extracting ZIP archive locally…", "info");
        await nextPaint();
        entries = await extractZipFile(zipFiles[0]);
        sourceName = zipFiles[0].name;
        sourceKind = "zip";
      } else if (zipFiles.length > 0) {
        throw new Error("Select either a single .zip archive or one or more .html textbook files.");
      } else {
        entries = await readDirectHtmlFiles(files);
        sourceName = files.length === 1 ? files[0].name : files.length + " HTML files";
        sourceKind = "html";
      }

      /* Post-extraction validation: filenames, uniqueness, actual decompressed byte limits, UTF-8 HTML */
      var seenLower = new Set();
      var actualTotalBytes = 0;
      var validated = [];

      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        validateSafeFilename(entry.name);
        var low = entry.name.toLowerCase();
        if (seenLower.has(low)) {
          throw new Error("Duplicate filename in import: " + entry.name);
        }
        seenLower.add(low);

        actualTotalBytes += entry.bytes.byteLength;
        if (actualTotalBytes > LIMITS.maxTotalBytes) {
          throw new Error("Decompressed content exceeds the " + formatBytes(LIMITS.maxTotalBytes) + " total limit.");
        }

        var htmlText = decodeAndValidateHtml(entry.name, entry.bytes);
        validated.push({
          name: entry.name,
          lower: low,
          bytes: entry.bytes,
          htmlText: htmlText
        });
      }

      /* Separate optional static index.html (when accompanied by textbook HTML files) */
      var sourceIndex = null;
      var bookEntries = validated;
      if (validated.length > 1) {
        var idxItem = validated.find(function (v) {
          return v.lower === "index.html" || v.lower === "index.htm";
        });
        if (idxItem) {
          sourceIndex = idxItem;
          bookEntries = validated.filter(function (v) { return v !== idxItem; });
        }
      }

      if (bookEntries.length === 0) {
        throw new Error("No textbook HTML files were found in the selection.");
      }

      var indexHints = sourceIndex ? parseIndexHints(sourceIndex.htmlText) : { hints: Object.create(null), order: [] };
      var books = bookEntries.map(function (item) {
        return extractBookMetadata(item.name, item.htmlText, item.bytes.byteLength, indexHints.hints[item.lower]);
      });

      /* Preserve index card ordering when present; otherwise sort alphabetically by title */
      books.sort(function (a, b) {
        var ia = indexHints.order.indexOf(a.filename.toLowerCase());
        var ib = indexHints.order.indexOf(b.filename.toLowerCase());
        if (ia !== -1 && ib !== -1) { return ia - ib; }
        if (ia !== -1) { return -1; }
        if (ib !== -1) { return 1; }
        return a.title.localeCompare(b.title);
      });

      showAlert("Storing " + books.length + " textbook" + (books.length === 1 ? "" : "s") + " in offline cache…", "info");
      await nextPaint();

      /* Atomic staged write: populate new cache completely before swapping active pointer */
      stagingCacheName = BOOKS_CACHE_PREFIX + Date.now() + "-" + randomTag();
      var stagingCache = await caches.open(stagingCacheName);

      var bookBytesTotal = 0;
      for (var j = 0; j < bookEntries.length; j++) {
        var bEntry = bookEntries[j];
        var bookUrl = new URL("books/" + encodeURIComponent(bEntry.name), BASE_URL).href;
        var res = new Response(bEntry.bytes, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store"
          }
        });
        await stagingCache.put(bookUrl, res);
        bookBytesTotal += bEntry.bytes.byteLength;
      }

      if (sourceIndex) {
        await stagingCache.put(
          SOURCE_INDEX_URL,
          new Response(sourceIndex.bytes, {
            status: 200,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "X-Content-Type-Options": "nosniff",
              "Cache-Control": "no-store"
            }
          })
        );
      }

      /* Verify every textbook landed in staging cache before committing */
      for (var k = 0; k < books.length; k++) {
        var verifyUrl = new URL("books/" + encodeURIComponent(books[k].filename), BASE_URL).href;
        var verifyHit = await stagingCache.match(verifyUrl);
        if (!verifyHit) {
          throw new Error("Cache verification failed for " + books[k].filename + ".");
        }
      }

      var newMeta = {
        version: 1,
        activeCache: stagingCacheName,
        importedAt: new Date().toISOString(),
        sourceName: sourceName,
        sourceKind: sourceKind,
        bookCount: books.length,
        totalBytes: bookBytesTotal,
        hasSourceIndex: Boolean(sourceIndex),
        sourceIndexName: sourceIndex ? sourceIndex.name : null,
        books: books
      };

      /* Commit active pointer atomically */
      var metaCache = await caches.open(META_CACHE);
      await metaCache.put(
        META_URL,
        new Response(JSON.stringify(newMeta), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store"
          }
        })
      );

      /* Commit succeeded — stagingCacheName is now live; clean up superseded book caches */
      var committedName = stagingCacheName;
      stagingCacheName = null;

      var allCacheKeys = await caches.keys();
      await Promise.all(
        allCacheKeys.map(function (key) {
          if (key.indexOf(BOOKS_CACHE_PREFIX) === 0 && key !== committedName) {
            return caches.delete(key);
          }
          return Promise.resolve(false);
        })
      );

      state.meta = newMeta;
      setSettingsOpen(false);
      renderAll();

      /* Request persistent browser storage automatically if not yet granted */
      if (state.persisted !== true) {
        await requestPersistentStorage(true);
      } else {
        await refreshStorageInfo();
      }

      var noun = books.length === 1 ? "textbook" : "textbooks";
      showAlert("Imported " + books.length + " " + noun + " (" + formatBytes(bookBytesTotal) + ") for offline reading.", "success");
    } catch (err) {
      /* Roll back staging cache; existing active library remains completely untouched */
      if (stagingCacheName) {
        try {
          await caches.delete(stagingCacheName);
        } catch (cleanupErr) {
          /* Best-effort cleanup */
        }
      }
      var preservedNote = state.meta ? " Your existing library was preserved." : "";
      var reason = err && err.message ? err.message : "Import failed.";
      if (err && err.name === "QuotaExceededError") {
        reason = "Not enough browser storage space available to store this library.";
      }
      showAlert(reason + preservedNote, "error");
    } finally {
      setBusy(false);
    }
  }

  /* ==================== ZIP Export ==================== */

  async function exportLibraryZip() {
    if (state.busy || !state.meta) {
      return;
    }
    if (typeof window.fflate === "undefined" || typeof window.fflate.zipSync !== "function") {
      showAlert("ZIP library is unavailable. Refresh the page and try again.", "error");
      return;
    }

    setBusy(true);
    showAlert("Building ZIP export locally…", "info");
    await nextPaint();

    try {
      var booksCache = await caches.open(state.meta.activeCache);
      var zipMap = Object.create(null);

      if (state.meta.hasSourceIndex) {
        var idxRes = await booksCache.match(SOURCE_INDEX_URL);
        if (idxRes) {
          var idxName = state.meta.sourceIndexName || "index.html";
          zipMap[idxName] = new Uint8Array(await idxRes.arrayBuffer());
        }
      }

      for (var i = 0; i < state.meta.books.length; i++) {
        var book = state.meta.books[i];
        var bookUrl = new URL("books/" + encodeURIComponent(book.filename), BASE_URL).href;
        var res = await booksCache.match(bookUrl);
        if (!res) {
          throw new Error("Cached file missing during export: " + book.filename);
        }
        zipMap[book.filename] = new Uint8Array(await res.arrayBuffer());
      }

      var zipped = window.fflate.zipSync(zipMap, { level: 4 });
      var blob = new Blob([zipped], { type: "application/zip" });
      var downloadUrl = URL.createObjectURL(blob);

      var exportName = "study-library-export.zip";
      if (state.meta.sourceName && /\.zip$/i.test(state.meta.sourceName)) {
        exportName = state.meta.sourceName;
      }

      var a = document.createElement("a");
      a.href = downloadUrl;
      a.download = exportName;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);

      window.setTimeout(function () {
        URL.revokeObjectURL(downloadUrl);
      }, 30000);

      showAlert("Exported " + exportName + " (" + formatBytes(zipped.byteLength) + ").", "success");
    } catch (err) {
      showAlert("ZIP export failed: " + (err && err.message ? err.message : "unknown error"), "error");
    } finally {
      setBusy(false);
    }
  }

  /* ==================== Explicit Removal ==================== */

  async function removeLibrary() {
    if (state.busy) {
      return;
    }
    setBusy(true);
    try {
      var keys = await caches.keys();
      await Promise.all(
        keys.map(function (key) {
          if (key === META_CACHE || key.indexOf(BOOKS_CACHE_PREFIX) === 0) {
            return caches.delete(key);
          }
          return Promise.resolve(false);
        })
      );
      state.meta = null;
      setSettingsOpen(false);
      renderAll();
      await refreshStorageInfo();
      showAlert("Offline library removed from this device.", "info");
    } catch (err) {
      showAlert("Could not remove library: " + (err && err.message ? err.message : "unknown error"), "error");
    } finally {
      setBusy(false);
    }
  }

  /* ==================== Rendering ==================== */

  function renderStatus() {
    /* Service worker / offline readiness */
    if (state.swReady) {
      el.statSw.textContent = "Ready offline";
      el.statSw.className = "status-good";
    } else if (state.swError) {
      el.statSw.textContent = "Unavailable";
      el.statSw.className = "status-warn";
    } else {
      el.statSw.textContent = "Activating…";
      el.statSw.className = "";
    }

    /* Imported library stats */
    if (state.meta) {
      var count = state.meta.books.length;
      el.statLibrary.textContent = count + (count === 1 ? " book · " : " books · ") + formatBytes(state.meta.totalBytes);
      var importedWhen = formatDate(state.meta.importedAt);
      var metaParts = [];
      if (state.meta.sourceName) { metaParts.push("Source: " + state.meta.sourceName); }
      if (importedWhen) { metaParts.push("Imported " + importedWhen); }
      metaParts.push("Stored privately in browser Cache Storage; never uploaded.");
      el.statImportMeta.textContent = metaParts.join(" · ");
    } else {
      el.statLibrary.textContent = "None";
      el.statImportMeta.textContent = "";
    }

    /* Browser origin storage estimate */
    if (state.storageEstimate && typeof state.storageEstimate.usage === "number") {
      var usageTxt = formatBytes(state.storageEstimate.usage);
      if (typeof state.storageEstimate.quota === "number" && state.storageEstimate.quota > 0) {
        el.statStorage.textContent = usageTxt + " of " + formatBytes(state.storageEstimate.quota);
      } else {
        el.statStorage.textContent = usageTxt;
      }
    } else {
      el.statStorage.textContent = "Unavailable";
    }

    /* Persistent storage status */
    if (state.persisted === true) {
      el.statPersist.textContent = "Granted";
      el.statPersist.className = "status-good";
      el.btnRequestPersist.hidden = true;
    } else if (state.persisted === false) {
      el.statPersist.textContent = "Not granted";
      el.statPersist.className = "status-warn";
      el.btnRequestPersist.hidden = false;
    } else {
      el.statPersist.textContent = "Unsupported";
      el.statPersist.className = "";
      el.btnRequestPersist.hidden = true;
    }

    /* Compact footer status line */
    var footerParts = [];
    if (state.meta) {
      var n = state.meta.books.length;
      footerParts.push(n + (n === 1 ? " book" : " books") + " (" + formatBytes(state.meta.totalBytes) + ")");
    }
    footerParts.push(state.swReady ? "Offline ready" : (state.swError ? "Offline engine unavailable" : "Activating offline engine…"));
    if (state.persisted === true) {
      footerParts.push("Persistent storage granted");
    } else if (state.persisted === false) {
      footerParts.push("Persistent storage not granted");
    }
    el.footerMeta.textContent = footerParts.join(" · ");
  }

  function renderBookList() {
    while (el.bookList.firstChild) {
      el.bookList.removeChild(el.bookList.firstChild);
    }

    if (!state.meta || !state.meta.books.length) {
      return;
    }

    for (var i = 0; i < state.meta.books.length; i++) {
      var book = state.meta.books[i];
      var card = document.createElement("a");
      card.className = "book-card";
      card.href = "./books/" + encodeURIComponent(book.filename);
      card.setAttribute("data-book", book.slug);

      var head = document.createElement("div");
      head.className = "book-card-head";

      var titleEl = document.createElement("h2");
      titleEl.className = "book-card-title";
      titleEl.textContent = book.title;
      head.appendChild(titleEl);

      if (book.edition) {
        var edEl = document.createElement("span");
        edEl.className = "book-card-ed";
        edEl.textContent = book.edition;
        head.appendChild(edEl);
      }
      card.appendChild(head);

      var statusRow = document.createElement("div");
      statusRow.className = "book-card-status";
      statusRow.appendChild(createCheckSvg());
      var statusLabel = document.createElement("span");
      statusLabel.textContent = "Available offline";
      statusRow.appendChild(statusLabel);
      card.appendChild(statusRow);

      var metaRow = document.createElement("div");
      metaRow.className = "book-card-meta";
      if (Array.isArray(book.stats)) {
        for (var s = 0; s < book.stats.length; s++) {
          var pill = document.createElement("span");
          pill.className = "meta-pill";
          pill.textContent = book.stats[s];
          metaRow.appendChild(pill);
        }
      }
      var sizePill = document.createElement("span");
      sizePill.className = "meta-pill";
      sizePill.textContent = formatBytes(book.bytes);
      metaRow.appendChild(sizePill);
      card.appendChild(metaRow);

      var progress = readBookProgress(book.slug);
      if (progress) {
        var resumeEl = document.createElement("div");
        resumeEl.className = "book-card-resume";
        resumeEl.textContent = "Resume: " + (progress.title || "previous position") + " (" + progress.pct + "%)";
        card.appendChild(resumeEl);
      }

      el.bookList.appendChild(card);
    }
  }

  function renderAll() {
    var hasLib = Boolean(state.meta && state.meta.books && state.meta.books.length > 0);
    el.viewEmpty.hidden = hasLib;
    el.viewLibrary.hidden = !hasLib;
    el.btnSettings.hidden = !hasLib;
    el.footerEmpty.hidden = hasLib;
    el.footerLibrary.hidden = !hasLib;
    if (!hasLib) {
      setSettingsOpen(false);
    }
    renderBookList();
    renderStatus();
  }

  /* ==================== Event Wiring ==================== */

  function openFilePicker() {
    if (state.busy) { return; }
    el.fileInput.value = "";
    el.fileInput.click();
  }

  el.btnChooseFiles.addEventListener("click", openFilePicker);
  el.btnReplace.addEventListener("click", openFilePicker);

  el.fileInput.addEventListener("change", function () {
    var selected = Array.prototype.slice.call(el.fileInput.files || []);
    el.fileInput.value = "";
    if (selected.length > 0) {
      importFiles(selected);
    }
  });

  el.btnSettings.addEventListener("click", function () {
    setSettingsOpen(el.settingsPanel.hidden);
  });

  el.btnSettingsClose.addEventListener("click", function () {
    setSettingsOpen(false);
  });

  el.btnExport.addEventListener("click", exportLibraryZip);

  el.btnRequestPersist.addEventListener("click", function () {
    requestPersistentStorage(false);
  });

  el.btnRemove.addEventListener("click", function () {
    el.removeConfirm.hidden = !el.removeConfirm.hidden;
  });

  el.btnRemoveCancel.addEventListener("click", function () {
    el.removeConfirm.hidden = true;
  });

  el.btnRemoveConfirm.addEventListener("click", removeLibrary);

  /* Ensure service worker is controlling before opening a virtual textbook URL */
  el.bookList.addEventListener("click", function (event) {
    var link = event.target && event.target.closest ? event.target.closest("a.book-card") : null;
    if (!link) { return; }
    if (!("serviceWorker" in navigator)) {
      event.preventDefault();
      showAlert("Offline Service Worker is unavailable in this browser.", "error");
      return;
    }
    if (!navigator.serviceWorker.controller) {
      event.preventDefault();
      var href = link.href;
      showAlert("Activating offline reader…", "info");
      navigator.serviceWorker.ready.then(function () {
        window.location.href = href;
      }).catch(function () {
        showAlert("Offline engine is not active yet. Reload once and try again.", "error");
      });
    }
  });

  /* Refresh resume badges when returning from a textbook via Back/bfcache */
  window.addEventListener("pageshow", function () {
    if (state.meta) {
      renderBookList();
    }
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && !el.settingsPanel.hidden) {
      setSettingsOpen(false);
    }
  });

  /* ==================== Startup ==================== */

  async function init() {
    state.meta = await loadActiveMeta();
    renderAll();

    await Promise.all([
      initServiceWorker(),
      refreshStorageInfo()
    ]);

    if (state.meta && state.persisted === false) {
      await requestPersistentStorage(true);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
