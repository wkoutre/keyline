// The changelog: scripts/gen-changelog.py (its own cases), and the settings
// page's Changelog section (src/options/changelog.js) drawing what it writes.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const CL = require("../src/options/changelog.js");

const root = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

// The generator's own cases: bumps, docs/tests-only commits, Changelog: lines,
// merge commits, a release built from tags in a scratch repository.
{
  const out = execFileSync("python3", [path.join(root, "..", "scripts", "gen-changelog.py"), "--self-test"], { encoding: "utf8" });
  assert.match(out, /self-test: ok/);
}

// Pure helpers.
assert.deepEqual(CL.parts("0.7.20"), [0, 7, 20]);
assert.equal(CL.parts("0.7"), null);
assert.equal(CL.parts("0.7.x"), null);
assert.equal(CL.prLink({ repository: "wkoutre/keyline" }, { text: "x", pr: 29 }), "https://github.com/wkoutre/keyline/pull/29");
assert.equal(CL.prLink({ repository: "wkoutre/keyline" }, { text: "x", pr: null }), null);
assert.equal(CL.prLink({ repository: "javascript:alert(1)//" }, { text: "x", pr: 1 }), null, "only owner/name makes a link");
assert.match(CL.day("2026-12-10"), /2026/);
assert.equal(CL.day("soon"), "soon");

let JSDOM;
try { ({ JSDOM } = require("jsdom")); } catch (_) {
  console.log("changelog render tests skipped (jsdom not installed — run: npm install)");
  process.exit(0);
}

const log = {
  repository: "wkoutre/keyline",
  releases: [
    { version: "0.7.20", date: "2026-12-10", changes: [{ text: "Copy email link <b>bold</b>", pr: 29 }, { text: "No PR", pr: null }] },
    { version: "0.7.19", date: "2026-12-08", changes: [{ text: "Link hints", pr: 28 }] },
    { version: "0.7.18", date: "2026-11-21", changes: [] },
    { version: "0.7.17", date: "2026-11-21", changes: [{ text: "a", pr: 1 }] },
    { version: "0.7.16", date: "2026-11-21", changes: [{ text: "b", pr: 2 }] },
    { version: "0.7.15", date: "2026-11-17", changes: [{ text: "c", pr: 3 }] },
  ],
  unreleased: [],
};

// Releases newest first, the running one badged, each change linked to its PR,
// text never parsed as HTML, the oldest behind "Show all".
{
  const { window: w } = new JSDOM(`<div id="c"></div>`);
  const c = w.document.getElementById("c");
  const r = CL.render(c, log, "0.7.19", { releasesUrl: "https://github.com/wkoutre/keyline/releases" });
  assert.deepEqual(r, { shown: 5, total: 6 });
  const rows = [...c.querySelectorAll(".cl-release")];
  assert.deepEqual(rows.map((x) => x.querySelector(".cl-version").textContent), ["Keyline 0.7.20", "Keyline 0.7.19", "Keyline 0.7.18", "Keyline 0.7.17", "Keyline 0.7.16", "Keyline 0.7.15"]);
  assert.deepEqual(rows.map((x) => !!x.querySelector(".cl-badge")), [false, true, false, false, false, false]);
  assert.equal(c.querySelector(".cl-text").textContent, "Copy email link <b>bold</b>");
  assert.equal(c.querySelector("b"), null, "change text is text, not HTML");
  const links = [...rows[0].querySelectorAll("a.cl-pr")];
  assert.deepEqual(links.map((a) => [a.textContent, a.href]), [["#29", "https://github.com/wkoutre/keyline/pull/29"]]);
  assert.equal(rows[2].querySelector(".cl-quiet").textContent, "Maintenance: nothing you would notice changed.");
  assert.equal(rows[5].hidden, true);
  const more = c.querySelector(".cl-more");
  assert.equal(more.textContent, "Show all 6 releases");
  more.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  assert.equal(rows[5].hidden, false);
  assert.equal(c.querySelector(".cl-more"), null);
  w.close();
}

// A copy without changelog.json says so and points at GitHub's releases.
{
  const { window: w } = new JSDOM(`<div id="c"></div>`);
  const c = w.document.getElementById("c");
  assert.deepEqual(CL.render(c, null, "0.7.21", { releasesUrl: "https://github.com/wkoutre/keyline/releases" }), { shown: 0, total: 0 });
  assert.match(c.textContent, /built without its release history/);
  assert.equal(c.querySelector("a").href, "https://github.com/wkoutre/keyline/releases");
  // Changes merged after the last release (a local `npm run changelog`).
  CL.render(c, { repository: "wkoutre/keyline", releases: [], unreleased: [{ text: "Soon", pr: 40 }] }, "0.7.21", {});
  assert.equal(c.querySelector(".cl-version").textContent, "Not released yet");
  w.close();
}

// load(): the JSON, or null when the file is missing or broken.
(async () => {
  assert.deepEqual(await CL.load(async () => ({ ok: true, json: async () => log }), "x"), log);
  assert.equal(await CL.load(async () => ({ ok: false }), "x"), null);
  assert.equal(await CL.load(async () => { throw new Error("no file"); }, "x"), null);

  // The settings page has the section, loads the script before options.js,
  // and the zip build writes changelog.json, which git never holds.
  const html = read("src/options/options.html");
  assert.match(html, /<section id="changelog">[\s\S]*id="changelogList"/);
  assert.ok(html.indexOf('src="changelog.js"') < html.indexOf('src="options.js"'));
  assert.match(read("release.sh"), /gen-changelog\.py --require "\$VERSION" --out src\/changelog\.json/);
  assert.match(read("../.gitignore"), /^extension\/src\/changelog\.json$/m);
  assert.match(read("../.github/workflows/publish.yml"), /KEYLINE_CHANGELOG_REQUIRED: "1"/);
  console.log("changelog tests passed");
})().catch((e) => { console.error(e); process.exit(1); });
