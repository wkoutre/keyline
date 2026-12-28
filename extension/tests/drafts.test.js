// Writing and shortcuts must not get in each other's way:
//  1. closing the palette gives the keyboard, and the caret, back to the draft
//     it was opened over (the rest of the sentence used to run as shortcuts and
//     archived mail);
//  2. a minimized draft is only a bar at the bottom of the page: shortcuts keep
//     working in the list and in a conversation, and never touch that draft.
// Real content scripts in jsdom, real keydown events, real outcomes. The draft
// fixtures copy Gmail's DOM and URL as read live in Dec 2026.
const assert = require("node:assert/strict");
const { tryLoadContentScripts } = require("./helpers.js");

if (!tryLoadContentScripts("")) {
  console.log("draft tests skipped (jsdom not installed — run: npm install)");
  process.exit(0);
}

const ID = "FMfcgzQgMCZXKzQzpdVlZBPgJlsjMpsw";
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const windows = [];

const LIST = `<input aria-label="Search mail" name="q" /><div role="main"><div gh="tl"><table><tbody>
  <tr class="zA" id="r1"><td><div role="checkbox" aria-checked="false"></div></td><td><span class="bog">one</span></td></tr>
  <tr class="zA" id="r2"><td><div role="checkbox" aria-checked="false"></div></td><td><span class="bog">two</span></td></tr>
</tbody></table></div></div>`;
const THREAD = `<input aria-label="Search mail" name="q" /><div role="main">
  <div gh="tm"><div role="button" aria-label="Archive" id="archive"></div></div>
  <div role="listitem"><div class="gE">header</div><div class="a3s" data-message-id="m1">message</div></div>
  <div id="inline"><div aria-label="Message Body" contenteditable="true" role="textbox" id="reply">Sure, thanks</div></div>
</div>`;
// A message window. Minimized, Gmail keeps the editor in the DOM at 0x0.
const draft = (minimized) => `<div role="dialog" id="draft">
  <button aria-label="${minimized ? "Maximize" : "Minimize"}"></button><button aria-label="Save &amp; close" id="draft-close"></button>
  <div ${minimized ? 'class="gone"' : ""}><input name="subjectbox" id="subject" ${minimized ? 'class="gone"' : ""}/>
  <div aria-label="Message Body" contenteditable="true" role="textbox" id="draft-body" ${minimized ? 'class="gone"' : ""}>Hi</div>
  <div role="button" aria-label="Discard draft" id="draft-discard" ${minimized ? 'class="gone"' : ""}></div></div></div>`;

function load(html, hash) {
  const w = tryLoadContentScripts(html);
  windows.push(w);
  const box = w.Element.prototype.getBoundingClientRect;
  w.Element.prototype.getBoundingClientRect = function () {
    const r = box.call(this);
    return this.classList.contains("gone") ? { ...r, width: 0, height: 0 } : r;
  };
  w.location.hash = hash;
  w.InboxKeys.hotkeys.install();
  w.InboxKeys.toast = () => {};
  w.__clicked = [];
  w.document.addEventListener("click", (e) => { if (e.target.id) w.__clicked.push(e.target.id); });
  return w;
}
const $ = (w, id) => w.document.getElementById(id);
function press(w, key, opts = {}) {
  const e = new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts });
  (w.document.activeElement || w.document.body).dispatchEvent(e);
  return e;
}
const cmdK = (w) => press(w, "k", { metaKey: true, code: "KeyK" });
function caret(w, id, at) {
  $(w, id).focus();
  w.document.getSelection().collapse($(w, id).firstChild, at);
}
const cursorRow = (w) => (w.document.querySelector(".inboxkeys-cursor") || {}).id || null;

