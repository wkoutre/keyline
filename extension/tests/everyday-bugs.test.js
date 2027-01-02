// The medium and low bugs of the December 2026 audit, one check each, written as
// what a person does: real key presses and clicks on the real scripts in jsdom,
// with a chrome.storage that reports changes the way Chrome does.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { tryLoadContentScripts, tryLoadGcalUi } = require("./helpers.js");

if (!tryLoadContentScripts("")) {
  console.log("everyday bug tests skipped (jsdom not installed, run: npm install)");
  process.exit(0);
}
const { JSDOM } = require("jsdom");
const root = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const plain = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));

function makeChrome(stored = {}) {
  const listeners = [];
  const area = (name, data) => ({
    data,
    get: async (keys) => Object.fromEntries((keys == null ? Object.keys(data) : [].concat(keys)).filter((k) => k in data).map((k) => [k, plain(data[k])])),
    set: async (patch) => {
      const changes = {};
      for (const [k, v] of Object.entries(patch)) {
        changes[k] = { oldValue: data[k], newValue: plain(v) };
        data[k] = plain(v);
      }
      listeners.forEach((l) => l(changes, name));
    },
    remove: async (keys) => [].concat(keys).forEach((k) => delete data[k]),
  });
  const messages = [];
  return {
    storage: {
      local: area("local", { syncMigrated: true, ...(stored.local || {}) }),
      sync: area("sync", { ...(stored.sync || {}) }),
      onChanged: { addListener: (fn) => listeners.push(fn) },
    },
    runtime: {
      onMessage: { addListener: (fn) => messages.push(fn) },
      sendMessage: (m, cb) => cb && cb({ dev: false }),
      getManifest: () => ({ version: "1" }),
      openOptionsPage() {},
    },
    tabs: { query: (q, cb) => cb([{ url: "https://mail.google.com/mail/u/0/#inbox" }]) },
    relay: (type) => messages.forEach((fn) => fn({ type })),
  };
}

const row = (name, hex, label = "") => `
  <tr class="zA" data-row="${name}"><td><div role="checkbox" aria-checked="false"></div></td>
    <td>${label ? `<div class="ar as"><div class="at" title="${label}"><div class="au"><div class="av">${label}</div></div></div></div>` : ""}
      <span class="bog" data-legacy-thread-id="${hex}">${name}</span></td>
    <td><ul><li class="bqX brq" data-tooltip="Archive" role="button"></li></ul></td></tr>`;
const HEX = { one: "19a0000000000001", two: "19a0000000000002", three: "19a0000000000003" };
const gmailHtml = (main = "", label = "") => `
  <div role="navigation"></div><div class="aim"><div class="TO" data-tooltip="Archive" role="link" id="nav-label">Archive</div></div>
  <input aria-label="Search mail" name="q" />
  <div gh="tm"><div role="button" aria-label="Archive" data-tooltip="Archive" id="tb-archive"></div></div>
  <div role="main"><div gh="tl"><table><tbody>${Object.entries(HEX).map(([n, h]) => row(n, h, label)).join("")}</tbody></table></div>${main}</div>`;

