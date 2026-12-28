// The Cmd+K command palette: an injected overlay with fuzzy search over the
// command registry.
window.InboxKeys = window.InboxKeys || {};

(function () {
  const { commands, storage } = InboxKeys;

  let root, input, list, results, open = false;
  let items = [];
  let active = 0;
  let kbNavAt = 0; // timestamp of the last keyboard move, to ignore stray mouseenter
  let chooseItems = null; // non-null → one-shot picker mode over these items instead of the command registry
  let chooseDynamic = null; // picker mode: (query) => extra rows built from what was typed, listed first
  let openCtx = null; // Gmail context captured when the palette opened
  let writing = null; // the text field that had the keyboard when the palette opened: { el, range }

  // Only offer commands that can act where the palette was opened: "Reply" in
  // the inbox list or "Archive" in Settings could only fail. Commands carry the
  // same .contexts the hotkey engine gates on. The palette's own input steals
  // focus, so a focused search box counts as the list it sits over, and from a
  // compose window or a Gmail dialog the universal commands (go to, tabs,
  // accounts, settings) stay available alongside any compose command.
  function offeredIn(cmd, ctx) {
    const c = cmd.contexts;
    if (!ctx || !c || !c.length || c.includes("*")) return true;
    const norm = ctx === "searchFocused" ? "inboxList" : ctx;
    if (c.includes(norm)) return true;
    if ((norm === "compose" || norm === "modalOpen") && c.includes("unknown")) return true;
    return false;
  }

  // --- tiny fuzzy matcher: subsequence match with a contiguity bonus ---
  function score(query, text) {
    if (!query) return 1;
    const q = query.toLowerCase();
    const t = text.toLowerCase();
    let qi = 0, s = 0, streak = 0, lastIdx = -1;
    for (let ti = 0; ti < t.length && qi < q.length; ti++) {
      if (t[ti] === q[qi]) {
        streak = ti === lastIdx + 1 ? streak + 1 : 1;
        s += streak + (ti === 0 || t[ti - 1] === " " ? 2 : 0); // word-start bonus
        lastIdx = ti;
        qi++;
      }
    }
    return qi === q.length ? s : 0;
  }

  function title(cmd) {
    return typeof cmd.title === "function" ? cmd.title() : cmd.title;
  }

  function keyLabel(binding) {
    if (window.InboxKeys_KEYMAP && typeof InboxKeys_KEYMAP.displayBinding === "function") {
      return InboxKeys_KEYMAP.displayBinding(binding);
    }
    return String(binding || "");
  }

  // The user's palette hotkey (settings), normalized: "Mod+K" by default.
  function paletteKey() {
    const raw = (storage && storage.get("paletteHotkey")) || "Mod+K";
    const KM = window.InboxKeys_KEYMAP;
    return KM && typeof KM.normalizePaletteHotkey === "function" ? KM.normalizePaletteHotkey(raw) : raw;
  }

  function build() {
    if (root) return;
    root = document.createElement("div");
    root.className = "inboxkeys-overlay";
    root.innerHTML = `
      <div class="inboxkeys-modal" role="dialog" aria-label="Command palette">
        <div class="inboxkeys-input-row">
          <span class="inboxkeys-prompt"></span>
          <input class="inboxkeys-input" placeholder="Type a command or search…" autocomplete="off" spellcheck="false" data-1p-ignore data-lpignore="true" data-bwignore data-form-type="other" />
        </div>
        <div class="inboxkeys-results"></div>
        <div class="inboxkeys-footer">
          <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
          <span><kbd>↵</kbd> run</span>
          <span><kbd>esc</kbd> close</span>
        </div>
      </div>`;
    document.documentElement.appendChild(root);
    root.querySelector(".inboxkeys-prompt").textContent = keyLabel(paletteKey());
    input = root.querySelector(".inboxkeys-input");
    results = root.querySelector(".inboxkeys-results");

    root.addEventListener("mousedown", (e) => {
      if (e.target !== root) return;
      e.preventDefault(); // the click must not take the focus hide() gives back
      hide();
    });
    input.addEventListener("input", () => render());
    input.addEventListener("keydown", onKeydown);
  }

  function onKeydown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      hide();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(active);
    } else if (e.key === "Tab") {
      e.preventDefault();
      move(e.shiftKey ? -1 : 1);
    }
  }

  function move(d) {
    if (!items.length) return;
    kbNavAt = Date.now();
    active = (active + d + items.length) % items.length;
    // Only re-highlight; re-rendering the whole list on every keypress is what
    // let a stationary mouse's mouseenter yank the selection back ("stuck").
    highlight();
  }

  function confirm() {
    run(active);
  }

  // What the palette lists for a query. A picker (choose) lists only its items.
  // The command palette lists: with no query, recent rows first, then every
  // command; with a query, commands plus labels and people on screen (recent
  // ones ranked a little higher), then a "Search mail for …" row last.
  function candidates(q) {
    const text = (cmd) => title(cmd) + " " + (cmd.searchText || "") + " " + (cmd.group || "");
    // Jump rows (labels, people) are many and long, so scattered-letter matches
    // against "Go to label: …" / "Conversations with …" would bury real hits.
    // They match only on their own name, and only as a contiguous substring.
    const jumpScore = (cmd) => {
      const t = String(cmd.matchText || "").toLowerCase();
      const at = t.indexOf(q.toLowerCase());
      if (at < 0) return 0;
      return score(q, t) + (at === 0 || /[\s@._-]/.test(t[at - 1]) ? 4 : 0);
    };
    const rank = (pool, boost) =>
      pool
        .map((cmd) => ({ cmd, s: cmd.matchText != null ? jumpScore(cmd) : score(q, text(cmd)) }))
        .filter((x) => x.s > 0)
        .map((x) => (boost && boost.has(x.cmd.id) ? { cmd: x.cmd, s: x.s + 3 } : x))
        .sort((a, b) => b.s - a.s)
        .map((x) => x.cmd);
    if (chooseItems) return [...(chooseDynamic ? chooseDynamic(q) || [] : []), ...rank(chooseItems)];
    const here = (cmd) => offeredIn(cmd, openCtx);
    const recent = (commands.recent ? commands.recent() : []).filter(here);
    const registry = commands.all().filter(here);
    if (!q) {
      const ids = new Set(recent.map((c) => c.id));
      return [...recent, ...registry.filter((c) => !ids.has(c.id))];
    }
    const jump = (commands.jumpCommands ? commands.jumpCommands() : []).filter(here);
    const tail = commands.queryCommands ? commands.queryCommands(q) : [];
    const ranked = rank([...registry, ...jump], new Set(recent.map((c) => c.id)));
    // When no row contains every word of the query, the hits are only fuzzy
    // guesses: lead with "Search mail for …" so Enter runs the search. Words,
    // not the whole string: "theme mono" is a real hit on "Theme: Mono", and
    // the colon must not hand Enter to a mail search.
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const strong = ranked.some((c) => {
      const t = (c.matchText != null ? c.matchText : text(c)).toLowerCase();
      return words.every((w) => t.includes(w));
    });
    return strong ? [...ranked, ...tail] : [...tail, ...ranked];
  }

  function render(keepQuery) {
    const q = input.value.trim();
    items = candidates(q);
    if (!keepQuery) active = 0;
    if (active >= items.length) active = 0;

    results.innerHTML = "";
    if (!items.length) {
      results.innerHTML = `<div class="inboxkeys-empty">No matching commands</div>`;
      return;
    }
    let lastGroup = null;
    items.forEach((cmd, i) => {
      if (cmd.group && cmd.group !== lastGroup) {
        const h = document.createElement("div");
        h.className = "inboxkeys-group";
        h.textContent = cmd.group;
        results.appendChild(h);
        lastGroup = cmd.group;
      }
      const row = document.createElement("div");
      row.className = "inboxkeys-row" + (i === active ? " inboxkeys-row--active" : "");
      row.dataset.i = i;
      const keys = (cmd.keys || []).map((k) => `<kbd>${escapeHtml(keyLabel(k))}</kbd>`).join("");
      row.innerHTML = `
        <span class="inboxkeys-row-title">${escapeHtml(title(cmd))}</span>
        <span class="inboxkeys-row-keys">${cmd.hint ? `<span class="inboxkeys-hint">${escapeHtml(cmd.hint)}</span>` : ""}${keys}</span>`;
      row.addEventListener("mouseenter", () => {
        if (Date.now() - kbNavAt < 250) return; // keyboard nav wins briefly
        active = i;
        highlight();
      });
      row.addEventListener("click", () => run(i));
      results.appendChild(row);
    });
    highlight();
  }

  function highlight() {
    results.querySelectorAll(".inboxkeys-row").forEach((r) => {
      r.classList.toggle("inboxkeys-row--active", parseInt(r.dataset.i, 10) === active);
    });
    const el = results.querySelector(".inboxkeys-row--active");
    if (el) el.scrollIntoView({ block: "nearest" });
  }

  function run(i) {
    const cmd = items[i];
    if (!cmd) return;
    const fromRegistry = !chooseItems;
    // Back to a draft, but not to the search box: Gmail leaves focus there after
    // a search, and it would take the shortcuts typed on the page a command opens.
    const G = InboxKeys.gmail;
    if (writing && G && writing.el.matches(G.SEL.searchInput)) writing = null;
    hide();
    if (fromRegistry && commands.remember) commands.remember(cmd);
    if (fromRegistry && InboxKeys.share) InboxKeys.share.count();
    // Defer so the palette is fully gone before Gmail handles focus/keys.
    setTimeout(() => {
      try {
        cmd.run();
      } catch (err) {
        console.error("[Keyline] command failed", cmd.id, err);
        InboxKeys.toast("Command failed: " + (cmd.id || "unknown"), { kind: "warn" });
      }
    }, 30);
  }

  // The palette takes the keyboard from whatever was being typed in. Remember
  // that field and where the caret was, so hide() can give both back: with
  // focus left on the page, the rest of the sentence ran as shortcuts (it
  // archived mail).
  function rememberWriting() {
    const el = document.activeElement;
    if (!InboxKeys.hotkeys.isEditable(el) || el === input) return null;
    const sel = document.getSelection();
    const range = sel && sel.rangeCount && el.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    return { el, range };
  }

  function resumeWriting() {
    const was = writing;
    writing = null;
    if (!was || !was.el.isConnected || InboxKeys.hotkeys.isLeftoverSearchFocus(was.el)) return;
    was.el.focus({ preventScroll: true });
    // Inputs keep their own caret. A rich text editor loses it: focus() alone
    // puts it at the start of the message.
    if (!was.range || !was.el.contains(was.range.commonAncestorContainer)) return;
    const sel = document.getSelection();
    sel.removeAllRanges();
    sel.addRange(was.range);
  }

  function openWith(placeholder, promptLabel) {
    build();
    if (!open) writing = rememberWriting();
    open = true;
    root.classList.add("inboxkeys-overlay--open");
    input.placeholder = placeholder;
    root.querySelector(".inboxkeys-prompt").textContent = promptLabel;
    input.value = "";
    render();
    // Focus NOW, not on a later tick: keys typed right after Cmd+K used to
    // land on whatever Gmail had focused and fire Gmail's own shortcuts (a
    // fast "fwd" forwarded the thread). The deferred focus stays as a backup
    // in case the page moves focus during this same event.
    input.focus();
    setTimeout(() => {
      if (open && document.activeElement !== input) input.focus();
    }, 0);
  }

  // True when a keydown came from the palette's own filter field.
  function ownsTarget(target) {
    return !!input && target === input;
  }

  // A key that reached the page while the palette is open but its input did
  // not have focus (typed before focus landed, or focus drifted). The engine
  // swallows it and hands it here, so it filters the palette instead of
  // reaching Gmail. Printable characters append, Backspace deletes.
  function typeKey(e) {
    if (!open || !input) return;
    if (document.activeElement !== input) input.focus();
    const k = e && e.key;
    if (typeof k === "string" && k.length === 1) input.value += k;
    else if (k === "Backspace") input.value = input.value.slice(0, -1);
    else return;
    render();
  }

  function show() {
    if (InboxKeys.cheatsheet) InboxKeys.cheatsheet.hide();
    chooseItems = null;
    chooseDynamic = null;
    const g = InboxKeys.gmail;
    openCtx = g && g.getContext && !open ? g.getContext() : openCtx;
    openWith("Type a command or search…", keyLabel(paletteKey()));
  }

  // One-shot picker over arbitrary command-shaped items ({title, group, hint,
  // searchText, run}) — same overlay, fuzzy filter, and engine key routing as
  // the command palette (isOpen() covers both, so hotkeys.js needs nothing new).
  // opts.dynamic(query) may return rows computed from the typed text (the
  // snooze picker turns "fri 3pm" into a row); they are listed above the
  // filtered items and are not fuzzy-ranked.
  function choose(opts) {
    chooseItems = (opts && opts.items) || [];
    chooseDynamic = (opts && opts.dynamic) || null;
    openWith((opts && opts.placeholder) || "Filter…", (opts && opts.prompt) || "");
  }

  function hide() {
    if (!root || !open) return;
    open = false;
    chooseItems = null;
    chooseDynamic = null;
    root.classList.remove("inboxkeys-overlay--open");
    input.blur();
    resumeWriting();
  }

  function toggle() {
    open ? hide() : show();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  InboxKeys.palette = { show, hide, toggle, choose, isOpen: () => open, ownsTarget, typeKey, move, confirm, current: () => items.slice() };
})();