(async () => {
  // ---- 1. Closing the palette over a draft ----
  const closers = {
    Escape: (w) => press(w, "Escape"),
    "Cmd+K again": cmdK,
    "a click outside": (w) => {
      const e = new w.MouseEvent("mousedown", { bubbles: true, cancelable: true });
      w.document.querySelector(".inboxkeys-overlay").dispatchEvent(e);
      assert.equal(e.defaultPrevented, true, "the click must not take focus back off the draft");
    },
  };
  for (const [how, close] of Object.entries(closers)) {
    const w = load(THREAD, "#inbox/" + ID);
    caret(w, "reply", 4);
    cmdK(w);
    assert.equal(w.InboxKeys.palette.isOpen(), true);
    w.document.getSelection().removeAllRanges(); // what Chrome does when an input takes focus
    close(w);
    assert.equal(w.InboxKeys.palette.isOpen(), false, how + " closes the palette");
    assert.equal(w.document.activeElement.id, "reply", how + ": the reply has the keyboard again");
    assert.equal(w.document.getSelection().anchorOffset, 4, how + ": the caret is where it was");
    for (const key of "see you then") assert.equal(press(w, key).defaultPrevented, false, `${how}: "${key}" is typed, not run`);
    assert.deepEqual(w.__clicked, [], how + ": nothing in Gmail was clicked");
  }

  // Running a command from a draft goes back to the draft as well.
  {
    const w = load(THREAD, "#inbox/" + ID);
    let ran = 0;
    caret(w, "reply", 4);
    w.InboxKeys.palette.choose({ items: [{ id: "x", title: "X", run: () => ran++ }] });
    press(w, "Enter");
    await tick(50);
    assert.equal(ran, 1);
    assert.equal(w.document.activeElement.id, "reply");
  }
  // Not to the search box: it would take the shortcuts typed on the next page.
  // Escape does go back to it, the query is still being typed.
  {
    const w = load(LIST, "#inbox");
    const q = w.document.querySelector('input[name="q"]');
    q.focus();
    cmdK(w);
    press(w, "Escape");
    assert.equal(w.document.activeElement, q);
    w.InboxKeys.palette.choose({ items: [{ id: "x", title: "X", run() {} }] });
    press(w, "Enter");
    assert.equal(w.document.activeElement, w.document.body);
  }
  // A search was just submitted and Gmail left focus in its box: the results
  // list gets the keys, not the box.
  {
    const w = load(LIST, "#search/adam");
    w.document.querySelector('input[name="q"]').focus();
    cmdK(w);
    press(w, "Escape");
    assert.equal(w.document.activeElement, w.document.body);
  }
  // The draft went away while the palette was open: nothing to go back to.
  {
    const w = load(THREAD, "#inbox/" + ID);
    caret(w, "reply", 4);
    cmdK(w);
    $(w, "inline").remove();
    press(w, "Escape");
    assert.equal(w.document.activeElement, w.document.body);
  }
  // Keyline's settings opened from a draft: keys never land in the draft behind.
  {
    const w = load(THREAD, "#inbox/" + ID);
    caret(w, "reply", 4);
    w.InboxKeys.accounts.openConfig();
    for (const key of "hi there") assert.equal(press(w, key).defaultPrevented, true);
    assert.ok(w.document.querySelector(".inboxkeys-cfg-overlay"), "typing does not press the settings' buttons");
    assert.deepEqual(w.__clicked, []);
    press(w, "Escape");
    assert.equal(w.document.querySelector(".inboxkeys-cfg-overlay"), null);
    assert.equal(w.document.activeElement.id, "reply", "closing the settings leaves the draft with the keyboard");
    w.InboxKeys.accounts.openConfig();
    press(w, "Tab");
    assert.ok(w.document.activeElement.closest(".inboxkeys-cfg-overlay"), "Tab moves into the settings");
    const field = w.document.querySelector(".inboxkeys-cfg-overlay input");
    field.focus();
    assert.equal(press(w, "a").defaultPrevented, false, "its own fields still take typing");
  }

  // ---- 2. A minimized draft ----
  {
    const w = load(LIST + draft(true), "#inbox?compose=new");
    assert.equal(w.InboxKeys.gmail.getContext(), "inboxList");
    await tick(20); // the hash set by load() reports its own change first
    press(w, "j");
    assert.equal(cursorRow(w), "r2", "j moves the cursor");
    // Gmail saves the draft and puts its id in the hash: same page, same cursor.
    w.location.hash = "#inbox?compose=CllgCJZbkLqrTSfGhJk";
    await tick(20);
    assert.equal(cursorRow(w), "r2", "saving a draft keeps the cursor");
    press(w, "g");
    press(w, "t");
    assert.equal(w.location.hash, "#sent");
  }
  {
    const w = load(THREAD.replace(/<div id="inline">.*\n/, "") + draft(true), `#inbox/${ID}?compose=new`);
    assert.equal(w.InboxKeys.gmail.getContext(), "threadView", "the conversation is still a conversation");
    press(w, "e");
    assert.deepEqual(w.__clicked, ["archive"]);
    press(w, "Escape");
    assert.equal(w.location.hash, "#inbox", "Escape goes back to the list");
  }
  // Split tabs know which tab they are on.
  {
    const w = load(LIST + draft(true), "#inbox");
    const { tabs } = w.InboxKeys;
    const split = tabs.list().find((t) => t.type !== "inbox");
    tabs.navigate(split);
    const plain = w.location.hash;
    tabs.next();
    const want = w.location.hash;
    w.location.hash = plain + "?compose=new";
    tabs.next();
    assert.equal(w.location.hash, want);
  }
  // Escape in a reply is about that reply, never the draft minimized below it.
  for (const text of ["", "half written"]) {
    const w = load(THREAD + draft(true), `#inbox/${ID}?compose=new`);
    $(w, "reply").textContent = text;
    $(w, "reply").focus();
    press(w, "Escape");
    assert.ok(!w.__clicked.includes("draft-close") && !w.__clicked.includes("draft-discard"), "the minimized draft is left alone");
  }
  // Nor is it about anything in the mail being read.
  {
    const mail = '<a id="link" href="#x">Minimize your taxes</a><a id="link2" aria-label="Save & close" href="#x">x</a>';
    const w = load(THREAD.replace(">message<", ">" + mail + "<"), "#inbox/" + ID);
    $(w, "reply").focus();
    press(w, "Escape");
    assert.deepEqual(w.__clicked, []);
  }
  // Saving the draft keeps the message cursor of the conversation above it.
  {
    const two = THREAD.replace('<div role="listitem">', '<div role="listitem" id="first"><div class="gE">h</div><div class="a3s" data-message-id="m0">m</div></div><div role="listitem">');
    const w = load(two + draft(true), `#inbox/${ID}?compose=new`);
    await tick(20);
    press(w, "ArrowUp");
    assert.equal(w.InboxKeys.threadnav.currentCard().id, "first");
    w.location.hash = `#inbox/${ID}?compose=CllgCJZbkLqrTSfGhJk`;
    await tick(20);
    assert.equal(w.InboxKeys.threadnav.currentCard().id, "first");
  }
  // A docked Chat box is not a message window: the conversation keeps its keys.
  {
    const chat = '<div role="dialog"><div contenteditable="true" role="textbox" aria-label="History is on"></div></div>';
    const w = load(THREAD.replace(/<div id="inline">.*\n/, "") + chat, "#inbox/" + ID);
    assert.equal(w.InboxKeys.gmail.getContext(), "threadView");
  }
  // An OPEN message window still turns the shortcuts off, over a list or a conversation.
  for (const [html, hash] of [[LIST, "#inbox?compose=new"], [THREAD, `#inbox/${ID}?compose=new`]]) {
    const w = load(html + draft(false), hash);
    assert.equal(w.InboxKeys.gmail.getContext(), "compose");
    press(w, "e");
    assert.deepEqual(w.__clicked, []);
  }
  // A real dialog still blocks, minimized draft or not.
  {
    const w = load(LIST + draft(true) + '<div role="dialog">Discard?</div>', "#inbox?compose=new");
    assert.equal(w.InboxKeys.gmail.getContext(), "modalOpen");
  }

  await tick(700); // let the actions' own polls finish before closing
  for (const w of windows) w.close();
  console.log("draft tests passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
