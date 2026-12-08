// Link hints (hints.js): w labels every link and button on screen, typing a
// label clicks it. Real content scripts in jsdom, real keydown events, real
// outcomes (the click lands, the hash changes, the letter never reaches the
// shortcut engine).
const assert = require("node:assert/strict");
const { tryLoadContentScripts } = require("./helpers.js");

if (!tryLoadContentScripts("")) {
  console.log("hints tests skipped (jsdom not installed — run: npm install)");
  process.exit(0);
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const PAGE = `
  <header role="banner"><input aria-label="Search mail" name="q" /></header>
  <div id="folders">
    <div role="button" class="T-I T-I-KE" id="compose">Compose</div>
    <a id="sent" href="#sent">Sent</a>
    <a id="ext" href="https://example.com/doc">Doc</a>
    <button id="off" disabled>Off</button>
    <div aria-hidden="true"><button id="ghost">Ghost</button></div>
    <button id="outer"><span role="link" id="inner">inner</span></button>
  </div>
  <div role="main"><div gh="tl"><table><tbody>
    <tr class="zA" id="row1"><td><div role="checkbox" id="cb1" aria-checked="false"></div></td><td><span class="bog">hi</span></td></tr>
  </tbody></table></div></div>`;

function load(html) {
  const w = tryLoadContentScripts(html == null ? PAGE : html);
  w.location.hash = "#inbox";
  w.InboxKeys.hotkeys.install();
  w.__toasts = [];
  w.InboxKeys.toast = (msg) => w.__toasts.push(String(msg));
  return w;
}

function press(w, key, opts = {}) {
  const target = opts.target || w.document.activeElement || w.document.body;
  const e = new w.KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    shiftKey: !!opts.shiftKey,
    metaKey: !!opts.metaKey,
    ctrlKey: !!opts.ctrlKey,
  });
  target.dispatchEvent(e);
  return e;
}

const shown = (w) => Array.from(w.document.querySelectorAll(".inboxkeys-hint")).filter((t) => !t.hidden);
const hintFor = (w, id) => w.InboxKeys.hints.targets(w.document).indexOf(w.document.getElementById(id));