// Gmail with every script running, bootstrapped by content.js like in Chrome.
async function gmail(html, { hash = "#inbox", stored } = {}) {
  const w = tryLoadContentScripts(html);
  w.chrome = makeChrome(stored);
  w.location.hash = hash;
  await tick();
  w.setInterval = () => 0; // content.js's own slow polls are not under test
  w.eval(read("src/content/content.js"));
  await tick(5);
  w.__toasts = [];
  w.InboxKeys.toast = (m) => w.__toasts.push(String(m));
  return w;
}
async function calendar(html, stored) {
  const w = tryLoadGcalUi("");
  w.close();
  // The loader boots the layer at once, so its storage has to be there first.
  const dom = new JSDOM("<!DOCTYPE html><body>" + html + "</body>", { url: "https://calendar.google.com/calendar/u/0/r", runScripts: "outside-only" });
  const c = dom.window;
  c.chrome = makeChrome(stored);
  c.Element.prototype.getBoundingClientRect = () => ({ width: 120, height: 20, top: 0, left: 0, right: 120, bottom: 20, x: 0, y: 0 });
  c.Element.prototype.scrollIntoView = () => {};
  for (const rel of ["src/shared/keymap.js", "src/shared/writing.js", "src/content/storage.js", "src/shared/theme.js", "src/content/account-sync.js", "src/content/toast.js", "src/content/cheatsheet.js", "src/content/gcal.js", "src/content/gcal-ui.js"]) c.eval(read(rel));
  await tick(5);
  return c;
}
async function extensionPage(rel, stored) {
  const dom = new JSDOM(read(rel), { url: "chrome-extension://id/" + rel, runScripts: "outside-only" });
  const w = dom.window;
  w.chrome = makeChrome(stored);
  w.fetch = async () => ({ json: async () => [] });
  w.Element.prototype.scrollIntoView = () => {};
  // "outside-only" never runs the page's own tags, so run their files here.
  for (const tag of w.document.querySelectorAll("script[src]")) w.eval(read(path.posix.join(path.posix.dirname(rel), tag.getAttribute("src"))));
  await tick(10);
  return w;
}
function press(w, key, opts = {}) {
  const e = new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts });
  (opts.target || w.document.activeElement || w.document.body).dispatchEvent(e);
  return e;
}
const click = (w, el) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true }));
const cursorAt = (w) => Array.from(w.document.querySelectorAll("tr.zA")).findIndex((r) => r.classList.contains("inboxkeys-cursor"));
const pressedRow = (w) => w.document.querySelector(".inboxkeys-cursor");

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

// ---- Typing in the search box ------------------------------------------------

check("capital N and P can be typed in the search box", async () => {
  const w = await gmail(gmailHtml());
  const q = w.document.querySelector("input[name=q]");
  q.focus();
  w.InboxKeys.hotkeys.armSearchEditing();
  for (const key of ["N", "P"]) assert.equal(press(w, key, { shiftKey: true, target: q }).defaultPrevented, false, key);
  w.close();
});

check("Tab is the browser's when there are no split tabs, and on Gmail's Settings", async () => {
  let w = await gmail(gmailHtml(), { stored: { sync: { tabsEnabled: false } } });
  assert.equal(press(w, "Tab", { target: w.document.body }).defaultPrevented, false, "tab bar off");
  assert.equal(w.location.hash, "#inbox");
  w.close();

  w = await gmail('<div role="main"><button id="b">Save</button></div>', { hash: "#settings/general" });
  const b = w.document.getElementById("b");
  b.focus();
  assert.equal(press(w, "Tab", { target: b }).defaultPrevented, false, "Settings");
  assert.equal(w.location.hash, "#settings/general");
  w.close();

  // Focus a finished search left in the box goes with that search.
  w = await gmail(gmailHtml(), { hash: "#search/from%3Ax" });
  const q = w.document.querySelector("input[name=q]");
  q.focus();
  press(w, "Tab", { target: q });
  assert.notEqual(w.location.hash, "#search/from%3Ax");
  assert.notEqual(w.document.activeElement, q, "the next shortcut is not typed into the box");
  w.close();

  // An empty split has no rows, but is still a list.
  w = await gmail('<div role="main"><div>No messages matched your search.</div></div>', { hash: "#search/in%3Ainbox%20is%3Aunread" });
  assert.equal(press(w, "Tab", { target: w.document.body }).defaultPrevented, true, "an empty split still cycles");
  w.close();
});

// ---- Lists ---------------------------------------------------------------------

