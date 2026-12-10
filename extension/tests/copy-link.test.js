// Copy email link (Shift+C, palette "Copy email link"): the link opens the
// conversation for the right account on any computer. Same harness as the
// other integration suites: real content scripts in jsdom, real keydowns.
const assert = require("node:assert/strict");
const { tryLoadContentScripts } = require("./helpers.js");

if (!tryLoadContentScripts("")) {
  console.log("copy-link tests skipped (jsdom not installed — run: npm install)");
  process.exit(0);
}

const TOKEN = "FMfcgzQjhKcKXzfZqhTZwkxfNbqhCjfr";
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function load(html, hash, opts = {}) {
  const w = tryLoadContentScripts(html);
  w.location.hash = hash || "#inbox";
  w.__copied = [];
  Object.defineProperty(w.navigator, "clipboard", {
    configurable: true,
    value: opts.noClipboard
      ? undefined
      : { writeText: (t) => (opts.reject ? Promise.reject(new Error("denied")) : (w.__copied.push(t), Promise.resolve())) },
  });
  w.InboxKeys.hotkeys.install();
  w.__toasts = [];
  w.InboxKeys.toast = (msg) => w.__toasts.push(String(msg));
  return w;
}

function press(w, key, opts = {}) {
  const target = opts.target || w.document.activeElement || w.document.body;
  const e = new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, shiftKey: !!opts.shiftKey, metaKey: !!opts.metaKey });
  target.dispatchEvent(e);
  return e;
}

const ACCOUNT = '<a aria-label="Google Account: Me (me@x.com)" href="#"></a>';

// Real row shape (verified live Dec 2026): legacy hex on a descendant, perm id
// as decimal "#thread-f:<n>" on the subject span.
function row(name, hex, dec) {
  const legacy = hex ? ` data-legacy-thread-id="${hex}"` : "";
  return `<tr class="zA"><td><div role="checkbox" aria-checked="false"></div></td>
    <td><span class="y6"><span class="bog" data-thread-id="#thread-f:${dec}"${legacy}>${name}</span></span></td></tr>`;
}

function list(rows) {
  return `${ACCOUNT}<div role="main"><div gh="tl"><table><tbody>${rows.join("")}</tbody></table></div></div>`;
}

function thread(subject, attrs) {
  return `${ACCOUNT}<div role="main"><h2 class="hP" ${attrs}>${subject}</h2>
    <div role="list"><div role="listitem"><div class="gE"></div><div data-message-id="m1"><div class="a3s">Hi</div></div></div></div></div>`;
}

(async () => {
  // Pure pieces: the account goes in authuser, the id after #all/.
  {
    const w = load(list([]));
    const g = w.InboxKeys.gmail;
    assert.equal(g.threadUrl("1a253e953a077d69", "me@x.com"), "https://mail.google.com/mail/?authuser=me%40x.com#all/1a253e953a077d69");
    assert.equal(g.threadUrl("1a253e953a077d69", null), "https://mail.google.com/mail/u/0/#all/1a253e953a077d69", "no known address: current /u/N");
    const r = w.document.createElement("tr");
    r.innerHTML = '<td><span data-thread-id="#thread-f:1883980829769039209">x</span></td>';
    assert.equal(g.threadIdIn(r), "1a253e953a077d69", "decimal perm id converts to the same hex id");
    w.close();
  }

  // Thread view: Shift+C copies the open conversation's link, by account.
  {
    const w = load(thread("Your package", 'data-legacy-thread-id="1A253E953A077D69" data-thread-perm-id="thread-f:1883980829769039209"'), "#inbox/" + TOKEN);
    assert.equal(w.InboxKeys.gmail.getContext(), "threadView");
    const e = press(w, "C", { shiftKey: true });
    assert.ok(e.defaultPrevented, "Shift+C is claimed so Gmail's compose-in-new-tab doesn't also fire");
    await tick(5);
    assert.deepEqual(w.__copied, ["https://mail.google.com/mail/?authuser=me%40x.com#all/1a253e953a077d69"]);
    assert.match(w.__toasts.pop(), /Link to "Your package" copied/);
    w.close();
  }

  // Thread view without the heading's id: fall back to the hash's own token.
  {
    const w = load(thread("No ids", ""), "#search/foo/" + TOKEN);
    press(w, "C", { shiftKey: true });
    await tick(5);
    assert.deepEqual(w.__copied, ["https://mail.google.com/mail/?authuser=me%40x.com#all/" + TOKEN]);
    w.close();
  }

  // List: copies the CURSOR row's link, not the first row's.
  {
    const w = load(list([row("Alpha", "aaaaaaaaaaaaaaa1", "1"), row("Beta", "bbbbbbbbbbbbbbb2", "2")]));
    press(w, "j");
    press(w, "j");
    assert.equal(w.InboxKeys.listnav.cursorRow().textContent.trim(), "Beta");
    press(w, "C", { shiftKey: true });
    await tick(5);
    assert.deepEqual(w.__copied, ["https://mail.google.com/mail/?authuser=me%40x.com#all/bbbbbbbbbbbbbbb2"]);
    w.close();
  }

  // List row with only the decimal perm id still yields the hex link.
  {
    const w = load(list([row("Gamma", "", "1883980829769039209")]));
    press(w, "j");
    press(w, "C", { shiftKey: true });
    await tick(5);
    assert.deepEqual(w.__copied, ["https://mail.google.com/mail/?authuser=me%40x.com#all/1a253e953a077d69"]);
    w.close();
  }

  // Failures toast instead of silently eating the key.
  {
    const w = load(list([]));
    press(w, "C", { shiftKey: true });
    await tick(5);
    assert.equal(w.__copied.length, 0);
    assert.match(w.__toasts.join("|"), /No conversation selected/);
    w.close();
  }
  {
    const w = load(thread("Denied", 'data-legacy-thread-id="1a253e953a077d69"'), "#inbox/" + TOKEN, { reject: true });
    press(w, "C", { shiftKey: true });
    await tick(5);
    assert.match(w.__toasts.join("|"), /Couldn't copy the link/);
    w.close();
  }

  // Catalog: remappable, live in the list and in a thread, listed in the palette.
  {
    const w = load(list([row("Alpha", "aaaaaaaaaaaaaaa1", "1")]));
    const entry = w.InboxKeys_KEYMAP.commands.find((c) => c.id === "copy-link");
    assert.equal(JSON.stringify(entry.defaultKeys), "[\"Shift+C\"]");
    assert.equal(entry.contexts.join(","), "inboxList,threadView");
    assert.equal(entry.fixed, false);
    assert.ok(w.InboxKeys.commands.all().some((c) => c.id === "copy-link" && /Copy email link/.test(c.title)), "palette row");
    w.close();
  }

  console.log("copy-link tests passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
