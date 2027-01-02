// Keyboard engine: palette toggle (Cmd/Ctrl+K) plus single-key and chord
// shortcuts (e.g. "g i") mapped to commands. Shortcuts are gated by the current
// Gmail context (gmail.getContext()) so a binding only fires where it makes
// sense, and only fire when their .contexts include the current context (or "*").
//
// When we claim a key we consume() it (preventDefault + stopImmediatePropagation
// in the capture phase) so Gmail never double-handles it. We never dispatch
// synthetic keyboard events ourselves — Gmail ignores them (isTrusted), so every
// action drives a real control via gmail.realClick instead.
window.InboxKeys = window.InboxKeys || {};

(function () {
  const { commands, palette, storage, gmail, calendar, listnav, threadnav } = InboxKeys;

  let chordPrefix = null;
  let chordTimer = null;
  let zeroTimer = null;
  let searchEditing = false;

  const isEditable = InboxKeys.writing.isEditable;

  function isSearchInput(el) {
    return !!(el && el.matches && el.matches(gmail.SEL.searchInput));
  }

  function isSubmittedSearchView() {
    return /^#search\//.test(location.hash || "");
  }

  // Gmail leaves focus in the search box after a search is submitted. Nobody is
  // typing there then; the list under it is what the keys are for.
  function isLeftoverSearchFocus(el) {
    return isSearchInput(el) && isSubmittedSearchView() && !searchEditing;
  }

  function hasListSelection() {
    return !!(listnav && listnav.selectedRows && listnav.selectedRows().length);
  }

  function hasVisibleListSurface() {
    return Array.from(
      document.querySelectorAll(`${gmail.SEL.listRow}, ${gmail.SEL.threadList}, [role="main"] ${gmail.SEL.rowCheckbox}`)
    ).some((el) => gmail.isVisible && gmail.isVisible(el));
  }

  // Hash routes that show a message list, including one with no mail in it (an
  // empty split has no rows to see). Settings, filters and the like are not here.
  const LIST_ROUTE = /^(#?$|#(inbox|search|advanced-search|label|category|starred|snoozed|imp|sent|scheduled|drafts|all|spam|trash)(\/|$))/;
  function onListPage() {
    return hasVisibleListSurface() || LIST_ROUTE.test(InboxKeys.hashutil.route(location.hash));
  }

  function canOverrideEditable(e, ctx) {
    if (!isSearchInput(e.target)) return false;
    if (!isSubmittedSearchView()) return false;
    if (ctx !== "threadView" && ctx !== "inboxList") return false;
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    // searchEditing means the user is composing a query, so letters should type.
    // But once rows are selected they're triaging, not typing — let triage keys
    // (x to deselect, e to archive, Escape to clear) through even with the search
    // box focused. Otherwise the selection is stuck: "I selected it but can't clear."
    if (searchEditing && !hasListSelection()) return false;

    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    return [
      "ArrowDown",
      "ArrowUp",
      "Enter",
      "Escape",
      "Tab",
      "j",
      "k",
      "e",
      "x",
      ":",
      ";",
    ].includes(key);
  }

  function blurSubmittedSearch(box) {
    if (!box) return;
    for (const delay of [120, 500]) {
      setTimeout(() => {
        if (document.activeElement === box && isSubmittedSearchView()) {
          searchEditing = false;
          box.blur();
        }
      }, delay);
    }
  }

  // Claim a key for ourselves: stop default and any further handlers (Gmail's
  // own capture-phase listeners included) from seeing it.
  function consume(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  // A binding applies in the current context if its .contexts list includes the
  // context (or "*"). Missing/empty contexts are treated as universal so older
  // catalog state keeps working.
  function appliesIn(entry, ctx) {
    const c = entry && entry.contexts;
    if (!c || !c.length) return true;
    return c.indexOf(ctx) !== -1 || c.indexOf("*") !== -1;
  }

  // The palette hotkey (storage.paletteHotkey, default Mod+K, remappable in
  // settings). Matching lives in keymap.js so Gmail, Calendar and the options
  // recorder agree on what a binding means.
  function matchesPaletteKey(e) {
    const KM = window.InboxKeys_KEYMAP;
    const binding = storage.get("paletteHotkey") || "Mod+K";
    if (KM && typeof KM.matchesPaletteHotkey === "function") return KM.matchesPaletteHotkey(e, binding);
    return (e.metaKey || e.ctrlKey) && String(e.key || "").toLowerCase() === "k";
  }

  // Cmd+K with text selected in the message editor is Gmail's "insert link".
  // Leave that keystroke to Gmail (unconsumed) instead of opening the palette.
  function isLinkShortcut(e) {
    const KM = window.InboxKeys_KEYMAP;
    return !!(KM && typeof KM.isEditorLinkShortcut === "function" && KM.isEditorLinkShortcut(e, document));
  }

  function clearChord() {
    chordPrefix = null;
    if (chordTimer) clearTimeout(chordTimer);
    chordTimer = null;
  }

  function keyToken(e) {
    let k = e.key;
    if (k === " ") k = "Space";
    if (k.length === 1) {
      const mods = [];
      if (e.metaKey) mods.push("Mod");
      if (e.ctrlKey) mods.push("Ctrl");
      if (e.altKey) mods.push("Alt");
      if (e.shiftKey && /[a-zA-Z]/.test(k)) {
        mods.push("Shift");
        k = k.toUpperCase();
      } else if (/[a-zA-Z]/.test(k)) {
        k = k.toLowerCase();
      }
      return mods.length ? mods.join("+") + "+" + k : k;
    }
    return k;
  }

  function keyAliases(token) {
    const aliases = [token];
    if (token.startsWith("Ctrl+")) aliases.push("Mod+" + token.slice(5));
    // The catalog writes modified letters upper case ("Mod+U" means Cmd/Ctrl+u,
    // Shift stays explicit as in "Mod+Shift+D"); keyToken lower-cases an
    // unshifted letter. Accept both spellings.
    for (const a of aliases.slice()) {
      const m = a.match(/^((?:Mod|Ctrl|Alt)\+(?:(?:Mod|Ctrl|Alt)\+)*)([a-z])$/);
      if (m) aliases.push(m[1] + m[2].toUpperCase());
    }
    return aliases;
  }

  function commandHasKey(id, binding) {
    if (!window.InboxKeys_KEYMAP || typeof InboxKeys_KEYMAP.keysFor !== "function") return true;
    return InboxKeys_KEYMAP.keysFor(id, storage.get("keyOverrides") || {}).includes(binding);
  }

  // Thread-view keys Gmail handles natively with the SAME meaning Keyline gives
  // them. With gmailNativeShortcuts on, we leave these keystrokes alone and
  // Gmail acts on the real (trusted) key itself, so nothing depends on finding
  // and labeling a toolbar button. Only while the user's binding is still the
  // native key: a remapped command keeps going through Keyline. Not in the list
  // view, where Gmail's own cursor differs from Keyline's, and not u (Gmail's u
  // in a thread means "back to list", Keyline's means mark read/unread).
  const NATIVE_THREAD_KEYS = { e: "archive", "#": "delete", "!": "report-spam", s: "star", z: "undo" };
  function passToGmailNatively(e, ctx) {
    if (ctx !== "threadView" || !storage.get("gmailNativeShortcuts")) return false;
    if (chordPrefix || e.metaKey || e.ctrlKey || e.altKey) return false;
    const id = NATIVE_THREAD_KEYS[e.key];
    return !!id && commandHasKey(id, e.key);
  }

  // Calendar key: "0" toggles Gmail's side calendar panel; a quick "0 0" opens
  // calendar in a new tab. Top-level views only (handled by the caller).
  function handleZero() {
    if (zeroTimer) {
      clearTimeout(zeroTimer);
      zeroTimer = null;
      calendar.open("tab");
      return;
    }
    zeroTimer = setTimeout(() => {
      zeroTimer = null;
      calendar.open("side");
    }, 280);
  }

  // Run a chord continuation or a single binding, gated by context. Returns true
  // if the key was claimed.
  function runChordOrKey(e, ctx) {
    const map = commands.byKeys();
    const key = e.key.toLowerCase();
    const token = keyToken(e);
    const tokens = keyAliases(token);

    // "g" + digit -> jump straight to that signed-in account (/mail/u/N).
    // First-class so every account 0–8 is reachable even before we've learned
    // its email, rather than only the indices the palette happens to list.
    if (chordPrefix === "g" && /^[0-8]$/.test(key)) {
      clearChord();
      consume(e);
      InboxKeys.accounts.switchTo(parseInt(key, 10));
      return true;
    }

    // Continuing a chord like "g i" / "g g".
    if (chordPrefix) {
      const combo = `${chordPrefix} ${key}`;
      const hit = map.find((m) => m.keys === combo && appliesIn(m, ctx));
      clearChord();
      if (hit) {
        consume(e);
        hit.cmd.run();
        if (InboxKeys.share) InboxKeys.share.count();
        return true;
      }
      // fall through: maybe the second key is itself a single binding
    }

    const inCtx = map.filter((m) => appliesIn(m, ctx));

    // Is this key the start of any (in-context) chord?
    const startsChord = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && inCtx.some((m) => m.keys.startsWith(key + " "));
    const single = inCtx.find((m) => tokens.includes(m.keys));

    if (startsChord && !single) {
      chordPrefix = key;
      chordTimer = setTimeout(clearChord, 900);
      consume(e);
      return true;
    }
    if (single) {
      consume(e);
      single.cmd.run();
      if (InboxKeys.share) InboxKeys.share.count();
      return true;
    }
    return false;
  }

  // Keyline's own settings modals (tabs.openConfig, accounts.openConfig).
  function keylineModalOpen() {
    return !!document.querySelector(".inboxkeys-cfg-overlay");
  }

  function onKeydown(e) {
    if (!storage.get("enabled")) return;

    // Link hints on screen: every key goes to them first (letters pick a
    // label, Esc cancels), so no letter can reach Gmail as a shortcut. A key
    // with Cmd/Ctrl/Alt cancels the hints and carries on below (Cmd+K).
    if (InboxKeys.hints && InboxKeys.hints.isActive() && InboxKeys.hints.handleKey(e)) {
      consume(e);
      return;
    }

    // Palette toggle works everywhere (even while typing), except Cmd+K over a
    // text selection in the email editor, which stays Gmail's insert-link key.
    if (matchesPaletteKey(e)) {
      if (!palette.isOpen() && isLinkShortcut(e)) return;
      consume(e);
      palette.toggle();
      return;
    }

    // Compute context once for this keydown.
    const ctx = gmail.getContext();

    if (isSearchInput(e.target)) {
      if (e.key === "Enter" && searchEditing) {
        searchEditing = false;
        blurSubmittedSearch(e.target);
        return;
      } else if (e.key === "Escape" && searchEditing && !hasListSelection()) {
        // Only blur the search box on Escape when there's nothing selected. With a
        // standing selection, let Escape fall through to clear it first.
        searchEditing = false;
        e.target.blur();
        return;
      }
    }

    // Palette open: drive navigation from here (capture phase) so it works even
    // if the input loses focus — the old "type into the input only" approach got
    // stuck the moment focus drifted. Typing keys fall through to the input.
    if (palette.isOpen()) {
      if (e.key === "ArrowDown") { consume(e); palette.move(1); return; }
      if (e.key === "ArrowUp") { consume(e); palette.move(-1); return; }
      if (e.key === "Enter") { consume(e); palette.confirm(); return; }
      if (e.key === "Tab") { consume(e); palette.move(e.shiftKey ? -1 : 1); return; }
      if (e.key === "Escape") { consume(e); palette.hide(); return; }
      // Our own Mod bindings must not fall through to the browser while the
      // overlay is up (Cmd+O would pop Chrome's file dialog, Cmd+U view-source).
      // Everything else passes so typing (and Cmd+C/V) reaches the filter input.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === "o" || e.key === "O" || e.key === "u" || e.key === "U")) {
        consume(e);
        return;
      }
      // Any other unmodified key that is NOT aimed at the palette's own input
      // (typed in the instant before focus lands, or after focus drifted) is
      // swallowed and fed to the filter. Letting it through handed it to
      // Gmail's native shortcuts as a trusted keystroke: "f", "c", "u", "s"
      // forwarded, composed, left and starred the thread behind the palette.
      if (!e.metaKey && !e.ctrlKey && !palette.ownsTarget(e.target)) {
        consume(e);
        palette.typeKey(e);
      }
      return;
    }

    // A Keyline settings modal (Configure tabs / accounts) is up. Its own
    // listeners handle Escape and shortcut recording, and its fields take
    // typing, but nothing may reach the mail behind it: neither our hotkeys
    // (an "e" on a focused settings button archived the cursor row) nor
    // Gmail's native shortcuts. stopPropagation (not stopImmediate) keeps the
    // modal's own document-level listeners running. Printable keys are also
    // preventDefault'ed: Gmail's native shortcuts act on the keypress that
    // follows, and only a cancelled keydown suppresses it (verified live: j j o
    // on a focused settings button opened a conversation behind the modal).
    // Tab, Enter and Space keep their default so the modal's buttons work.
    if (keylineModalOpen()) {
      if (e.key === "Escape") return;
      if (isEditable(e.target)) {
        if (e.target.closest(".inboxkeys-cfg-overlay")) return;
        // Opened from the palette while writing: the draft behind the modal
        // keeps the keyboard for when the modal closes, but nothing may be
        // typed into it unseen. Tab moves into the modal.
        consume(e);
        const first = e.key === "Tab" && document.querySelector(".inboxkeys-cfg-overlay button, .inboxkeys-cfg-overlay input");
        if (first) first.focus();
        return;
      }
      if (e.metaKey || e.ctrlKey) return;
      if (typeof e.key === "string" && e.key.length === 1 && e.key !== " ") e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (!storage.get("hotkeysEnabled")) return;

    // Escape from Gmail's attachment preview should close the preview first. Gmail
    // exposes that preview as a dialog, so it otherwise looks like a generic modal
    // and would block the normal thread Escape path.
    if (e.key === "Escape" && (ctx === "attachmentPreview" || (gmail.hasAttachmentPreview && gmail.hasAttachmentPreview()))) {
      if (gmail.closeAttachmentPreview && gmail.closeAttachmentPreview()) consume(e);
      return;
    }

    // Escape inside an open reply: cancel/leave reply mode first. Only a later
    // Escape from normal thread reading should go back to the list.
    if (e.key === "Escape" && gmail.hasOpenThreadReply && gmail.hasOpenThreadReply()) {
      if (gmail.exitReply()) consume(e);
      return;
    }

    // Escape: in a thread (palette closed) go back to the list.
    if (e.key === "Escape" && ctx === "threadView") {
      consume(e);
      gmail.back();
      return;
    }

    const composeBody = gmail.composeBody && gmail.composeBody();
    const inComposeBody = composeBody && e.target && (e.target === composeBody || composeBody.contains(e.target));
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "u" && (ctx === "compose" || inComposeBody)) {
      consume(e);
      gmail.attachFile();
      return;
    }
    // Mod+Shift+Enter in a draft: schedule-send picker (presets or a typed
    // time), then Gmail's own Schedule send dialog. Gmail binds nothing here.
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key === "Enter" && (ctx === "compose" || inComposeBody)) {
      consume(e);
      InboxKeys.later.scheduleSend();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "d" && (ctx === "compose" || inComposeBody)) {
      consume(e);
      gmail.discardDraft();
      return;
    }

    // Tab / Shift+Tab: cycle split-inbox tabs from any top-level Gmail list
    // surface. Gmail can leave focus in the search input, or briefly report an
    // otherwise unknown context while the list is visible; split-tab navigation
    // should still work there. Keep compose/thread/modal/editable fields protected,
    // and leave Tab to the browser with the tab bar off, while a search is being
    // typed, and on pages that are not a list (Gmail's Settings).
    if (
      e.key === "Tab" &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !gmail.inThread() &&
      InboxKeys.tabs.canCycle() &&
      (ctx === "inboxList" || ((ctx === "unknown" || ctx === "searchFocused") && onListPage())) &&
      (!isEditable(e.target) || (isSearchInput(e.target) && !searchEditing))
    ) {
      consume(e);
      searchEditing = false;
      // Focus a finished search left behind: off it goes with that search, or the
      // next shortcut would be typed into the box.
      if (isSearchInput(e.target)) e.target.blur();
      if (e.shiftKey) InboxKeys.tabs.prev();
      else InboxKeys.tabs.next();
      return;
    }

    // Shift+N / Shift+P: page the message list forward (older) / back (newer) via
    // Gmail's own "Older"/"Newer" pager. Like Tab, this must work on any list
    // surface, including search results where Gmail keeps the search box focused,
    // so it sits before the editable guard. Protected from compose/thread/modal
    // and from editable fields. The search box counts as one unless Gmail merely
    // left focus there after a submitted search: a name typed into it starts
    // with a capital.
    if (
      e.shiftKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      (e.key === "N" || e.key === "n" || e.key === "P" || e.key === "p") &&
      !gmail.inThread() &&
      (ctx === "inboxList" || ctx === "unknown" || ctx === "searchFocused") &&
      hasVisibleListSurface() &&
      (!isEditable(e.target) || isLeftoverSearchFocus(e.target))
    ) {
      consume(e);
      searchEditing = false;
      if (e.key === "N" || e.key === "n") InboxKeys.listnav.page(1);
      else InboxKeys.listnav.page(-1);
      return;
    }

    // Modified Superhuman bindings. Keep compose/editable fields protected so
    // Gmail/browser formatting shortcuts still work while writing.
    if (!isEditable(e.target) && !e.altKey && !e.shiftKey && (e.metaKey || e.ctrlKey)) {
      const modKey = e.key.toLowerCase();
      // Mod+Z (outside text fields, where it stays the editor's own undo):
      // Gmail's "Message sent" Undo while the undo-send window is open.
      if (modKey === "z") {
        consume(e);
        gmail.undoSend();
        return;
      }
      if (modKey === "o" && ctx === "threadView") {
        consume(e);
        gmail.openLinkOrAttachment(threadnav.currentCard ? threadnav.currentCard() : document);
        return;
      }
    }

    // Below here we never fire while typing. Modifier chords are allowed for
    // user-configured shortcuts as long as focus is outside editable fields.
    if (isEditable(e.target) && !canOverrideEditable(e, ctx)) return;
    if (passToGmailNatively(e, ctx)) {
      // Gmail archives/deletes/spams on the real keystroke and returns to the
      // list; arm auto-advance so that return opens the next conversation.
      if (e.key === "e" || e.key === "#" || e.key === "!") listnav.armAdvance();
      return;
    }
    const hasNonShiftModifier = e.metaKey || e.ctrlKey || e.altKey;

    // Thread view: j/k move between conversations. Arrows move the visible cursor
    // through message cards plus explicit expansion controls inside the current
    // thread; when there is nowhere else to move, arrows scroll the reading pane.
    // Enter opens a collapsed focused message, then reply-alls once expanded.
    // "o" always toggles the focused message/control.
    if (ctx === "threadView" && !hasNonShiftModifier) {
      if (e.key === "j") { consume(e); gmail.nextThread(); return; }
      if (e.key === "k") { consume(e); gmail.prevThread(); return; }
      if (e.key === "ArrowDown") { consume(e); if (!threadnav.moveArrow(1)) gmail.threadScrollBy(1); return; }
      if (e.key === "ArrowUp") { consume(e); if (!threadnav.moveArrow(-1)) gmail.threadScrollBy(-1); return; }
      if (e.key === "PageDown") { consume(e); gmail.threadScrollBy(1, 0.9); return; }
      if (e.key === "PageUp") { consume(e); gmail.threadScrollBy(-1, 0.9); return; }
      if (e.key === "Enter") { consume(e); threadnav.activateFocused(); return; }
      if (e.key.toLowerCase() === "o" && e.shiftKey) { consume(e); threadnav.expandAllToggle(); return; }
      if (e.key.toLowerCase() === "o" && commandHasKey("expand-message", "o")) { consume(e); threadnav.toggleFocused(); return; }
      if (e.key === ":" || e.key === ";") { consume(e); threadnav.expandAllToggle(); return; }
      if (e.key.toLowerCase() === "e" && !e.shiftKey && commandHasKey("archive", "e")) {
        consume(e);
        listnav.advancing(() => gmail.archiveThread());
        return;
      }
      if (e.key.toLowerCase() === "r" && !e.shiftKey && commandHasKey("reply", "r")) { consume(e); gmail.replyToThread(); return; }
    }

    // Shift+G -> bottom of the list. Special-cased BEFORE chord logic, otherwise
    // our lowercasing matcher misreads it as the start of a "g …" chord. (Other
    // shifted keys like "#"/"!" lowercase to themselves and flow into the matcher
    // below normally.)
    if (
      e.shiftKey &&
      e.key.toLowerCase() === "g" &&
      !hasNonShiftModifier &&
      !chordPrefix &&
      ctx === "inboxList"
    ) {
      consume(e);
      gmail.listScrollBottom();
      if (listnav.syncEdgeAfterScroll) listnav.syncEdgeAfterScroll(1);
      return;
    }

    if (e.shiftKey && !hasNonShiftModifier && e.key.toLowerCase() === "e" && (ctx === "inboxList" || ctx === "threadView")) {
      consume(e);
      if (ctx === "inboxList" && listnav.withSelection) listnav.withSelection(() => gmail.markNotDone());
      else gmail.markNotDone();
      return;
    }

    if (e.shiftKey && !hasNonShiftModifier && e.key.toLowerCase() === "m" && (ctx === "inboxList" || ctx === "threadView")) {
      consume(e);
      if (ctx === "inboxList" && listnav.withSelection) listnav.withSelection(() => gmail.mute());
      else gmail.mute();
      return;
    }

    if (e.shiftKey && !hasNonShiftModifier && e.key.toLowerCase() === "y" && (ctx === "inboxList" || ctx === "threadView")) {
      consume(e);
      if (ctx === "inboxList" && listnav.withSelection) listnav.withSelection(() => gmail.removeAllLabels());
      else gmail.removeAllLabels();
      return;
    }

    // Calendar "0" / "00" — top level only (inbox list / unknown, not inside a
    // thread), not mid-chord (so "g 0" account-switch still works), not editable.
    if (
      !chordPrefix &&
      !hasNonShiftModifier &&
      e.key === "0" &&
      storage.get("calendarEnabled") !== false &&
      (ctx === "inboxList" || ctx === "unknown") &&
      !gmail.inThread()
    ) {
      consume(e);
      handleZero();
      return;
    }

    // Inbox list: arrow / j / k move our keyboard cursor; Shift+Arrow grows a
    // selection; Enter opens the cursor thread; x toggles its checkbox; e archives
    // (the selected set, or the cursor row).
    if (ctx === "inboxList" && !hasNonShiftModifier) {
      if (e.key === "Escape") {
        // End a multi-select without clicking away; otherwise let Gmail have it.
        if (listnav.selectedRows().length) { consume(e); listnav.clearSelection(); return; }
        return;
      }
      if (e.key === "ArrowDown") { consume(e); e.shiftKey ? listnav.extend(1) : listnav.move(1); return; }
      if (e.key === "ArrowUp") { consume(e); e.shiftKey ? listnav.extend(-1) : listnav.move(-1); return; }
      if (e.key === "j") { consume(e); listnav.move(1); return; }
      if (e.key === "k") { consume(e); listnav.move(-1); return; }
      if (e.key === "Enter") { consume(e); listnav.open(); return; }
      if (e.key === "x") { consume(e); listnav.toggleSelect(); return; }
      if (e.key.toLowerCase() === "e" && !e.shiftKey && commandHasKey("archive", "e")) { consume(e); listnav.archive(); return; }
    }

    runChordOrKey(e, ctx);
  }

  function install() {
    document.addEventListener("keydown", onKeydown, true);
    document.addEventListener("pointerdown", (e) => {
      if (isSearchInput(e.target)) searchEditing = true;
    }, true);
    // Text going into the search box means a query is being typed, however the
    // box got focus (Gmail's own "/" included).
    document.addEventListener("input", (e) => {
      if (isSearchInput(e.target)) searchEditing = true;
    }, true);
    // A hashchange means a search was submitted (or we navigated): typing a query
    // never changes the hash, so we are no longer composing. Clear searchEditing so
    // it can't get stuck true and swallow the list shortcuts (e/x/j/k) while Gmail
    // keeps the search box focused over the results. Previously searchEditing only
    // cleared on Enter/Escape in the box or a blur timeout, so submitting via a
    // suggestion click or re-focusing the box left it stuck — "e stops archiving
    // after a search". canOverrideEditable then refused every list key.
    window.addEventListener("hashchange", () => { searchEditing = false; });
  }

  function armSearchEditing() {
    searchEditing = true;
  }

  InboxKeys.hotkeys = { install, armSearchEditing, isEditable, isLeftoverSearchFocus };
})();