check("a label named Archive is never clicked instead of Archive", async () => {
  const thread = '<div role="listitem"><div class="gE"></div><div class="a3s" data-message-id="m1">x</div></div>';
  for (const [where, main, hash, want] of [
    ["list", "", "#inbox", "bqX brq"],
    ["conversation", thread, "#inbox/FMfcgzQgMCZXKzQzpdVlZBPgJlsjMpsw", "tb-archive"],
  ]) {
    const w = await gmail(gmailHtml(main, "Archive"), { hash });
    const hit = [];
    for (const el of w.document.querySelectorAll(".at, .brq, #nav-label, #tb-archive")) {
      el.addEventListener("click", () => hit.push(el.id || el.className));
    }
    press(w, "e", { target: w.document.body });
    await tick(20);
    assert.deepEqual(hit, [want], where);
    w.close();
  }
});

check("the row e and j act on is marked before the first key press", async () => {
  const w = await gmail(gmailHtml());
  assert.equal(cursorAt(w), 0, "first row marked on load");
  press(w, "j", { target: w.document.body });
  assert.equal(cursorAt(w), 1, "j moves on from it");
  // Gmail rebuilds the rows all the time; the mark comes back by itself.
  const body = w.document.querySelector("tbody");
  body.innerHTML = Object.entries(HEX).map(([n, h]) => row(n, h)).join("");
  await tick(160);
  assert.equal(cursorAt(w), 1, "still on the second row");
  await w.InboxKeys.storage.set({ hotkeysEnabled: false });
  assert.equal(pressedRow(w), null, "no mark when shortcuts are off");
  w.InboxKeys.palette.show();
  assert.equal(cursorAt(w), 1, "except while the palette is open: its Archive acts on that row");
  w.InboxKeys.palette.hide();
  assert.equal(pressedRow(w), null);
  w.close();
});

check("archiving from a search opens the next conversation, not the same one", async () => {
  const LONG = "FMfcgzQgMCZXKzQzpdVlZBPgJlsjMps";
  const w = await gmail(
    gmailHtml('<div id="thread"><h2 class="hP"></h2><div role="listitem"><div class="gE"></div><div class="a3s" data-message-id="m1">x</div></div></div>'),
    { hash: "#search/from%3Ax" }
  );
  const names = Object.keys(HEX);
  const opened = [];
  const show = (n) => {
    w.document.querySelector("h2.hP").setAttribute("data-legacy-thread-id", HEX[n]);
    w.location.hash = "#search/from%3Ax/" + LONG + names.indexOf(n);
  };
  w.document.querySelectorAll("tr.zA").forEach((r) =>
    r.addEventListener("click", () => {
      opened.push(r.dataset.row);
      show(r.dataset.row);
    })
  );
  // Gmail keeps the archived row in a search's list.
  w.document.getElementById("tb-archive").addEventListener("click", () => (w.location.hash = "#search/from%3Ax"));
  click(w, w.document.querySelector('[data-row="one"] .bog'));
  await tick(10);
  // j in the conversation: Gmail's Older.
  w.InboxKeys.listnav.stepReturn(1);
  show("two");
  await tick(10);
  press(w, "e", { target: w.document.body });
  await tick(40);
  assert.deepEqual(opened, ["one", "three"]);
  w.close();
});

// ---- The Keyline switch -----------------------------------------------------------

check("switching Keyline off clears the page, and on brings it back", async () => {
  const w = await gmail(gmailHtml(), { stored: { sync: { focusMode: true, contactSidebar: true } } });
  const bar = () => w.document.querySelector(".inboxkeys-tabs, .inboxkeys-tabbar, [class*=inboxkeys-tab]");
  const side = () => w.document.querySelector("[class*=inboxkeys-contact]");
  await tick(20);
  assert.ok(bar(), "tab bar up");
  assert.ok(side(), "contact sidebar up");
  const focusOn = w.document.documentElement.outerHTML.slice(0, 400);
  w.InboxKeys.palette.show();
  await w.InboxKeys.storage.set({ enabled: false });
  assert.equal(w.InboxKeys.palette.isOpen(), false, "palette closed");
  assert.equal(bar(), null, "tab bar gone");
  assert.equal(side(), null, "contact sidebar gone");
  assert.equal(pressedRow(w), null, "row mark gone");
  assert.notEqual(w.document.documentElement.outerHTML.slice(0, 400), focusOn, "focus mode lifted");
  w.chrome.relay("inboxkeys:open-palette");
  assert.equal(w.InboxKeys.palette.isOpen(), false, "the toolbar button opens nothing either");
  assert.equal(w.InboxKeys.storage.get("contactSidebar"), true, "but the choice is kept");
  await w.InboxKeys.storage.set({ enabled: true });
  await tick(20);
  assert.ok(bar() && side() && pressedRow(w), "all back");
  w.close();
});

