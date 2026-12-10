// Dev-only self-reload for an UNPACKED Keyline, so a live test only needs a
// branch switch (`git checkout`) in the folder Chrome loads, never a click on
// chrome://extensions.
//
// Active only when BOTH hold:
//   1. chrome.management.getSelf() says installType "development" (unpacked;
//      never true for the Web Store build), and
//   2. the opt-in marker file `dev-autoreload.flag` exists at the extension
//      root. It is gitignored and never packaged (release.sh zips only
//      manifest.json, icons and src), so a checkout only auto-reloads where
//      someone created the flag on purpose (the Chrome test copy, not the
//      main checkout Nick's everyday browser runs).
//
// Mechanism: a Gmail tab's content script asks "inboxkeys:dev-check" every few
// seconds once the worker has said dev mode is on. The worker hashes every file
// the manifest loads (read fresh from disk via fetch of the extension URL),
// keeps the first hash for this load in chrome.storage.session (cleared by a
// reload), and calls chrome.runtime.reload() once the files changed, are
// loadable, and held still for one more check (see check()). After a
// reload (onInstalled, reason "update") it reloads open Gmail and Calendar
// tabs, whose old content scripts are orphaned by then. No new permission:
// getSelf needs none, storage.session is covered by "storage", and tab
// queries by URL ride on the existing host permissions.
(function (root) {
  const FLAG = "dev-autoreload.flag";
  const TAB_URLS = ["https://mail.google.com/*", "https://calendar.google.com/*"];

  function create(chromeApi, fetchFn) {
    const c = chromeApi;
    let enabled = null; // cached per worker lifetime

    async function isEnabled() {
      if (enabled !== null) return enabled;
      let dev = false;
      try {
        const self = await c.management.getSelf();
        dev = !!self && self.installType === "development";
      } catch (_) {
        dev = false;
      }
      if (dev) {
        try {
          const r = await fetchFn(c.runtime.getURL(FLAG), { cache: "no-store" });
          dev = !!(r && r.ok);
        } catch (_) {
          dev = false;
        }
      }
      enabled = dev;
      return enabled;
    }

    // The files to watch come from the manifest ON DISK, not the loaded one:
    // a checkout can add or rename content scripts, and the new set is what
    // Chrome will try to load.
    function filesOf(m) {
      const files = new Set(["manifest.json"]);
      for (const cs of (m && m.content_scripts) || []) {
        for (const f of [...(cs.js || []), ...(cs.css || [])]) files.add(f);
      }
      if (m && m.background && m.background.service_worker) files.add(m.background.service_worker);
      files.add("src/background/dev-reload.js");
      return [...files];
    }

    function watchedFiles() {
      return filesOf(c.runtime.getManifest() || {});
    }

    async function read(f) {
      try {
        const r = await fetchFn(c.runtime.getURL(f), { cache: "no-store" });
        return r && r.ok ? await r.text() : null;
      } catch (_) {
        return null;
      }
    }

    // Reads the extension as Chrome would load it now. loadable is false while
    // the folder is mid-change (a git checkout writes files one by one): the
    // manifest doesn't parse, or a file it lists is missing. Reloading then
    // makes Chrome fail to load the unpacked extension, and a failed unpacked
    // extension stays unloaded (no worker left to retry) until someone clicks
    // reload on chrome://extensions. FNV-1a over every file: cheap, order-stable.
    async function snapshot() {
      const manifestText = await read("manifest.json");
      let m = null;
      try {
        m = manifestText === null ? null : JSON.parse(manifestText);
      } catch (_) {
        m = null;
      }
      const files = m ? filesOf(m) : watchedFiles();
      let loadable = !!m;
      let h = 0x811c9dc5;
      for (const f of files) {
        const text = f === "manifest.json" ? manifestText : await read(f);
        if (text === null) loadable = false;
        const s = f + "\n" + (text === null ? "<missing>" : text);
        for (let i = 0; i < s.length; i++) {
          h ^= s.charCodeAt(i);
          h = Math.imul(h, 0x01000193) >>> 0;
        }
      }
      return { stamp: h.toString(16), loadable };
    }

    async function stamp() {
      return (await snapshot()).stamp;
    }

    // Returns { dev } and reloads the extension when the files changed, but
    // only once the new files are loadable AND the same on two checks in a row
    // (a few seconds apart), so a checkout in progress never triggers it.
    async function check() {
      if (!(await isEnabled())) return { dev: false };
      const now = await snapshot();
      const got = (await c.storage.session.get(["devStamp", "devPending"])) || {};
      const base = got.devStamp;
      if (!base) {
        if (now.loadable) await c.storage.session.set({ devStamp: now.stamp });
        return { dev: true, changed: false };
      }
      if (now.stamp === base || !now.loadable) {
        if (got.devPending) await c.storage.session.set({ devPending: "" });
        return { dev: true, changed: false };
      }
      if (got.devPending === now.stamp) {
        c.runtime.reload();
        return { dev: true, changed: true };
      }
      await c.storage.session.set({ devPending: now.stamp });
      return { dev: true, changed: false };
    }

    async function onInstalled(details) {
      if (!details || details.reason !== "update") return false;
      if (!(await isEnabled())) return false;
      const tabs = await c.tabs.query({ url: TAB_URLS });
      for (const t of tabs || []) {
        try {
          c.tabs.reload(t.id);
        } catch (_) {}
      }
      return true;
    }

    return { isEnabled, stamp, snapshot, check, onInstalled, watchedFiles };
  }

  root.KeylineDevReload = { create, FLAG };
  if (typeof module !== "undefined" && module.exports) module.exports = { create, FLAG };
})(typeof self !== "undefined" ? self : globalThis);
