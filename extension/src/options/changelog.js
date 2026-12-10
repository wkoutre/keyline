// The settings page's Changelog section: every release of Keyline, newest
// first, with what it changed. Nobody writes the list: scripts/gen-changelog.py
// reads it from git history when the store zip is built (extension/release.sh
// writes src/changelog.json), and the publish workflow posts the same entry as
// each GitHub Release's notes. An unpacked copy from a plain checkout has no
// changelog.json until `npm run changelog`; the section then says so.
(function (root) {
  const SHOWN = 5; // releases shown before "Show all"

  // "0.7.20" as [0, 7, 20]; null if it isn't three whole numbers.
  function parts(v) {
    const p = String(v || "").trim().split(".");
    if (p.length !== 3 || !p.every((x) => /^\d+$/.test(x))) return null;
    return p.map(Number);
  }

  function prLink(log, change) {
    if (!change || !Number.isInteger(change.pr) || !log || !log.repository) return null;
    if (!/^[\w.-]+\/[\w.-]+$/.test(log.repository)) return null;
    return "https://github.com/" + log.repository + "/pull/" + change.pr;
  }

  // "2026-12-10" as "December 10, 2026", read as a UTC day.
  function day(date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
    if (!m) return date || "";
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
    return d.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
  }

  function el(doc, tag, cls, text) {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function release(doc, log, title, date, current, changes) {
    const box = el(doc, "div", "cl-release");
    const head = el(doc, "div", "cl-head");
    head.appendChild(el(doc, "h3", "cl-version", title));
    if (date) head.appendChild(el(doc, "span", "cl-date", date));
    if (current) head.appendChild(el(doc, "span", "cl-badge", "This version"));
    box.appendChild(head);
    const list = el(doc, "ul", "cl-changes");
    if (!changes.length) list.appendChild(el(doc, "li", "cl-quiet", "Maintenance: nothing you would notice changed."));
    for (const c of changes) {
      const li = el(doc, "li", "cl-change");
      li.appendChild(el(doc, "span", "cl-text", String(c.text || "")));
      const url = prLink(log, c);
      if (url) {
        const a = el(doc, "a", "cl-pr", "#" + c.pr);
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener";
        a.title = "Open pull request #" + c.pr + " on GitHub";
        li.appendChild(a);
      }
      list.appendChild(li);
    }
    box.appendChild(list);
    return box;
  }

  // Fills `container` from a changelog (the shape gen-changelog.py writes),
  // or says there is none. `installed` is this copy's version.
  function render(container, log, installed, opts) {
    const doc = container.ownerDocument;
    const releasesUrl = (opts && opts.releasesUrl) || "";
    container.textContent = "";
    const releases = (log && Array.isArray(log.releases) ? log.releases : []).filter((r) => r && parts(r.version));
    const unreleased = log && Array.isArray(log.unreleased) ? log.unreleased : [];
    if (!releases.length && !unreleased.length) {
      const p = el(doc, "p", "muted cl-missing", "This copy of Keyline was built without its release history, so it has no changelog here. ");
      if (releasesUrl) {
        const a = el(doc, "a", null, "Every release lists its changes on GitHub.");
        a.href = releasesUrl;
        a.target = "_blank";
        a.rel = "noopener";
        p.appendChild(a);
      }
      container.appendChild(p);
      return { shown: 0, total: 0 };
    }
    if (unreleased.length) container.appendChild(release(doc, log, "Not released yet", "In this copy only", false, unreleased));
    const rows = releases.map((r) =>
      release(doc, log, "Keyline " + r.version, day(r.date), r.version === installed, Array.isArray(r.changes) ? r.changes : []));
    rows.forEach((row, i) => {
      if (i >= SHOWN) row.hidden = true;
      container.appendChild(row);
    });
    if (rows.length > SHOWN) {
      const more = el(doc, "button", "btn-ghost cl-more", "Show all " + rows.length + " releases");
      more.type = "button";
      more.addEventListener("click", () => {
        rows.forEach((r) => { r.hidden = false; });
        more.remove();
      });
      container.appendChild(more);
    }
    return { shown: Math.min(SHOWN, rows.length), total: rows.length };
  }

  // Reads the changelog the zip carries; null when this copy has none.
  function load(fetchImpl, url) {
    return fetchImpl(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  }

  const api = { render, load, parts, prLink, day, SHOWN };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Keyline_CHANGELOG = api;
})(typeof window !== "undefined" ? window : globalThis);