const CAL = `<div role="list" aria-label="My calendars"><li role="listitem"><div data-id="a"><input type="checkbox" aria-label="Work"></div></li></div>
  <input type="text" id="title" aria-label="Add title" value="Lunch" /><button id="other">x</button>`;

check("the switches work on Google Calendar too", async () => {
  const c = await calendar(CAL, { sync: { enabled: true } });
  const nudge = () => c.document.querySelector("[id$=-nudge]");
  const body = { target: c.document.body };
  assert.ok(nudge(), "reminder up");
  press(c, "k", { ctrlKey: true, ...body });
  assert.ok(c.document.querySelector(".inboxkeys-gcal-overlay"));
  await c.InboxKeys.storage.set({ enabled: false });
  assert.equal(nudge(), null, "reminder gone");
  assert.equal(c.document.querySelector(".inboxkeys-gcal-overlay"), null, "palette gone");
  for (const [k, o] of [["k", { ctrlKey: true }], ["d", {}], ["?", { shiftKey: true }]]) {
    assert.equal(press(c, k, { ...o, ...body }).defaultPrevented, false, k + " is Calendar's");
  }
  await c.InboxKeys.storage.set({ enabled: true, hotkeysEnabled: false });
  assert.equal(press(c, "?", { shiftKey: true, ...body }).defaultPrevented, false, "shortcuts off: no single keys");
  assert.equal(press(c, "k", { ctrlKey: true, ...body }).defaultPrevented, true, "but Cmd+K works, as in Gmail");
  c.close();
});

check("popup controls can't be reached while Keyline is off", async () => {
  const w = await extensionPage("src/popup/popup.html", { sync: { enabled: false } });
  assert.ok(w.document.getElementById("body").hasAttribute("inert"));
  const on = w.document.getElementById("enabled");
  on.checked = true;
  on.dispatchEvent(new w.Event("change", { bubbles: true }));
  assert.ok(!w.document.getElementById("body").hasAttribute("inert"));
  w.close();
});

// ---- Calendar palette: keyboard and private links ------------------------------------

check("closing the Calendar palette goes back to the field being typed in", async () => {
  const c = await calendar(CAL);
  const title = c.document.getElementById("title");
  title.focus();
  press(c, "k", { ctrlKey: true });
  assert.notEqual(c.document.activeElement, title);
  press(c, "Escape");
  assert.equal(c.document.activeElement, title, "Escape");

  press(c, "k", { ctrlKey: true });
  const down = new c.MouseEvent("mousedown", { bubbles: true, cancelable: true });
  c.document.querySelector(".inboxkeys-gcal-overlay").dispatchEvent(down);
  assert.equal(c.document.activeElement, title, "a click beside the palette");
  assert.ok(down.defaultPrevented, "and that click doesn't blur it again");

  // Clicking into something else is a choice: stay there.
  press(c, "k", { ctrlKey: true });
  c.document.getElementById("other").focus();
  await tick(5);
  assert.equal(c.document.querySelector(".inboxkeys-gcal-overlay"), null);
  assert.equal(c.document.activeElement.id, "other");
  c.close();
});