(async () => {
  // Labels are prefix free and as short as the count allows.
  {
    const w = load("");
    const L = w.InboxKeys.hints.labels;
    assert.deepEqual([...L(3)], ["s", "a", "d"]);
    for (const n of [1, 14, 15, 40, 196, 197, 500]) {
      const ls = L(n);
      assert.equal(ls.length, n, `${n} labels`);
      assert.equal(new Set(ls).size, n, `${n} labels are unique`);
      for (const a of ls) for (const b of ls) if (a !== b) assert.ok(!b.startsWith(a), `${a} is not a prefix of ${b}`);
      if (n <= 14) assert.ok(ls.every((l) => l.length === 1), "few controls: one letter each");
      if (n <= 196) assert.ok(ls.every((l) => l.length <= 2), "up to 196 controls: at most two letters");
    }
    w.close();
  }

  // Which controls get a label.
  {
    const w = load();
    const ids = w.InboxKeys.hints.targets(w.document).map((el) => el.id);
    assert.ok(ids.includes("compose") && ids.includes("sent") && ids.includes("ext"), "links and role=button");
    assert.ok(ids.includes("row1") && ids.includes("cb1"), "a conversation row and the checkbox inside it");
    assert.ok(!ids.includes("off"), "a disabled button gets no label");
    assert.ok(!ids.includes("ghost"), "nothing under aria-hidden");
    assert.ok(ids.includes("outer") && !ids.includes("inner"), "the outer control wins over one nested in it");
    w.close();
  }

  // w shows hints; typing a label clicks that control; the letter never
  // reaches the shortcut engine.
  {
    const w = load();
    let composeClicks = 0;
    w.document.getElementById("compose").addEventListener("click", () => composeClicks++);
    const e = press(w, "w");
    assert.ok(e.defaultPrevented, "w is claimed");
    assert.ok(w.InboxKeys.hints.isActive(), "w shows hints");
    const all = shown(w);
    assert.equal(all.length, w.InboxKeys.hints.targets(w.document).length, "one tag per control");
    const label = w.InboxKeys.hints.labels(all.length)[hintFor(w, "compose")];
    assert.equal(label.length, 1, "seven controls: one letter each");
    const k = press(w, label);
    assert.ok(k.defaultPrevented, "the label letter is consumed");
    assert.equal(composeClicks, 1, "typing the label clicks Compose once");
    assert.ok(!w.InboxKeys.hints.isActive(), "hints close after a pick");
    assert.equal(w.document.querySelector(".inboxkeys-hints"), null, "the layer is removed");
    w.close();
  }

  // A hint on a Gmail hash link navigates there.
  {
    const w = load();
    press(w, "w");
    const label = w.InboxKeys.hints.labels(shown(w).length)[hintFor(w, "sent")];
    press(w, label);
    await tick();
    assert.equal(w.location.hash, "#sent", "the Sent link was followed");
    w.close();
  }

  // Shift on the last letter opens a real link in a new tab.
  {
    const w = load();
    let clicked = 0;
    w.document.getElementById("ext").addEventListener("click", (ev) => { clicked++; ev.preventDefault(); });
    press(w, "w");
    const label = w.InboxKeys.hints.labels(shown(w).length)[hintFor(w, "ext")];
    press(w, label.toUpperCase(), { shiftKey: true });
    assert.deepEqual([...w.__openedWindow], ["https://example.com/doc", "_blank", "noopener"], "opened in a new tab");
    assert.equal(clicked, 0, "no click on the page link");
    w.close();
  }

  // A row hint opens the conversation through its subject, like Enter does.
  {
    const w = load();
    let subjectClicks = 0;
    w.document.querySelector("#row1 .bog").addEventListener("click", () => subjectClicks++);
    press(w, "w");
    press(w, w.InboxKeys.hints.labels(shown(w).length)[hintFor(w, "row1")]);
    assert.equal(subjectClicks, 1, "the row's subject was clicked");
    w.close();
  }

  // Two-letter labels: the first letter narrows, Backspace takes it back,
  // a letter no label continues with is ignored.
  {
    const many = Array.from({ length: 20 }, (_, i) => `<button id="b${i}">b${i}</button>`).join("");
    const w = load(many);
    let hit = -1;
    for (let i = 0; i < 20; i++) w.document.getElementById("b" + i).addEventListener("click", () => { hit = i; });
    press(w, "w");
    const labels = w.InboxKeys.hints.labels(20);
    const twoIdx = labels.findIndex((l) => l.length === 2);
    const two = labels[twoIdx];
    press(w, two[0]);
    assert.ok(w.InboxKeys.hints.isActive(), "still choosing after the first of two letters");
    const left = shown(w).length;
    assert.equal(left, labels.filter((l) => l.startsWith(two[0])).length, "only labels starting with the typed letter stay");
    assert.ok(shown(w)[0].querySelector(".inboxkeys-hint-typed").textContent === two[0].toUpperCase(), "the typed part is marked");
    // A letter that continues no label: ignored, consumed, hints stay.
    const bad = w.InboxKeys.hints.ALPHABET.split("").find((c) => !labels.includes(two[0] + c));
    if (bad) {
      const ev = press(w, bad);
      assert.ok(ev.defaultPrevented && w.InboxKeys.hints.isActive(), "a dead-end letter is swallowed and ignored");
    }
    // A key outside the alphabet is swallowed too (never reaches Gmail).
    assert.ok(press(w, "e").defaultPrevented, "e is swallowed while hints show");
    press(w, "Backspace");
    assert.equal(shown(w).length, 20, "Backspace shows every label again");
    press(w, two[0]);
    press(w, two[1]);
    assert.equal(hit, twoIdx, "two letters pick the right button");
    w.close();
  }

  // Escape cancels without clicking anything; so do a click and a scroll.
  {
    const w = load();
    let clicks = 0;
    w.document.addEventListener("click", () => clicks++, true);
    press(w, "w");
    const esc = press(w, "Escape");
    assert.ok(esc.defaultPrevented, "Escape is consumed (it must not also go back to the list)");
    assert.ok(!w.InboxKeys.hints.isActive(), "Escape cancels");
    assert.equal(clicks, 0, "nothing clicked");

    press(w, "w");
    w.document.body.dispatchEvent(new w.Event("pointerdown", { bubbles: true }));
    assert.ok(!w.InboxKeys.hints.isActive(), "a click elsewhere cancels");

    press(w, "w");
    w.dispatchEvent(new w.Event("scroll"));
    assert.ok(!w.InboxKeys.hints.isActive(), "scrolling cancels (labels would be stale)");
    w.close();
  }

  // A Cmd/Ctrl key cancels the hints and carries on: Cmd+K opens the palette.
  {
    const w = load();
    press(w, "w");
    press(w, "k", { metaKey: true });
    assert.ok(!w.InboxKeys.hints.isActive(), "Cmd+K cancels hints");
    assert.ok(w.InboxKeys.palette.isOpen(), "and opens the palette");
    w.InboxKeys.palette.hide();
    w.close();
  }

  // A text field gets focus instead of a click.
  {
    const w = load('<input id="q" aria-label="Search mail" name="q" />');
    press(w, "w");
    press(w, "s");
    assert.equal(w.document.activeElement.id, "q", "the search box is focused");
    w.close();
  }

  // Typing w in a text field types it; no hints.
  {
    const w = load();
    const box = w.document.querySelector("input");
    box.focus();
    press(w, "w", { target: box });
    assert.ok(!w.InboxKeys.hints.isActive(), "no hints while typing");
    w.close();
  }

  // Nothing on screen: say so.
  {
    const w = load("<p>nothing here</p>");
    press(w, "w");
    assert.ok(!w.InboxKeys.hints.isActive());
    assert.ok(w.__toasts.includes("No links or buttons on screen"));
    w.close();
  }

  // The palette has the command and the cheat sheet lists the key.
  {
    const w = load();
    const cmd = w.InboxKeys.commands.all().find((c) => c.id === "link-hints");
    assert.ok(cmd && cmd.keys.includes("w"), "palette row with its key");
    const sheet = w.InboxKeys.commands.cheatsheetSpec();
    const rows = sheet.sections.flatMap((s) => s.rows);
    assert.ok(rows.some((r) => /link hints/i.test(r.label) && r.keys.includes("w")), "cheat sheet row");
    cmd.run();
    assert.ok(w.InboxKeys.hints.isActive(), "the palette command shows hints");
    w.InboxKeys.hints.stop();
    w.close();
  }

  // Remapping moves the key: with w unbound, w does nothing.
  {
    const w = load();
    w.InboxKeys.storage.set && (await w.InboxKeys.storage.set({ keyOverrides: { "link-hints": ["t"] } }));
    if (w.InboxKeys_KEYMAP.keysFor("link-hints", w.InboxKeys.storage.get("keyOverrides") || {}).includes("t")) {
      press(w, "w");
      assert.ok(!w.InboxKeys.hints.isActive(), "w no longer shows hints");
      press(w, "t");
      assert.ok(w.InboxKeys.hints.isActive(), "the new key does");
      w.InboxKeys.hints.stop();
    }
    w.close();
  }

  console.log("hints tests passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