check("a pasted iCal link is not kept, and old copies are deleted", async () => {
  const secret = "https://x.test/private-abc/basic.ics";
  const c = await calendar(CAL, { sync: { calendarFeeds: [secret] }, local: { calendarFeeds: [secret], syncOverflow: ["calendarFeeds"] } });
  const kept = () => JSON.stringify([c.chrome.storage.sync.data, c.chrome.storage.local.data]);
  assert.ok(!kept().includes("calendarFeeds"), "old copies deleted: " + kept());
  const got = [];
  c.InboxKeys.gcal.addByUrl = (u) => got.push(u);
  c.InboxKeys.gcalui.calendarCommands().find((x) => x.id === "add-ics").run();
  const box = c.document.querySelector(".inboxkeys-gcal-overlay input");
  box.value = secret;
  press(c, "Enter", { target: box });
  await tick(5);
  assert.deepEqual(got, [secret], "handed to Calendar");
  assert.ok(!kept().includes("private-abc"), "and not stored");
  c.close();
});

// ---- Recording shortcuts -----------------------------------------------------------

check("the recorder refuses keys that would never work", async () => {
  const w = await extensionPage("src/options/options.html");
  const KM = w.InboxKeys_KEYMAP;
  const saved = () => plain(w.chrome.storage.sync.data.keyOverrides || {});
  const record = async (id, ...keys) => {
    const r = w.document.querySelector(`#keymap [data-id="${id}"]`);
    click(w, r.querySelector(".km-keys"));
    for (const k of keys) press(w, k.key || k, { target: w.document.body, ...(k.key ? k : {}) });
    await tick(5);
    const b = w.document.querySelector(".km-collision");
    const said = b ? b.querySelector("span").textContent : "";
    if (b) click(w, b.querySelector(".km-cancel"));
    return said;
  };
  assert.match(await record("archive", "j"), /moving around mail/);
  assert.match(await record("archive", "g", "3"), /switches accounts/);
  assert.match(await record("archive", { key: "k", ctrlKey: true }), /palette/);
  assert.match(await record("archive", { key: "t", metaKey: true }), /browser/);
  assert.deepEqual(saved(), {}, "none of them saved");
  assert.equal(await record("archive", { key: "Q" }), "", "Caps Lock on, no Shift");
  assert.deepEqual(saved().archive, ["q"], "records the key the engine will see");
  assert.match(await record("star", { key: "u", ctrlKey: true }), /already bound to Unsubscribe/, "Ctrl+U is the catalog's Mod+U");
  assert.equal(KM.keyProblem("PageDown", "contact-sidebar", {}, "Mod+K") !== "", true);
  assert.equal(KM.keyProblem("+", "archive", {}, "Mod+K"), "", "a plain + is a key like any other");
  // One key, held by a list command and a conversation command: both give it up.
  const two = KM.withBinding("o", "archive", { "go-top": ["o"] });
  assert.deepEqual(plain([two["go-top"], two["expand-message"], two.archive]), [[], [], ["o"]]);
  assert.equal(KM.keyProblem("o", "archive", {}, "Mod+K"), "", "remappable keys are still free to take");
  w.close();
});

// ---- Account names ------------------------------------------------------------------

check("a name typed for an account stays, and follows the account", async () => {
  const local = { accountNames: { 0: "me@x.com", 1: "work@x.com" } };
  const w = await gmail(gmailHtml(), { stored: { local } });
  const { storage, accountSync, accounts, commands } = w.InboxKeys;
  accounts.openConfig();
  const input = w.document.querySelectorAll(".inboxkeys-cfg-overlay input")[1];
  input.value = "Work";
  input.dispatchEvent(new w.Event("input", { bubbles: true }));
  click(w, w.document.querySelector(".inboxkeys-cfg-save"));
  await tick(5);
  const titles = () => commands.all().map((c) => c.title).filter((t) => /^Switch to/.test(t)).join("|");
  assert.match(titles(), /Switch to Work \(work@x\.com\)/);
  // Gmail reports the accounts again, in another order.
  accountSync.ingest([{ index: 0, email: "work@x.com" }, { index: 1, email: "me@x.com" }]);
  assert.match(titles(), /Switch to Work \(work@x\.com\)/, "not overwritten");
  assert.equal(storage.accountName(0), "Work", "moved with the account");
  assert.equal(storage.accountName(1), "me@x.com");
  // A name given before the account was seen is kept once it is.
  await storage.saveAccounts([{ index: 2, email: "", value: "Club" }]);
  accountSync.ingest([{ index: 2, email: "club@x.com" }]);
  assert.equal(storage.accountName(2), "Club");
  // Clearing the name goes back to the address.
  await storage.saveAccounts([{ index: 2, email: "club@x.com", value: "" }]);
  assert.equal(storage.accountName(2), "club@x.com");
  w.close();
});

check("naming accounts on the settings page", async () => {
  const w = await extensionPage("src/options/options.html", { local: { accountNames: { 0: "a@x.com", 1: "b@x.com" } } });
  const inputs = () => w.document.querySelectorAll("#accounts input");
  const type = (el, v) => {
    el.value = v;
    el.dispatchEvent(new w.Event("change", { bubbles: true }));
  };
  // Name the first, Tab, start on the second while the first is being saved.
  const second = inputs()[1];
  second.focus();
  second.value = "Hom";
  type(inputs()[0], "Work");
  await tick(5);
  assert.equal(w.document.activeElement, second, "focus stays");
  assert.equal(inputs()[1].value, "Hom", "so do the letters");
  // Gmail reports another order while the page is open: the name still goes to
  // the address the row shows.
  await w.InboxKeys.storage.set({ accountNames: { 0: "b@x.com", 1: "a@x.com" } });
  type(second, "Home");
  await tick(5);
  assert.deepEqual(plain(w.InboxKeys.storage.get("accountLabels")), { "a@x.com": "Work", "b@x.com": "Home" });
  second.blur();
  await w.InboxKeys.storage.set({ accountNames: { 0: "b@x.com", 1: "a@x.com", 2: "c@x.com" } });
  assert.deepEqual(Array.from(inputs(), (i) => i.value), ["Home", "Work", "c@x.com"], "redrawn when nobody is typing");
  w.close();
});

// ---- Snooze dates ---------------------------------------------------------------------

check("snooze reads dates the way people write them", async () => {
  const WHEN = require("../src/shared/when.js");
  const now = new Date(2026, 11, 10, 12, 0); // Thu, Dec 10 2026, noon
  const p = (t, o) => {
    const d = WHEN.parse(t, now, o);
    return d && `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const cases = {
    "15 jan": "2027-1-15 8:00",
    "24 jan": "2027-1-24 8:00",
    "13 jan 3pm": "2027-1-13 15:00",
    "15/1": "2027-1-15 8:00",
    "15/1/27": "2027-1-15 8:00",
    "1/15": "2027-1-15 8:00",
    "jan 5 2028": "2028-1-5 8:00",
    "fri dec 11": "2026-12-11 8:00",
    "fri dec 18 9am": "2026-12-18 9:00",
    "mon dec 18": null,
    "3rd": null,
    "dec 20 at 2030": null,
    "dec 3pm": null,
    "in 0.5d": "2026-12-11 0:00",
  };
  for (const [text, want] of Object.entries(cases)) assert.equal(p(text), want, text);
  assert.equal(p("today 9am"), null);
  assert.equal(p("today 9am", { past: true }), "2026-12-10 9:00", "readable, so the picker can say it has passed");
});

(async () => {
  let failed = 0;
  for (const [name, fn] of checks) {
    try {
      await fn();
    } catch (err) {
      failed++;
      console.error(`FAILED: ${name}\n  ${String((err && err.message) || err).split("\n").slice(0, 8).join("\n  ")}`);
    }
  }
  console.log(failed ? `everyday bug tests: ${failed} of ${checks.length} failed` : "everyday bug tests passed");
  process.exit(failed ? 1 : 0);
})();
