// Helpers for driving the Gmail UI from the content script.
//
// Strategy, in order of robustness:
//   1) Hash routing (#inbox, #sent, #search/...) — very stable, Gmail's own router.
//   2) Stable Gmail attributes ([gh="cm"] = compose, [gh="tm"] = toolbar).
//   3) Toolbar buttons matched by data-tooltip / aria-label (English; localizable later).
//   4) Native Gmail keyboard shortcuts as a fallback (requires shortcuts ON in Gmail).
window.InboxKeys = window.InboxKeys || {};

(function () {
  function accountIndex() {
    const m = location.pathname.match(/\/mail\/u\/(\d+)\//);
    return m ? parseInt(m[1], 10) : 0;
  }

  function basePath() {
    return `/mail/u/${accountIndex()}/`;
  }

  function setHash(hash) {
    location.hash = hash.startsWith("#") ? hash : "#" + hash;
  }

  // True when a single conversation is open (hash ends in a long thread id),
  // e.g. #inbox/FMfcgz... or #search/is:unread/FMfcgz... The id is the LAST hash
  // segment regardless of how many list/query/label segments precede it — see
  // InboxKeys.hashutil.hashIsThread. (Earlier this assumed the id was the 2nd segment,
  // which broke threads opened from search: shortcuts died until you cleared the
  // search box.)
  function inThread() {
    return InboxKeys.hashutil.hashIsThread(location.hash || "");
  }

  // Visible-only query helper.
  function isVisible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  // Stricter "actually on screen" test for dialogs/menus. A [role=dialog] can
  // LINGER in Gmail's DOM after it closes — the attachment projector keeps its
  // full-window box (so the crude isVisible above is fooled) but is flagged
  // visibility:hidden / opacity:0 / aria-hidden="true". If we trust isVisible for
  // those, getContext() stays stuck on the closed preview and Escape (plus every
  // other thread shortcut) is hijacked into a no-op closeAttachmentPreview — the
  // reported "Escape stops working after opening an attachment" bug. An open
  // projector has none of these flags, so they cleanly separate the two states.
  // Tolerant of jsdom (sparse getComputedStyle); offsetParent is deliberately not
  // tested because it is null even for a genuinely open, position:fixed projector.
  function isShowing(el) {
    if (!isVisible(el)) return false;
    if (el.closest && el.closest('[aria-hidden="true"]')) return false;
    const cs = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
    if (cs && (cs.visibility === "hidden" || cs.display === "none" || cs.opacity === "0")) return false;
    return true;
  }

  // ---- Selector registry --------------------------------------------------
  // Single source of truth for every load-bearing Gmail DOM hook. Code reads
  // SEL.* instead of scattering literals; verifySelectors() below (surfaced in
  // the palette as "Verify Gmail selectors") and smoke/gmail-readonly-smoke.js
  // probe the same names, so "what we depend on" and "is it still there" can't
  // drift apart. When a shortcut dies in the field, run the verify command:
  // the failing probe names exactly what Gmail changed.
  const SEL = {
    // list surface
    listRow: "tr.zA",
    listRowFallback: '[gh="tl"] tr', // structural: any row in the thread-list area
    threadList: '[role="main"] [gh="tl"]',
    rowCheckbox: '[role="checkbox"]',
    // a label's name: its row in the left pane, its chip on a list row, its chip
    // beside an open conversation's subject
    labelName: ".aim, .at, .hN",
    // open conversation
    renderedMessage: '[role="main"] [data-message-id]',
    card: '[role="listitem"]',
    cardHeader: ".gE",
    messageBody: ".a3s",
    inlineActions: ".ams",
    // boilerplate zones inside a message body: links in here are almost never
    // what Cmd+O means, so they rank below body links and attachments
    signature: '.gmail_signature, [data-smartmail="gmail_signature"]',
    quotedText: ".gmail_quote, .adL",
    // an attachment chip at the bottom of a message card; clicking it opens
    // Gmail's own previewer. download_url ("mime:filename:url") is the
    // structural fallback if the aZo class is renamed.
    attachmentChip: "span.aZo, [download_url]",
    attachmentName: ".aV3",
    // per-message kebab ("More") in an expanded card header — the ONLY Gmail
    // control that forwards a SPECIFIC message. Its label varies across Gmail
    // builds ("More message options" vs "More email options"); both spellings
    // are registered. It is hover-gated, so callers hover the header first.
    messageMenuButton:
      '[aria-label="More message options"], [data-tooltip="More message options"], [aria-label="More email options"], [data-tooltip="More email options"]',
    menu: '[role="menu"]',
    menuItem: '[role="menuitem"], .J-N',
    // structural shape of an open conversation, for when [data-message-id]
    // is renamed: a message card header or a message body inside main.
    threadFallback: '[role="main"] [role="listitem"] .gE, [role="main"] .a3s',
    // app chrome
    main: '[role="main"]',
    composeButton: '[gh="cm"], [role="button"].T-I-KE',
    toolbars: '[gh="tm"], [gh="mtb"], [role="toolbar"]',
    searchInput: 'input[aria-label="Search mail"], input[name="q"]',
    composeBody: 'div[aria-label="Message Body"], div[g_editable="true"], [contenteditable="true"][role="textbox"]',
    // the editors Gmail itself marks as a message body. The bare
    // [contenteditable][role=textbox] shape above is a structural fallback only:
    // Gemini's "Describe your message" (Help me write) box shares it. See
    // composeEditors().
    composeBodyMarked: 'div[aria-label="Message Body"], div[g_editable="true"]',
    // a person chip carrying the address: list rows render each participant as
    // <span email="x@y" name="X">, a card header's sender as span.gD[email]
    personEmail: "span[email]",
    cardSender: ".gD[email]",
    // left-nav label links (#label/<name>), for "jump to label" in Cmd+K
    navLabel: 'a[href*="#label/"]',
    // Snooze + schedule send (verified live Nov 2026). Both flows end in ONE
    // shared "Pick date & time" dialog with plain text inputs labelled Date and
    // Time; its confirm button ("Save" / "Schedule send") has no aria-label and
    // never disables, so validity is read from aria-invalid on the inputs.
    snoozeMenu: '[role="menu"][aria-label="Snooze menu"]',
    dateInput: 'input[aria-label="Date"]',
    timeInput: 'input[aria-label="Time"]',
    sendOptions: '[aria-label="More send options"], [data-tooltip="More send options"]',
    scheduleDialog: '[role="dialog"][aria-label="Schedule send"]',
    // Gmail's header unsubscribe link for bulk senders (from List-Unsubscribe)
    unsubscribe: '.gE span.Ca[role="link"], .gE .Ca',
    // Undo send. Gmail holds a sent message for its "Undo Send" cancellation
    // period (Settings > General: 5, 10, 20 or 30 s) and meanwhile shows a
    // "Message sent  Undo  View message" snackbar whose Undo link is
    // span#link_undo. The snackbar text tells a send apart from the Undo of an
    // archive or a delete. The setting itself is a plain <select> found by its
    // option SHAPE (5/10/20/30), not by a name Gmail may rename.
    sendUndo: "#link_undo",
    sendSnackbarText: /^(Message sent|Sending|Send scheduled|Scheduled for)\b/i,
    settingsSave: /^Save Changes$/i,
    // Copy email link. The open conversation's subject heading carries the
    // thread's legacy hex id (verified live Dec 2026:
    // h2.hP[data-legacy-thread-id][data-thread-perm-id="thread-f:<decimal>"]);
    // list rows carry the same id as data-legacy-thread-id on a descendant and
    // as data-thread-id="#thread-f:<decimal>" (decimal of the same number).
    threadSubject: "h2.hP",
    legacyThreadId: "[data-legacy-thread-id]",
    permThreadId: "[data-thread-id], [data-thread-perm-id]",
  };

  // First visible match for a selector, or null.
  function firstVisible(sel, scope = document) {
    return Array.from(scope.querySelectorAll(sel)).filter(isVisible)[0] || null;
  }

  // Gmail's controls (row buttons, side-rail tabs, toolbar icons) frequently
  // ignore a bare element.click(); they only react to a full pointer + mouse
  // gesture at the element's center. realClick synthesizes the whole sequence.
  // (Trusted-vs-untrusted doesn't matter here — these are DOM click handlers,
  // not Gmail's native keyboard router, which DOES reject synthetic keys.)
  function realClick(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2,
    };
    for (const type of ["pointerover", "pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      const Ctor = type.startsWith("pointer") && typeof PointerEvent !== "undefined" ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Ctor(type, opts));
    }
    return true;
  }

  // Gmail lays out a row's per-row action buttons (Archive, Delete, …) at 0x0
  // and reveals them only on mouseover. We navigate by keyboard and never move
  // the real pointer, so synthesize the hover to make those buttons clickable.
  // (Like realClick this drives DOM handlers, not the native keyboard router.)
  // While hover() is dispatching, listeners that track the REAL mouse (listnav's
  // hover-target listener) must ignore these synthetic events, or revealing a
  // row's buttons would count as the user pointing at that row.
  let synthesizingHover = false;
  function isSynthesizingHover() {
    return synthesizingHover;
  }
  function hover(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2,
    };
    synthesizingHover = true;
    try {
      // pointerenter/mouseenter don't bubble, so they reach only listeners on
      // el itself; some Gmail builds hang the tooltip/label handler there
      // rather than on a delegated mouseover.
      for (const type of ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"]) {
        const Ctor = type.startsWith("pointer") && typeof PointerEvent !== "undefined" ? PointerEvent : MouseEvent;
        const enter = type.endsWith("enter");
        el.dispatchEvent(new Ctor(type, enter ? { ...opts, bubbles: false } : opts));
      }
    } finally {
      synthesizingHover = false;
    }
    return true;
  }

  // Gmail renders toolbar icons (Archive, Delete, Snooze, ...) with NO aria-label
  // and NO data-tooltip, and only fills them in on the first mouseover of a
  // button. A freshly opened conversation therefore has a fully drawn but
  // unlabeled toolbar until the real pointer crosses it, and every label-based
  // lookup misses ("Gmail control not found: Archive") even though the button is
  // right there. Gmail's native `e` is unaffected because it never needs the
  // label. We navigate by keyboard and never move the pointer, so synthesize the
  // hover (same trick as the per-row buttons) on any visible toolbar button that
  // is still unlabeled. Callers look up again right after; archiveThread also
  // polls, because the label is not guaranteed to land synchronously.
  // The toolbar CONTAINER is deliberately not visibility-filtered: in a thread
  // view Gmail's toolbar wrapper can measure 0x0 (its children are positioned
  // out of flow) while its buttons are on screen, and filtering the wrapper
  // skipped the whole toolbar. Only the buttons themselves must be visible.
  function isUnlabeledButton(btn) {
    return !btn.hasAttribute("aria-label") && !btn.hasAttribute("data-tooltip") && isVisible(btn);
  }
  function primeToolbarLabels() {
    let primed = 0;
    for (const bar of Array.from(document.querySelectorAll(SEL.toolbars))) {
      for (const btn of Array.from(bar.querySelectorAll('[role="button"]'))) {
        if (!isUnlabeledButton(btn)) continue;
        hover(btn);
        primed++;
      }
    }
    return primed;
  }

  // Wider net for the open-thread toolbar: if Gmail's thread toolbar isn't
  // inside any SEL.toolbars container (the container hook moved), hover every
  // visible unlabeled role=button on the page that is NOT part of the mail
  // itself (message cards, bodies, compose editors). Hovering is inert: it only
  // makes Gmail fill in tooltips/labels.
  function primeUnlabeledButtons() {
    let primed = 0;
    for (const btn of Array.from(document.querySelectorAll('[role="button"]'))) {
      if (!isUnlabeledButton(btn)) continue;
      if (btn.closest('[role="listitem"], [data-message-id], .a3s, [contenteditable="true"], [role="dialog"]')) continue;
      hover(btn);
      primed++;
    }
    return primed;
  }

  // A label the user made can carry the name of an action ("Archive"). Gmail
  // shows it in the left pane as [data-tooltip="Archive"], ahead of the toolbar
  // in the DOM (verified live, Jan 2027), and on the mail as a chip, so a lookup
  // by name must never take one of those for the action's own button.
  function isLabelName(el) {
    return !!(el.closest && el.closest(SEL.labelName));
  }

  function queryTooltip(prefix) {
    const sel = [
      `[data-tooltip^="${prefix}"]`,
      `[aria-label^="${prefix}"]`,
      `[data-tooltip*="${prefix}"]`,
    ].join(",");
    return Array.from(document.querySelectorAll(sel)).filter((el) => isVisible(el) && !isLabelName(el));
  }

  function findByTooltip(prefix) {
    const hits = queryTooltip(prefix);
    if (hits.length || !primeToolbarLabels()) return hits;
    return queryTooltip(prefix);
  }

  function clickByTooltip(prefix) {
    const el = findByTooltip(prefix)[0];
    if (!el) return false;
    return realClick(el);
  }

  // First visible element whose aria-label / data-tooltip equals `label` exactly.
  function exactButton(label, scope = document) {
    const find = () =>
      Array.from(
        scope.querySelectorAll(`[aria-label="${label}"], [data-tooltip="${label}"]`)
      ).filter((el) => isVisible(el) && !isLabelName(el))[0] || null;
    const hit = find();
    if (hit || scope !== document || !primeToolbarLabels()) return hit;
    return find();
  }

  function buttonLabel(el) {
    return (
      el.getAttribute("aria-label") ||
      el.getAttribute("data-tooltip") ||
      el.getAttribute("title") ||
      (el.textContent || "")
    ).trim();
  }

  function labeledButton(patterns, scope = document) {
    const list = Array.from(
      scope.querySelectorAll('[aria-label], [data-tooltip], [title], [role="button"], [role="menuitem"], .T-I, .ams')
    ).filter(isVisible);
    return (
      list.find((el) => {
        const label = buttonLabel(el);
        return patterns.some((p) => p.test(label));
      }) || null
    );
  }

  function visibleControls(scope = document) {
    return Array.from(
      scope.querySelectorAll('a, button, [role="button"], [role="menuitem"], [role="link"], [aria-label], [data-tooltip], [title], .T-I, .ams')
    ).filter((el) => isVisible(el) && !isLabelName(el));
  }

  function controlLabel(el) {
    return (
      el.getAttribute("aria-label") ||
      el.getAttribute("data-tooltip") ||
      el.getAttribute("title") ||
      el.getAttribute("download") ||
      el.textContent ||
      ""
    ).trim().replace(/\s+/g, " ");
  }

  function findControl(patterns, scope = document) {
    const hit = findControlOnce(patterns, scope);
    if (hit || scope !== document || !primeToolbarLabels()) return hit;
    return findControlOnce(patterns, scope);
  }

  function findControlOnce(patterns, scope) {
    // Prefer Gmail's own control surfaces (toolbars) before scanning the whole
    // document: controlLabel falls back to textContent, so a document-wide scan
    // can match a link INSIDE an email body whose text happens to be exactly
    // "Mute" or "Move to inbox" and realClick mail content instead of a Gmail
    // control. Toolbars first; the generic scan stays as the fallback because
    // some controls legitimately live outside any toolbar (the Undo snackbar,
    // the per-message Unsubscribe header button).
    if (scope === document) {
      for (const bar of Array.from(document.querySelectorAll(SEL.toolbars)).filter(isVisible)) {
        const hit = visibleControls(bar).find((el) => patterns.some((p) => p.test(controlLabel(el))));
        if (hit) return hit;
      }
    }
    return (
      visibleControls(scope).find((el) => {
        const label = controlLabel(el);
        return patterns.some((p) => p.test(label));
      }) || null
    );
  }

  // Click el, or tell the user which Gmail control went missing. Most actions
  // drive a label-matched control; when Gmail renames one, the old behavior was
  // an eaten keystroke and total silence — and a user report is the only way we
  // ever find out. An action the user explicitly invoked must never fail
  // silently.
  function clickOr(el, what) {
    if (realClick(el)) return true;
    // A failed action must not leave auto-advance armed: a later manual return
    // to the list would otherwise jump into another conversation.
    if (InboxKeys.listnav && InboxKeys.listnav.disarmAdvance) InboxKeys.listnav.disarmAdvance();
    if (InboxKeys.toast) InboxKeys.toast(`Gmail control not found: ${what}`, { kind: "warn" });
    return false;
  }

  // ---- Reliable control resolution ----------------------------------------
  // Every toolbar action the palette or a hotkey runs goes through here. A Gmail
  // control can be missing on the first look for three reasons, each seen live:
  // its icon is unlabeled until hovered (primeToolbarLabels), the label lands a
  // beat after the hover, or the action isn't on the toolbar at all and lives in
  // the toolbar's "More" overflow menu (Mute, Add star, Mark as unread, ...).
  // So: look once synchronously (no delay when the control is right there),
  // then prime every unlabeled button, keep polling ~1s, then try the More menu
  // when the caller names what to look for there, and only then toast.
  function clickControl(find, what, opts = {}) {
    let widened = false;
    waitFor(
      () => {
        const hit = find();
        if (hit || widened) return hit;
        widened = true;
        primeToolbarLabels();
        primeUnlabeledButtons();
        return find();
      },
      (el) => {
        realClick(el);
        if (opts.onClick) opts.onClick(el);
      },
      () => {
        if (opts.menu) return clickFromMoreMenu(opts.menu, what, opts.onClick);
        logMissingControl(what);
        if (opts.onMissing) return opts.onMissing();
        clickOr(null, what);
      },
      12,
      80
    );
    return true;
  }

  const MORE_MENU = [/^More email options$/i, /^More options$/i, /^More$/i];

  // The toolbar's overflow ("More") button. Toolbars only: a document-wide
  // "More" could be a per-message kebab or a link in the mail.
  function moreMenuButton() {
    for (const bar of Array.from(document.querySelectorAll(SEL.toolbars))) {
      const hit = visibleControls(bar).find((el) => MORE_MENU.some((p) => p.test(controlLabel(el))));
      if (hit) return hit;
    }
    return null;
  }

  // Open the toolbar's More menu and click the item matching `patterns`. Only a
  // menu that was NOT already showing counts (a stale menu could belong to
  // something else); if the item never shows, close the menu we opened rather
  // than leave it over the mail.
  function clickFromMoreMenu(patterns, what, onClick) {
    const fail = () => {
      logMissingControl(what);
      clickOr(null, what);
      return false;
    };
    const more = moreMenuButton();
    if (!more) return fail();
    const stale = new Set(showingMenus());
    hover(more);
    realClick(more);
    waitFor(
      () => {
        for (const menu of showingMenus()) {
          if (stale.has(menu)) continue;
          const item = Array.from(menu.querySelectorAll(SEL.menuItem))
            .filter(isVisible)
            .find((el) => patterns.some((p) => p.test(controlLabel(el))));
          if (item) return item;
        }
        return null;
      },
      (item) => {
        realClick(item);
        if (onClick) onClick(item);
      },
      () => {
        if (showingMenus().some((m) => !stale.has(m))) realClick(more);
        fail();
      },
      8,
      80
    );
    return true;
  }

  function attachmentPreviewDialog() {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [role="presentation"]')).filter(isShowing);
    return (
      dialogs.find((dialog) => {
        const label = controlLabel(dialog).toLowerCase();
        if (/\b(pdf|attachment|preview|open with|download|print|add to drive)\b/.test(label)) return true;
        return !!findControl([/^Open with/i, /^Download$/i, /^Print$/i, /^Add to Drive$/i], dialog);
      }) || null
    );
  }

  function hasAttachmentPreview() {
    return !!attachmentPreviewDialog();
  }

  function closeAttachmentPreview() {
    const dialog = attachmentPreviewDialog();
    if (!dialog) return false;
    const close =
      findControl([/^Close$/i, /^Back$/i, /^Done$/i], dialog) ||
      findControl([/^Close$/i, /^Back$/i, /^Done$/i]);
    if (close && realClick(close)) return true;
    history.back();
    return true;
  }

  function compose() {
    const btn = document.querySelector(SEL.composeButton);
    if (btn && isVisible(btn)) {
      realClick(btn);
      return true;
    }
    // Fallback: Gmail compose deep-link.
    location.href = `${basePath()}#inbox?compose=new`;
    return true;
  }

  // Click the first visible control matching one of the tooltip prefixes.
  // There is deliberately NO synthetic-keyboard fallback here: Gmail ignores
  // synthetic key events (isTrusted === false), so the old fallback "succeeded"
  // while doing nothing and masked real selector breakage. A missing control
  // now toasts so the failure is visible in the field.
  function action(tooltipPrefixes, what) {
    const prefixes = [].concat(tooltipPrefixes);
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return clickControl(
      () => {
        for (const p of prefixes) {
          const hit = queryTooltip(p)[0];
          if (hit) return hit;
        }
        return null;
      },
      what || prefixes[0],
      { menu: prefixes.map((p) => new RegExp("^" + esc(p), "i")) }
    );
  }

  function undo() {
    const btn = findControl([/^Undo$/i]);
    if (btn) return realClick(btn);
    if (InboxKeys.toast) InboxKeys.toast("Nothing to undo", { kind: "info" });
    return false;
  }

  // ---- Undo send -------------------------------------------------------------
  // The Undo link of Gmail's "Message sent" snackbar, or null once the undo
  // window has closed. The id is the fast path; the fallback is any visible
  // Undo control outside a toolbar whose snackbar says the message was sent,
  // so the Undo of an archive or a delete never counts.
  // True when el sits in a snackbar that is about a SEND. Gmail reuses
  // span#link_undo for other snackbars ("Draft discarded. Undo" verified live
  // Nov 2026), so the id alone never proves it is an undo send.
  function inSendSnackbar(el) {
    for (let box = el && el.parentElement, i = 0; box && i < 5; box = box.parentElement, i++) {
      const text = (box.textContent || "").trim().replace(/\s+/g, " ");
      if (SEL.sendSnackbarText.test(text)) return true;
    }
    return false;
  }

  // Fast path, cheap enough to poll: the visible span#link_undo of a send
  // snackbar. Its text is "Cancel" while Gmail says "Sending...", then "Undo".
  function sendUndoLink() {
    const el = document.querySelector(SEL.sendUndo);
    return el && isVisible(el) && /^(Undo|Cancel)$/i.test(controlLabel(el)) && inSendSnackbar(el) ? el : null;
  }

  function sendUndoControl() {
    const byId = sendUndoLink();
    if (byId) return byId;
    return (
      visibleControls(document).find((el) => {
        if (!/^Undo$/i.test(controlLabel(el)) || (el.closest && el.closest(SEL.toolbars))) return false;
        return inSendSnackbar(el);
      }) || null
    );
  }

  function undoSend() {
    const btn = sendUndoControl();
    if (btn) return realClick(btn);
    if (InboxKeys.toast) InboxKeys.toast("Nothing to unsend: the undo window has closed", { kind: "info" });
    return false;
  }

  // Gmail's "Send cancellation period" <select> on Settings > General: the
  // select whose options are exactly 5, 10, 20 and 30 seconds.
  const UNDO_SEND_CHOICES = [5, 10, 20, 30];
  function undoSendSelect() {
    return (
      Array.from(document.querySelectorAll("select")).find((sel) => {
        const nums = Array.from(sel.options || [])
          .map((o) => parseInt(o.value || o.textContent, 10))
          .sort((a, b) => a - b);
        return nums.length === UNDO_SEND_CHOICES.length && nums.every((n, i) => n === UNDO_SEND_CHOICES[i]);
      }) || null
    );
  }

  function undoSendSelectSeconds(sel) {
    const opt = sel && sel.options && sel.options[sel.selectedIndex];
    const n = opt ? parseInt(opt.value || opt.textContent, 10) : NaN;
    return UNDO_SEND_CHOICES.includes(n) ? n : null;
  }

  // Pick an option the way a person would: the native value setter, then input
  // and change so Gmail enables its Save Changes button.
  function setSelectSeconds(sel, seconds) {
    const opt = Array.from(sel.options).find((o) => parseInt(o.value || o.textContent, 10) === seconds);
    if (!opt) return false;
    if (typeof sel.focus === "function") sel.focus();
    const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
    if (desc && desc.set) desc.set.call(sel, opt.value);
    else sel.value = opt.value;
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  function settingsSaveButton() {
    return (
      Array.from(document.querySelectorAll('button, [role="button"]'))
        .filter(isVisible)
        .find((el) => SEL.settingsSave.test(controlLabel(el)) && !el.disabled && el.getAttribute("aria-disabled") !== "true") || null
    );
  }

  const STAR_PATTERNS = [/^Star$/i, /^Not starred$/i, /^Add star$/i, /^Remove star$/i, /^Starred$/i];
  function toggleStar(scope = document) {
    return clickControl(
      () => findControl(STAR_PATTERNS, scope) || (scope !== document ? findControl(STAR_PATTERNS) : null),
      "Star",
      { menu: [/^Add star$/i, /^Remove star$/i] }
    );
  }

  function attachFile() {
    const input = Array.from(document.querySelectorAll('input[type="file"]')).filter(isVisible)[0];
    if (input) return realClick(input);
    return realClick(findControl([/^Attach files?$/i, /^Attach$/i, /\bAttach files?\b/i]));
  }

  function discardDraft() {
    const body = composeBody();
    const surfaces = [
      body && body.closest('[role="dialog"], [role="listitem"], .M9, .AD, .nH'),
      ...Array.from(document.querySelectorAll('[role="dialog"], [role="listitem"], .M9, .AD, .nH')).filter(isVisible),
      document,
    ].filter(Boolean);
    let btn = null;
    for (const surface of surfaces) {
      btn =
        labeledButton([/^Discard draft$/i, /^Discard$/i, /^Delete draft$/i], surface) ||
        findControl([/^Discard draft$/i, /^Discard$/i, /^Delete draft$/i], surface) ||
        Array.from(
          surface.querySelectorAll('[aria-label*="Discard"], [data-tooltip*="Discard"], [title*="Discard"], [aria-label*="Delete draft"], [data-tooltip*="Delete draft"], [title*="Delete draft"]')
        ).filter(isVisible)[0] ||
        null;
      if (btn) break;
    }
    if (btn) return realClick(btn);
    if (InboxKeys.toast) InboxKeys.toast("No draft discard button found", { kind: "warn" });
    return false;
  }

  const READ_PATTERNS = [/^Mark as read$/i, /^Mark as unread$/i, /^Mark read$/i, /^Mark unread$/i];
  function markReadUnread() {
    return clickControl(() => findControl(READ_PATTERNS), "Mark as read/unread", { menu: READ_PATTERNS });
  }

  // Open Gmail's Snooze menu for the open conversation (or the selected rows).
  // `after`, when given, runs once the menu button was clicked: snoozeUntil
  // continues into the custom date/time dialog from there.
  function snooze(after) {
    return clickControl(() => findControl([/^Snooze\b/i, /^Remind me\b/i]), "Snooze", {
      menu: [/^Snooze\b/i],
      onClick: after ? () => after() : null,
    });
  }

  // ---- Snooze until / schedule send at a chosen time ------------------------
  // Both Gmail flows end in the same "Pick date & time" dialog, so a preset or a
  // typed time is entered there instead of matching Gmail's own (relative,
  // ever-shifting) quick picks. Strings use the format Gmail itself displays
  // ("Nov 14, 2026", "3:00 PM"); Gmail normalizes and validates on blur.
  const PICK_DATE_TIME = [/^Pick date\s*(&|and)\s*time\b/i, /^Select date and time\b/i];

  function showingMenuItem(patterns, scope) {
    const menus = scope ? [scope] : showingMenus();
    for (const menu of menus) {
      const item = Array.from(menu.querySelectorAll(SEL.menuItem))
        .filter(isVisible)
        .find((el) => patterns.some((p) => p.test(controlLabel(el))));
      if (item) return item;
    }
    return null;
  }

  function dateTimeDialog() {
    const input = Array.from(document.querySelectorAll(SEL.dateInput)).filter(isVisible)[0];
    if (!input) return null;
    const dialog = input.closest('[role="dialog"]');
    return dialog && dialog.querySelector(SEL.timeInput) ? dialog : null;
  }

  // Set a Gmail text input the way a person would leave it: focus, the native
  // value setter (so any framework value tracking sees a real change), input
  // and change events, then blur, which is when Gmail parses and validates.
  function setInputValue(input, value) {
    if (typeof input.focus === "function") input.focus();
    const proto = Object.getPrototypeOf(input);
    const desc = Object.getOwnPropertyDescriptor(proto, "value") || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (desc && desc.set) desc.set.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    if (typeof input.blur === "function") input.blur();
    input.dispatchEvent(new FocusEvent("blur", { bubbles: false }));
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  }

  function dialogButton(dialog, patterns) {
    return (
      Array.from(dialog.querySelectorAll('button, [role="button"]'))
        .filter(isVisible)
        .find((el) => patterns.some((p) => p.test(controlLabel(el)))) || null
    );
  }

  // Fill the shared dialog and confirm. Gmail's confirm button stays enabled
  // even for an invalid value, so check aria-invalid ourselves; on a rejected
  // value cancel the dialog and say so rather than leave it half filled.
  function fillDateTime(when, confirmPatterns, what) {
    const W = window.InboxKeys_WHEN;
    return waitFor(
      dateTimeDialog,
      (dialog) => {
        const date = dialog.querySelector(SEL.dateInput);
        const time = dialog.querySelector(SEL.timeInput);
        setInputValue(date, W.gmailDate(when));
        setInputValue(time, W.gmailTime(when));
        const invalid = () => date.getAttribute("aria-invalid") === "true" || time.getAttribute("aria-invalid") === "true";
        waitFor(
          () => (invalid() ? null : dialogButton(dialog, confirmPatterns)),
          (btn) => {
            realClick(btn);
            if (InboxKeys.toast) InboxKeys.toast(`${what} ${W.label(when)}`, { kind: "info" });
          },
          () => {
            const cancel = dialogButton(dialog, [/^Cancel$/i]);
            if (cancel) realClick(cancel);
            if (InboxKeys.listnav && InboxKeys.listnav.disarmAdvance) InboxKeys.listnav.disarmAdvance();
            if (InboxKeys.toast)
              InboxKeys.toast(invalid() ? `Gmail rejected ${W.label(when)}` : `Gmail control not found: ${what} (confirm)`, { kind: "warn" });
          },
          4,
          80
        );
      },
      () => clickOr(null, `${what} (date & time)`),
      12,
      80
    );
  }

  // Called right after the Snooze menu button was clicked.
  function snoozeUntil(when, what) {
    return waitFor(
      () => {
        const menu = Array.from(document.querySelectorAll(SEL.snoozeMenu)).filter(isShowing)[0];
        return showingMenuItem(PICK_DATE_TIME, menu || null);
      },
      (item) => {
        realClick(item);
        fillDateTime(when, [/^Save$/i, /^Snooze$/i], what || "Snoozed until");
      },
      () => {
        logMissingControl("Snooze (Pick date & time)");
        clickOr(null, "Snooze (Pick date & time)");
      },
      12,
      80
    );
  }

  // The draft that owns the focused editor, as the nearest ancestor that also
  // holds its own "More send options" button (works for the docked compose,
  // a full-screen compose and an inline reply). Null when no draft is open.
  function composeScope() {
    const body = composeBody();
    if (!body) return null;
    for (let el = body.parentElement; el && el !== document.body; el = el.parentElement) {
      if (el.querySelector(SEL.sendOptions)) return el;
    }
    return null;
  }

  // Schedule `draft` (from composeScope) for `when`; when is null → just open
  // Gmail's own Schedule send dialog. With no recipient Gmail shows its own
  // "Please specify at least one recipient" alert instead; we leave that to it.
  function scheduleSendAt(draft, when) {
    if (!draft || !draft.isConnected) {
      if (InboxKeys.toast) InboxKeys.toast("The draft closed. Open it and try again", { kind: "warn" });
      return false;
    }
    const caret = Array.from(draft.querySelectorAll(SEL.sendOptions)).filter(isVisible)[0];
    const stale = new Set(showingMenus()); // before the click: only a menu it opens counts
    if (!clickOr(caret, "More send options")) return false;
    waitFor(
      () => {
        for (const menu of showingMenus()) {
          if (stale.has(menu)) continue;
          const item = showingMenuItem([/^Schedule send$/i], menu);
          if (item) return item;
        }
        return null;
      },
      (item) => {
        realClick(item);
        if (!when) return;
        waitFor(
          () => {
            if (Array.from(document.querySelectorAll('[role="alertdialog"]')).some(isShowing)) return "alert";
            const dialog = Array.from(document.querySelectorAll(SEL.scheduleDialog)).filter(isShowing)[0];
            return dialog ? showingMenuItem(PICK_DATE_TIME, dialog) : null;
          },
          (pick) => {
            if (pick === "alert") return; // Gmail is asking for a recipient
            realClick(pick);
            fillDateTime(when, [/^Schedule send$/i], "Scheduled for");
          },
          () => clickOr(null, "Schedule send (Pick date & time)"),
          12,
          80
        );
      },
      () => {
        if (showingMenus().some((m) => !stale.has(m))) realClick(caret);
        clickOr(null, "Schedule send");
      },
      10,
      80
    );
    return true;
  }

  function markNotDone() {
    const patterns = [/^Move to inbox$/i, /^Mark not done$/i, /^Not done$/i];
    return clickControl(() => findControl(patterns), "Move to inbox", { menu: patterns });
  }

  function mute() {
    return clickControl(() => findControl([/^Mute$/i]), "Mute", { menu: [/^Mute$/i] });
  }

  // ---- Unsubscribe (Cmd+U) -------------------------------------------------
  // Drives Gmail's OWN unsubscribe flow: the "Unsubscribe" control Gmail puts in
  // a bulk sender's message header (built from the List-Unsubscribe header),
  // then the confirm button of the dialog it opens. Gmail sends the request
  // itself (one-click POST or mailto), so no server and no permission.
  //
  // Never a link inside a message body: a newsletter's footer "Unsubscribe" is
  // the sender's own web page, and realClicking it would navigate somewhere
  // unvetted. Never a control inside an open dialog either (that is the confirm
  // step, handled separately).
  const UNSUBSCRIBE_LABEL = /^Unsubscribe\b/i;
  const UNSUBSCRIBE_CONFIRM = [/^Unsubscribe$/i, /^Go to website$/i, /^OK$/i, /^Confirm$/i];
  const DIALOGS = '[role="dialog"], [role="alertdialog"]';

  function unsubscribeControls(scope = document) {
    // Gmail's own control first (verified live Nov 2026: span.Ca[role=link],
    // text "Unsubscribe", no aria-label, right after the sender name in the
    // card header, not hover-gated); then any labeled control outside the
    // message body, so a Gmail redesign degrades to a wider search, never to
    // the body link. Hidden list-row snippets also say "unsubscribe"; the
    // visibility filter and the row exclusion keep them out.
    const own = Array.from(scope.querySelectorAll(SEL.unsubscribe)).filter(
      (el) => isVisible(el) && UNSUBSCRIBE_LABEL.test(controlLabel(el)) && !el.closest(SEL.messageBody)
    );
    if (own.length) return own;
    const hits = visibleControls(scope).filter(
      (el) =>
        UNSUBSCRIBE_LABEL.test(controlLabel(el)) &&
        !el.closest(SEL.messageBody) &&
        !el.closest(SEL.composeBody) &&
        !el.closest(SEL.listRow) &&
        !el.closest(DIALOGS)
    );
    // A wrapper can inherit the label of the control inside it (textContent);
    // keep the innermost match so the click lands on the real control.
    return hits.filter((el) => !hits.some((o) => o !== el && el.contains(o)));
  }

  // The focused message's control first, then the latest one in the thread
  // (Gmail shows the link on each bulk message; they all unsubscribe the same
  // sender, and the latest is the one the user is reading).
  function findUnsubscribe(card) {
    if (card && card !== document && card.isConnected) {
      const own = unsubscribeControls(card);
      if (own.length) return own[0];
    }
    const all = unsubscribeControls(document);
    return all.length ? all[all.length - 1] : null;
  }

  function hasUnsubscribe(card) {
    return !!findUnsubscribe(card);
  }

  function showingDialogs() {
    return Array.from(document.querySelectorAll(DIALOGS)).filter(isShowing);
  }

  // opts.onDone(ok) runs once the flow ends: true after the confirm click,
  // false when the control or the dialog was missing.
  function unsubscribe(card, opts = {}) {
    const done = typeof opts.onDone === "function" ? opts.onDone : () => {};
    const btn = findUnsubscribe(card);
    if (!btn) {
      if (InboxKeys.toast) InboxKeys.toast("No unsubscribe option from Gmail for this sender", { kind: "warn" });
      done(false);
      return false;
    }
    // A dialog already on screen is not the one this click opens.
    const stale = new Set(showingDialogs());
    realClick(btn);
    waitFor(
      () => {
        for (const dialog of showingDialogs()) {
          if (stale.has(dialog)) continue;
          for (const p of UNSUBSCRIBE_CONFIRM) {
            const hit = Array.from(dialog.querySelectorAll('button, [role="button"]'))
              .filter(isVisible)
              .find((el) => p.test(controlLabel(el)));
            if (hit) return hit;
          }
        }
        return null;
      },
      (confirm) => {
        const label = controlLabel(confirm);
        realClick(confirm);
        if (InboxKeys.toast) {
          InboxKeys.toast(/website/i.test(label) ? "Opened the sender's unsubscribe page" : "Unsubscribed", { kind: "info" });
        }
        done(true);
      },
      () => {
        clickOr(null, "Unsubscribe (confirm dialog)");
        done(false);
      },
      16,
      80
    );
    return true;
  }

  // ---- Open link or attachment (Cmd+O) ------------------------------------
  // The old behavior clicked the FIRST visible anchor in the message, which in
  // a typical business email is a signature link (SharePoint, website, maps…)
  // rather than the attachment or body link the user meant. Now candidates are
  // extracted and ranked; one unambiguous target opens directly, anything else
  // opens a picker (palette.choose) so the user says which.

  // Unwrap known tracking/redirect wrappers for display and dedupe ONLY — the
  // original anchor is always what gets clicked.
  function destinationUrl(href) {
    try {
      const u = new URL(href, location.href);
      // Only Google's actual redirect host — docs.google.com/url etc. are real
      // destinations, not wrappers.
      if ((u.hostname === "www.google.com" || u.hostname === "google.com") && u.pathname === "/url") {
        const q = u.searchParams.get("q") || u.searchParams.get("url");
        if (q) {
          // Normalize through URL so a wrapped and a direct copy of the same
          // destination dedupe (e.g. trailing-slash variants).
          try {
            return new URL(q).href;
          } catch (e2) {
            return q;
          }
        }
      }
      return u.href;
    } catch (e) {
      return href || "";
    }
  }

  function displayUrl(href) {
    try {
      const u = new URL(destinationUrl(href));
      const path = u.pathname !== "/" ? u.pathname : "";
      const s = u.hostname.replace(/^www\./, "") + path;
      return s.length > 42 ? s.slice(0, 41) + "…" : s;
    } catch (e) {
      return href || "";
    }
  }

  function linkLabel(a) {
    const text = (a.textContent || "").trim().replace(/\s+/g, " ");
    if (text) return text.length > 60 ? text.slice(0, 59) + "…" : text;
    const img = a.querySelector("img[alt]");
    const alt = img && (img.getAttribute("alt") || "").trim();
    if (alt) return alt;
    return displayUrl(a.getAttribute("href"));
  }

  function attachmentLabel(chip) {
    const name = chip.querySelector(SEL.attachmentName);
    if (name && name.textContent.trim()) return name.textContent.trim();
    // download_url is "mimetype:filename:url"
    const parts = (chip.getAttribute("download_url") || "").split(":");
    if (parts.length >= 3 && parts[1]) return parts[1];
    return controlLabel(chip) || "Attachment";
  }

  // Rank order doubles as picker group order. Attachments and body links are
  // "strong" (plausibly what the user meant); signature and quoted links are
  // "weak" (boilerplate that should never win by DOM position).
  const OPEN_RANK = { attachment: 0, link: 1, signature: 2, quoted: 3 };
  const OPEN_GROUP = { attachment: "Attachments", link: "Links", signature: "Signature links", quoted: "Quoted links" };

  function extractOpenCandidates(scope) {
    const root = scope && scope !== document ? scope : firstVisible(SEL.main) || document;
    const out = [];

    // Attachment chips (each opens Gmail's previewer via realClick). The two
    // chip selectors can match nested elements of the same chip — keep one.
    // Click the chip's anchor when it has one: realClick dispatches ON its
    // element with no hit-testing, and Gmail's open handler lives on the
    // anchor that fills the chip, not on the aZo wrapper.
    for (const chip of Array.from(root.querySelectorAll(SEL.attachmentChip)).filter(isVisible)) {
      const target = chip.matches("a[href]") ? chip : chip.querySelector("a[href]") || chip;
      if (out.some((c) => c.element.contains(target) || target.contains(c.element))) continue;
      out.push({ element: target, kind: "attachment", label: attachmentLabel(chip), detail: "" });
    }

    // Structural fallback if Gmail renames the chip classes: per-attachment
    // labeled controls ("Download attachment …", "Preview attachment …").
    // Never toolbar controls — "Download all attachments" in a [gh] toolbar
    // must not masquerade as a file when chips are simply absent.
    if (!out.length) {
      for (const el of Array.from(root.querySelectorAll('[role="button"], [role="link"]')).filter(isVisible)) {
        if (el.closest(SEL.toolbars)) continue;
        const label = controlLabel(el);
        if (!/\battachment\b/i.test(label)) continue;
        if (out.some((c) => c.element.contains(el) || el.contains(c.element))) continue;
        out.push({ element: el, kind: "attachment", label, detail: "" });
      }
    }

    // Links, scoped to message bodies when present so Gmail chrome never leaks in.
    const bodies = Array.from(root.querySelectorAll(SEL.messageBody)).filter(isVisible);
    const links = [];
    for (const body of bodies.length ? bodies : [root]) {
      for (const a of Array.from(body.querySelectorAll("a[href]")).filter(isVisible)) {
        const href = a.getAttribute("href") || "";
        if (!href || href === "#" || /^(mailto|tel|javascript):/i.test(href)) continue;
        if (a.closest(SEL.attachmentChip)) continue; // already covered as an attachment
        const kind = a.closest(SEL.signature) ? "signature" : a.closest(SEL.quotedText) ? "quoted" : "link";
        links.push({ element: a, kind, label: linkLabel(a), detail: displayUrl(href), dest: destinationUrl(href), order: links.length });
      }
    }

    // Same destination in body and signature/quote → keep the best-ranked one.
    links.sort((x, y) => OPEN_RANK[x.kind] - OPEN_RANK[y.kind] || x.order - y.order);
    const seen = new Set();
    for (const l of links) {
      if (seen.has(l.dest)) continue;
      seen.add(l.dest);
      out.push({ element: l.element, kind: l.kind, label: l.label, detail: l.detail });
    }
    return out;
  }

  function openLinkOrAttachment(scope = document) {
    const candidates = extractOpenCandidates(scope);
    if (!candidates.length) {
      if (InboxKeys.toast) InboxKeys.toast("No link or attachment found", { kind: "warn" });
      return false;
    }
    const strong = candidates.filter((c) => c.kind === "attachment" || c.kind === "link");
    // One candidate, or one strong candidate above the boilerplate: just open it.
    if (candidates.length === 1) return realClick(candidates[0].element);
    if (strong.length === 1) return realClick(strong[0].element);
    if (InboxKeys.palette && InboxKeys.palette.choose) {
      InboxKeys.palette.choose({
        placeholder: "Filter links and attachments…",
        prompt: "Open",
        items: candidates.map((c) => ({
          id: "open-candidate",
          title: c.label,
          group: OPEN_GROUP[c.kind],
          hint: c.detail,
          searchText: c.detail + " " + c.kind,
          run: () => realClick(c.element),
        })),
      });
      return true;
    }
    return realClick((strong[0] || candidates[0]).element);
  }

  function openLabelMenu() {
    const patterns = [/^Label$/i, /^Labels$/i, /^Label as$/i];
    return clickControl(() => findControl(patterns), "Label menu", { menu: patterns });
  }

  function removeLabel() {
    return clickControl(() => findControl([/^Remove label$/i, /^Remove$/i]), "Remove label", { menu: [/^Remove label$/i] });
  }

  function removeAllLabels() {
    return clickControl(() => findControl([/^Remove all labels$/i]), "Remove all labels", { menu: [/^Remove all labels$/i] });
  }

  function openMoveMenu() {
    const patterns = [/^Move$/i, /^Move to$/i];
    return clickControl(() => findControl(patterns), "Move menu", { menu: patterns });
  }

  // Read the signed-in account email from the top-right account button.
  function currentEmail() {
    const a = document.querySelector('a[aria-label^="Google Account"], a[aria-label*="Google Account:"]');
    if (a) {
      const m = a.getAttribute("aria-label").match(/\(([^)]+@[^)]+)\)/);
      if (m) return m[1];
    }
    const t = document.querySelector('[data-hovercard-id*="@"]');
    if (t) return t.getAttribute("data-hovercard-id");
    return null;
  }

  // ---- Copy email link -------------------------------------------------
  // A link that opens one conversation for the RIGHT account anywhere:
  //   https://mail.google.com/mail/?authuser=<email>#all/<legacy hex id>
  // authuser picks the account by address, so the link survives a different
  // /u/N order on another computer (verified live Dec 2026: it lands on
  // /mail/u/N/#all/<id> with the conversation open). /mail/u/<email>/ does NOT
  // work (Gmail shows "Temporary Error"). #all reaches the thread whatever its
  // labels are, so archiving it later doesn't break the link.
  const GMAIL_ORIGIN = "https://mail.google.com";

  function hexFromPermId(v) {
    const m = String(v || "").match(/thread-f:(\d+)/);
    if (!m || typeof BigInt !== "function") return null;
    try {
      return BigInt(m[1]).toString(16);
    } catch (_) {
      return null;
    }
  }

  // The conversation id in a scope (a list row or the open thread's heading):
  // the legacy hex id, else the decimal perm id converted to hex.
  function threadIdIn(scope) {
    if (!scope || typeof scope.querySelector !== "function") return null;
    const self = (sel) => (scope.matches && scope.matches(sel) ? scope : scope.querySelector(sel));
    const legacy = self(SEL.legacyThreadId);
    const hex = legacy && String(legacy.getAttribute("data-legacy-thread-id") || "").trim();
    if (hex && /^[0-9a-f]{8,}$/i.test(hex)) return hex.toLowerCase();
    const perm = self(SEL.permThreadId);
    if (!perm) return null;
    return hexFromPermId(perm.getAttribute("data-thread-id") || perm.getAttribute("data-thread-perm-id"));
  }

  // { id, subject } of the open conversation. Falls back to the hash's own
  // thread token, which Gmail also accepts after #all/.
  function openThreadRef() {
    const h = firstVisible(SEL.threadSubject, document.querySelector(SEL.main) || document) || document.querySelector(SEL.threadSubject);
    const id = threadIdIn(h);
    const subject = h ? (h.textContent || "").trim() : "";
    if (id) return { id, subject };
    const seg = InboxKeys.hashutil.route(location.hash).split("/").pop();
    return seg && InboxKeys.hashutil && InboxKeys.hashutil.hashIsThread(location.hash) ? { id: seg, subject } : null;
  }

  // The open conversation's own id (the one its list row carries), or null.
  function openThreadId() {
    const main = document.querySelector(SEL.main) || document;
    return threadIdIn(firstVisible(SEL.threadSubject, main) || document.querySelector(SEL.threadSubject));
  }

  function rowRef(row) {
    const id = threadIdIn(row);
    if (!id) return null;
    const s = row.querySelector(".bog");
    return { id, subject: s ? (s.textContent || "").trim() : "" };
  }

  // The account part: authuser=<email> when we know the address, else the
  // current /u/N (still right on this computer).
  function threadUrl(id, email) {
    const tid = encodeURIComponent(id);
    if (email && /^[^\s@]+@[^\s@]+$/.test(email)) {
      return `${GMAIL_ORIGIN}/mail/?authuser=${encodeURIComponent(email)}#all/${tid}`;
    }
    const m = String(location.pathname || "").match(/\/mail\/u\/(\d+)/);
    return `${GMAIL_ORIGIN}/mail/u/${m ? m[1] : 0}/#all/${tid}`;
  }

  function writeClipboard(text) {
    const clip = typeof navigator !== "undefined" ? navigator.clipboard : null;
    if (clip && typeof clip.writeText === "function") {
      try {
        return Promise.resolve(clip.writeText(text)).then(() => true, () => false);
      } catch (_) {
        return Promise.resolve(false);
      }
    }
    return Promise.resolve(false);
  }

  // Copy the open conversation's link (thread view) or the given list row's.
  function copyThreadLink(row) {
    const ref = row ? rowRef(row) : openThreadRef();
    if (!ref) {
      InboxKeys.toast(row ? "Couldn't find this conversation's id" : "No conversation selected", { kind: "warn" });
      return Promise.resolve(null);
    }
    const url = threadUrl(ref.id, currentEmail());
    return writeClipboard(url).then((ok) => {
      if (!ok) {
        InboxKeys.toast("Couldn't copy the link", { kind: "warn" });
        return null;
      }
      const what = ref.subject ? `"${ref.subject.length > 50 ? ref.subject.slice(0, 49) + "…" : ref.subject}"` : "conversation";
      InboxKeys.toast(`Link to ${what} copied`);
      return url;
    });
  }

  // ---- Senders and search ----------------------------------------------

  function personOf(el) {
    if (!el) return null;
    const email = (el.getAttribute("email") || "").trim();
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) return null;
    return { email, name: (el.getAttribute("name") || el.textContent || "").trim() || email };
  }

  // The sender of a list row: the first participant chip that isn't you (a
  // "me, Bob (3)" row lists you first). Falls back to the first chip, so a row
  // where you are the only participant still resolves.
  function senderOfRow(row) {
    if (!row) return null;
    const me = (currentEmail() || "").toLowerCase();
    const people = Array.from(row.querySelectorAll(SEL.personEmail)).map(personOf).filter(Boolean);
    return people.find((p) => p.email.toLowerCase() !== me) || people[0] || null;
  }

  // The sender of a message card (the header's .gD chip), else any address chip
  // in its header. With no card, the LAST expanded card of the open thread.
  function senderOfCard(card) {
    const scope = card && card.nodeType === 1 ? card : null;
    const cards = scope ? [scope] : threadCards().slice().reverse();
    for (const c of cards) {
      const hit = personOf(c.querySelector(SEL.cardSender)) || personOf(c.querySelector(SEL.cardHeader + " " + SEL.personEmail));
      if (hit) return hit;
    }
    return scope ? null : personOf(document.querySelector('[role="main"] ' + SEL.cardSender));
  }

  function domainOf(email) {
    const m = String(email || "").match(/@([^@\s]+)$/);
    return m ? m[1].toLowerCase() : null;
  }

  // Run a Gmail search through its own hash router (#search/<query>).
  function search(query) {
    setHash("search/" + encodeURIComponent(query));
    return true;
  }

  // The left-nav labels: [{ name, hash }], read from the nav links' hrefs so the
  // name is the real label path ("Clients/Acme"), not a truncated display text.
  function navLabels() {
    const out = [];
    const seen = new Set();
    for (const a of document.querySelectorAll(SEL.navLabel)) {
      const m = (a.getAttribute("href") || "").match(/#label\/([^/?]+)/);
      if (!m) continue;
      let name;
      try {
        name = decodeURIComponent(m[1].replace(/\+/g, " "));
      } catch {
        name = m[1];
      }
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push({ name, hash: "label/" + m[1] });
    }
    return out;
  }

  // People visible on screen (list rows and open message headers), deduped by
  // address, excluding you: the "jump to a contact" rows in Cmd+K.
  function visiblePeople(limit = 40) {
    const me = (currentEmail() || "").toLowerCase();
    const out = [];
    const seen = new Set();
    const sel = SEL.listRow + " " + SEL.personEmail + ", [role=\"main\"] " + SEL.cardSender;
    for (const el of document.querySelectorAll(sel)) {
      const p = personOf(el);
      if (!p) continue;
      const key = p.email.toLowerCase();
      if (key === me || seen.has(key)) continue;
      seen.add(key);
      out.push(p);
      if (out.length >= limit) break;
    }
    return out;
  }

  // The active compose editor body (contenteditable).
  // Textboxes that LOOK like a compose editor but are Gemini/assistant prompts
  // (the "Describe your message" box under an open reply, "Help me write", the
  // "Ask Gmail" prompt). Never treat one as the message body.
  const ASSISTANT_TEXTBOX = /describe your message|help me write|ask gmail/i;
  function isAssistantTextbox(el) {
    const label = [
      el.getAttribute("aria-label"),
      el.getAttribute("aria-placeholder"),
      el.getAttribute("data-placeholder"),
      el.getAttribute("placeholder"),
    ]
      .filter(Boolean)
      .join(" ");
    return ASSISTANT_TEXTBOX.test(label);
  }

  // Every visible compose editor in scope, real ones first. Gmail's own editors
  // carry explicit markers (aria-label "Message Body" / g_editable); the bare
  // [contenteditable][role=textbox] shape is only trusted when no marked editor
  // exists, and assistant prompts are excluded outright.
  function composeEditors(scope = document) {
    const all = Array.from(scope.querySelectorAll(SEL.composeBody))
      .filter(isVisible)
      .filter((el) => !isAssistantTextbox(el));
    const marked = all.filter((el) => el.matches(SEL.composeBodyMarked));
    return marked.length ? marked : all;
  }

  // The compose editor that matters right now: the one that OWNS focus, else
  // the last real editor in scope (the newest open reply / compose).
  //
  // This used to be "the last visible SEL.composeBody match". Gemini's
  // "Describe your message" box renders UNDER an open reply, matches the
  // structural [contenteditable][role=textbox] shape, and sits AFTER the real
  // editor in the DOM — so it was returned as the compose body. Focus was in
  // the real "Message Body", the returned body did not contain it, so
  // hasOpenThreadReply() came back false, Escape fell through to nothing and
  // the reply stayed open: the reported "Escape gets stuck in a thread" bug
  // (verified live, Sep 2026). Preferring the focused editor and the marked
  // selectors fixes it and keeps every other composeBody() caller (exitReply,
  // discardDraft, the forward draft guard, Cmd+U attach) on the real editor.
  function composeBody(scope = document) {
    const editors = composeEditors(scope);
    const active = document.activeElement;
    const focused = active ? editors.find((el) => el === active || el.contains(active)) : null;
    return focused || editors[editors.length - 1] || null;
  }

  // The message window (docked, minimized or full screen) an element is in. It
  // is a dialog with a subject field; a reply inside the conversation is no
  // dialog, and a docked Chat box has no subject.
  function composeWindowOf(el) {
    const d = el && el.closest('[role="dialog"]');
    return d && d.querySelector('input[name="subjectbox"]') ? d : null;
  }

  function threadReplyBody() {
    if (!inThread()) return null;
    const body = composeBody();
    return composeWindowOf(body) ? null : body;
  }

  function hasOpenThreadReply() {
    const body = threadReplyBody();
    const active = document.activeElement;
    return !!(body && active && (active === body || body.contains(active)));
  }

  function composeText(body) {
    return String((body && (body.innerText || body.textContent)) || "")
      .replace(/\u200b/g, "")
      .trim();
  }

  function isComposeEmpty(body) {
    const text = composeText(body);
    return !text || /^Press\s+\/\s+to write/i.test(text);
  }

  // The recipient field text for the active compose, best-effort.
  function composeRecipients() {
    const chips = Array.from(
      document.querySelectorAll('[email], input[name="to"], textarea[name="to"]')
    )
      .filter(isVisible)
      .map((el) => el.getAttribute("email") || el.value)
      .filter(Boolean);
    return Array.from(new Set(chips)).join(", ");
  }

  function composeSubject() {
    const s = Array.from(document.querySelectorAll('input[name="subjectbox"]')).filter(isVisible)[0];
    return s ? s.value : "";
  }

  // Go back from an open thread to the list. Click a visible Back button if
  // Gmail renders one; otherwise drive Gmail's own hash router by stripping the
  // thread id off the hash (#inbox/<id> -> #inbox, #search/<q>/<id> -> #search/<q>).
  //
  // We deliberately do NOT fall back to a synthetic "u" key: Gmail ignores synthetic
  // keyboard events (isTrusted === false) for native navigation, so a fake "u"
  // silently does nothing. Hash routing is trusted and always works.
  function back() {
    // Going back is the user leaving on purpose: never auto-advance from it.
    if (InboxKeys.listnav && InboxKeys.listnav.disarmAdvance) InboxKeys.listnav.disarmAdvance();
    const parent = InboxKeys.hashutil.parentHash(location.hash || "");
    const sels = [
      '[aria-label^="Back to"]',
      '[data-tooltip^="Back to"]',
      'div[role="button"][aria-label^="Back"]',
    ];
    for (const sel of sels) {
      const el = Array.from(document.querySelectorAll(sel)).filter(isVisible)[0];
      if (el) {
        realClick(el);
        location.hash = parent;
        return true;
      }
    }
    location.hash = parent;
    return true;
  }

  // ---- Open-thread actions (thread view) --------------------------------
  // These click real Gmail controls (Gmail ignores synthetic keystrokes, so
  // pressing a fake "r"/"j" does nothing — we drive the buttons instead).

  function amsButton(re, scope = document) {
    return (
      Array.from(scope.querySelectorAll(".ams"))
        .filter(isVisible)
        .find((b) => re.test((b.textContent || "").trim())) || null
    );
  }

  // Start a reply on the open thread: the inline "Reply" link, else the
  // per-message reply arrow icon. Only the document-wide lookup toasts on
  // failure: a card-scoped miss is normal (callers fall through to document).
  function replyToThread(scope = document) {
    const opened = realClick(
      amsButton(/^reply$/i, scope) ||
        labeledButton([/^Reply(?!\s+(all|to all))\b/i], scope) ||
        exactButton("Reply", scope)
    );
    if (opened) focusReplyBodySoon();
    else if (scope === document && InboxKeys.toast) {
      InboxKeys.toast("Gmail control not found: Reply", { kind: "warn" });
    }
    return opened;
  }
  // The inline "Reply all" button Gmail renders at the BOTTOM of a multi-recipient
  // conversation (the `.ams` links, or a labeled/exact-labeled button).
  function inlineReplyAll(scope = document) {
    return (
      amsButton(/^reply all\b/i, scope) ||
      labeledButton([/^Reply all\b/i, /^Reply to all\b/i], scope) ||
      exactButton("Reply to all", scope)
    );
  }

  function replyAllToThread(scope = document) {
    // Reply-all clicks Gmail's inline "Reply all" button (verified live: it opens
    // the composer addressed to everyone in ONE click). When the thread is just you
    // and one other person Gmail offers no "Reply all" — a plain reply already goes
    // to that person — so we open that instead.
    //
    // We deliberately NEVER open the response-type caret menu. That menu popped up
    // over the compose box and fought with typing, and on a two-person thread there
    // is nothing to switch to anyway. Look in the focused card first, then fall back
    // to the whole thread: the inline controls live at the bottom of the
    // conversation, outside the message card listitem, so a card-only lookup
    // usually finds nothing (this was the silent-dead-Enter funkiness).
    const replyAll = inlineReplyAll(scope) || (scope !== document && inlineReplyAll(document));
    if (realClick(replyAll)) {
      focusReplyBodySoon();
      return true;
    }

    // No reply-all offered (two-person thread): the single reply IS the reply-all.
    return replyToThread(scope) || (scope !== document && replyToThread(document));
  }

  function focusReplyBodySoon() {
    waitFor(composeBody, (body) => {
      if (typeof body.focus === "function") body.focus();
      realClick(body);
    }, null, 10, 60);
  }

  // Poll for an element Gmail renders lazily; run onFound when it appears, else
  // onGiveUp after the budget. The FIRST probe is synchronous, so when the DOM is
  // already in place the whole chain completes without timers (deterministic in
  // tests; resilient to slow renders in the wild).
  function waitFor(find, onFound, onGiveUp, tries = 16, interval = 80) {
    const el = find();
    if (el) return onFound(el);
    if (tries <= 0) return onGiveUp && onGiveUp();
    setTimeout(() => waitFor(find, onFound, onGiveUp, tries - 1, interval), interval);
  }

  // ---- Forward (f) ---------------------------------------------------------
  // Gmail's bottom inline "Forward" link forwards ONLY the LAST message of the
  // conversation, carrying only THAT message's attachments. The quoted text of
  // the whole thread rides along, so the draft LOOKS complete while attachments
  // on earlier messages are silently dropped — the reported "recipients didn't
  // get the files". Forward is therefore message-aware:
  //   • j/k cursor on an earlier card → forward THAT message via its own kebab
  //     menu (the only Gmail control with per-message identity);
  //   • attachments confined to the target, or absent from every inspectable
  //     card → the bottom inline Forward, exactly as before;
  //   • attachments known on OTHER messages, or collapsed cards whose chips we
  //     cannot see → a picker (palette.choose) listing every message with its
  //     attachment count, so the attachment-less one can never win silently.
  // The old labeledButton(/^Forward\b/) fallback is gone: it prefix-matched
  // "Forward all" and other strays document-wide. Never reintroduce it.

  // True once an open conversation shows its inline Reply / Reply all /
  // Forward controls (or a labeled Reply button), i.e. reply and forward can
  // act. listnav.openThen waits on this after opening a row.
  function threadComposeReady() {
    return !!(
      amsButton(/^(reply|reply all|forward)\b/i) ||
      labeledButton([/^Reply\b/i], document)
    );
  }

  function inlineForward(scope = document) {
    return amsButton(/^forward$/i, scope) || exactButton("Forward", scope);
  }

  function threadCards() {
    const main = firstVisible(SEL.main);
    if (!main) return [];
    return Array.from(main.querySelectorAll(SEL.card)).filter(
      (card) => isVisible(card) && card.querySelector(SEL.cardHeader)
    );
  }

  function isExpandedCard(card) {
    return Array.from(card.querySelectorAll(SEL.messageBody + ", [data-message-id]")).some(isVisible);
  }

  // Distinct visible attachment chips on one card. The two chip selectors can
  // match nested elements of the same chip — count each chip once.
  function cardAttachmentChips(card) {
    const kept = [];
    for (const chip of Array.from(card.querySelectorAll(SEL.attachmentChip)).filter(isVisible)) {
      if (kept.some((c) => c.contains(chip) || chip.contains(c))) continue;
      kept.push(chip);
    }
    return kept;
  }

  function cardTitle(card) {
    const header = card.querySelector(SEL.cardHeader);
    const text = ((header && header.textContent) || "").trim().replace(/\s+/g, " ");
    if (!text) return "Message";
    return text.length > 70 ? text.slice(0, 69) + "…" : text;
  }

  // The kebab in the card's own header. Scoped to the card, so the
  // conversation-toolbar "More email options" (which has NO per-message
  // Forward item) can never be confused with it.
  function cardMenuButton(card) {
    return (
      Array.from(card.querySelectorAll(SEL.messageMenuButton))
        .filter(isVisible)
        .filter((el) => !el.closest(SEL.toolbars))[0] || null
    );
  }

  // The EXACT "Forward" item of a showing menu. Exact, never a prefix match:
  // "Forward all" and "Forward as attachment" are different actions with
  // different attachment semantics. `excludeShowing` holds menus that were
  // ALREADY showing before we clicked the kebab (a stale menu under the
  // palette could belong to another card — its Forward would target the wrong
  // message). Gmail recycles hidden menu containers, so only menus that were
  // showing at snapshot time are excluded.
  function showingMenus() {
    return Array.from(document.querySelectorAll(SEL.menu)).filter(isShowing);
  }

  function menuForwardItem(excludeShowing) {
    for (const menu of showingMenus()) {
      if (excludeShowing && excludeShowing.has(menu)) continue;
      const item = Array.from(menu.querySelectorAll(SEL.menuItem))
        .filter(isVisible)
        .find((el) => controlLabel(el).toLowerCase() === "forward");
      if (item) return item;
    }
    return null;
  }

  function forwardFail(what) {
    if (InboxKeys.toast) InboxKeys.toast(`Gmail control not found: ${what}`, { kind: "warn" });
    return false;
  }

  // Forward one SPECIFIC message: expand it if collapsed, hover its header (the
  // kebab is hover-gated), open its kebab menu, click the exact "Forward" item.
  function forwardMessage(card) {
    // A card can detach while the picker is open (Gmail re-renders threads in
    // the background); clicking a detached node times out with misleading
    // toasts, so say what actually happened.
    if (!card || !card.isConnected) {
      if (InboxKeys.toast) InboxKeys.toast("The thread changed — press f again", { kind: "warn" });
      return false;
    }
    const openMenu = () => {
      hover(card.querySelector(SEL.cardHeader) || card);
      waitFor(
        () => cardMenuButton(card),
        (kebab) => {
          // Snapshot menus already showing: a stale menu (possibly another
          // card's) must never donate its Forward item to this message.
          const stale = new Set(showingMenus());
          hover(kebab);
          realClick(kebab);
          waitFor(
            () => menuForwardItem(stale),
            (item) => {
              realClick(item);
              focusReplyBodySoon();
            },
            () => {
              // Close a menu we actually opened; if none is showing, a second
              // kebab click would OPEN one over the thread — skip it then.
              if (showingMenus().some((m) => !stale.has(m))) realClick(kebab);
              forwardFail("Forward (message menu item)");
            },
            8,
            80
          );
        },
        () => forwardFail("Forward (message menu)"),
        8,
        80
      );
      return true;
    };
    if (isExpandedCard(card)) return openMenu();
    const header = card.querySelector(SEL.cardHeader);
    if (!header) return forwardFail("Forward (message)");
    realClick(header); // expand the collapsed message first
    waitFor(() => (isExpandedCard(card) ? card : null), openMenu, () => forwardFail("Forward (expand message)"), 12, 100);
    return true;
  }

  // Forward the last message: the bottom inline "Forward" is Gmail's own
  // control for exactly that; the card's kebab is the structural fallback.
  function forwardLastMessage(last) {
    const el = inlineForward(firstVisible(SEL.main) || document);
    if (el) {
      realClick(el);
      focusReplyBodySoon();
      return true;
    }
    return forwardMessage(last);
  }

  // A draft open INSIDE the conversation (blurred — a focused one classifies
  // as compose, so f types normally and never reaches here). Scoped to main:
  // a background standalone compose popup or a docked Chat box also matches
  // SEL.composeBody document-wide but does not remove the thread's Forward
  // controls, and must not block forwarding.
  function threadInlineDraft() {
    if (!inThread()) return null;
    const main = firstVisible(SEL.main);
    if (!main) return null;
    return composeBody(main);
  }

  function forwardThread(scope = document) {
    // With an inline draft open the bottom .ams links are gone from the DOM,
    // and the old document-wide scan clicked arbitrary "Forward…"-labeled
    // things. Refuse loudly instead of guessing.
    if (threadInlineDraft()) {
      if (InboxKeys.toast) InboxKeys.toast("Close the open draft first (Escape), then forward", { kind: "warn" });
      return false;
    }

    const cards = threadCards();
    if (!cards.length) return clickOr(inlineForward(), "Forward");

    const last = cards[cards.length - 1];
    const target = scope && scope !== document && cards.indexOf(scope) >= 0 ? scope : last;

    // Cursor parked on an EARLIER message: explicit — forward that one.
    if (target !== last) return forwardMessage(target);

    // Default target (the last message): only forward directly when we can SEE
    // that no other message carries attachments. A collapsed card hides its
    // chips, and a collapsed "N older messages" stack hides whole messages —
    // both count as "may have attachments".
    const infos = cards.map((card) => ({
      card,
      expanded: isExpandedCard(card),
      attachments: cardAttachmentChips(card).length,
    }));
    const hiddenStacks =
      InboxKeys.threadnav && InboxKeys.threadnav.hiddenMessageControls
        ? InboxKeys.threadnav.hiddenMessageControls()
        : [];
    const ambiguous =
      hiddenStacks.length > 0 || infos.some((i) => i.card !== last && (i.attachments > 0 || !i.expanded));
    if (!ambiguous) return forwardLastMessage(last);

    if (InboxKeys.palette && InboxKeys.palette.choose) {
      // Messages with known attachments first (newest first within each tier,
      // sort is stable) — so f, Enter forwards the message that has the files.
      const ranked = infos
        .slice()
        .reverse()
        .sort((x, y) => (y.attachments > 0 ? 1 : 0) - (x.attachments > 0 ? 1 : 0));
      const items = ranked.map(({ card, expanded, attachments }) => ({
        id: "forward-message",
        title: cardTitle(card),
        group: attachments > 0 ? "Messages with attachments" : "Messages",
        hint:
          attachments > 0
            ? `${attachments} attachment${attachments === 1 ? "" : "s"}`
            : expanded
              ? "no attachments"
              : "collapsed — attachments unknown",
        searchText: attachments > 0 ? "attachment" : "",
        run: () => (card === last ? forwardLastMessage(last) : forwardMessage(card)),
      }));
      // The collapsed stack hides whole messages: offer to reveal them, then
      // re-run forward so the picker reopens with every message listed. Each
      // expansion strictly grows the card list, so this cannot loop.
      for (const stack of hiddenStacks) {
        items.push({
          id: "forward-message",
          title: (stack.textContent || "").trim().replace(/\s+/g, " ") || "Hidden messages",
          group: "Messages",
          hint: "expand to inspect attachments",
          searchText: "hidden older messages expand",
          run: () => {
            const count = cards.length;
            realClick(stack);
            waitFor(
              () => (threadCards().length > count ? true : null),
              () => forwardThread(document),
              () => forwardFail("Forward (show hidden messages)"),
              12,
              100
            );
          },
        });
      }
      InboxKeys.palette.choose({
        placeholder: "Forward which message?",
        prompt: "Forward",
        items,
      });
      return true;
    }
    return forwardLastMessage(last);
  }

  // Older = next (further down the list), Newer = previous.
  // Each step also tells listnav, so the saved list position (Escape's return
  // spot and auto-advance's anchor) follows the conversation you're reading.
  function stepThread(label, what, dir) {
    return clickControl(() => exactButton(label), what, {
      onClick: (btn) => {
        if (btn.getAttribute("aria-disabled") !== "true" && InboxKeys.listnav && InboxKeys.listnav.stepReturn) {
          InboxKeys.listnav.stepReturn(dir);
        }
      },
    });
  }
  function nextThread() {
    return stepThread("Older", "Older (next conversation)", 1);
  }
  function prevThread() {
    return stepThread("Newer", "Newer (previous conversation)", -1);
  }

  // List pager: in a list view Gmail's "Older"/"Newer" toolbar buttons step to the
  // next/previous PAGE of results (the same controls page conversations in a thread).
  // Newer = previous page, Older = next page. The button is aria-disabled at the
  // first/last page, so realClick is a harmless no-op at the boundary.
  //
  // SEARCH RESULTS are the exception and caused the "doesn't work with a label or
  // search" report: a search view still renders the "Older"/"Newer" toolbar but
  // keeps it HIDDEN, and exposes its OWN visible pager labeled "Next results" /
  // "Previous results" instead (verified live: #search/<q> → #search/<q>/p2).
  // exactButton already filters by visibility, so it skips the hidden Older/Newer
  // and we fall through to the search labels. Labels and All Mail keep "Older"/
  // "Newer" visible, so they use the first match. Next = older/forward, Previous =
  // newer/back, matching the Older/Newer direction.
  function nextPage() {
    return realClick(exactButton("Older") || exactButton("Next results"));
  }
  function prevPage() {
    return realClick(exactButton("Newer") || exactButton("Previous results"));
  }

  // Archive the open thread via its toolbar icon (returns to the list).
  // Gmail leaves the thread toolbar unlabeled until it is hovered (see
  // primeToolbarLabels), and live in Chromium-based browsers (Dia, Nov 2026) a
  // single synchronous prime-then-lookup still missed: "Gmail control not
  // found: Archive" on the first e in a freshly opened thread. So: try the
  // toolbar prime, then the wider page prime, then keep polling briefly for the
  // label to land before giving up. The first probe is synchronous, so a
  // labeled toolbar still archives with no delay.
  function archiveThread() {
    return clickControl(() => exactButton("Archive"), "Archive");
  }

  // Console breadcrumb for a "control not found" report: what toolbars and
  // buttons Gmail actually drew, so the next fix doesn't have to guess.
  function logMissingControl(label) {
    try {
      const bars = Array.from(document.querySelectorAll(SEL.toolbars));
      const buttons = Array.from(document.querySelectorAll('[role="button"]')).filter(isVisible);
      console.warn(`[Keyline] Gmail control not found: ${label}`, {
        hash: location.hash,
        toolbars: bars.map((b) => ({
          gh: b.getAttribute("gh"),
          role: b.getAttribute("role"),
          visible: isVisible(b),
          buttons: b.querySelectorAll('[role="button"]').length,
        })),
        visibleButtons: buttons.length,
        unlabeledVisibleButtons: buttons.filter((b) => !b.hasAttribute("aria-label") && !b.hasAttribute("data-tooltip")).length,
        labels: buttons.map((b) => b.getAttribute("aria-label") || b.getAttribute("data-tooltip")).filter(Boolean).slice(0, 40),
      });
    } catch (_) {}
  }

  // Leave an open inline reply before Escape is allowed to navigate back from the
  // thread. Empty replies are discarded; non-empty replies are only blurred/saved.
  function exitReply() {
    const body = threadReplyBody();
    const surface = composeSurface(body);
    // The reply's own control: in its surface, else a labelled one elsewhere on
    // the page. Never one in a message window (a draft minimized below the
    // conversation has the same buttons, and Escape in the reply must not close
    // or discard that one), and never the mail's own content.
    const inReply = (patterns) => (surface && labeledButton(patterns, surface)) || null;
    const onPage = (label) =>
      Array.from(document.querySelectorAll(`[aria-label^="${label}"], [data-tooltip^="${label}"]`))
        .filter(isVisible)
        .find((el) => !composeWindowOf(el) && !el.closest(SEL.messageBody)) || null;
    if (body && isComposeEmpty(body)) {
      const discard = inReply([/^Discard draft/i, /^Discard$/i]) || onPage("Discard draft");
      if (discard) return realClick(discard);
    }
    const close = inReply([/^Save & close/i, /^Minimize/i]) || onPage("Save & close");
    if (close) return realClick(close);
    const pop = inReply([/^Pop out reply/i, /^Pop out/i]) || onPage("Pop out reply");
    if (pop) {
      const closers = () => Array.from(document.querySelectorAll('[aria-label="Save & close"], [data-tooltip="Save & close"]')).filter(isVisible);
      const others = new Set(closers()); // drafts already open in a window
      realClick(pop);
      setTimeout(() => {
        const c = closers().find((el) => !others.has(el));
        if (c) realClick(c);
      }, 160);
      return true;
    }
    const active = document.activeElement;
    if (active && active.isContentEditable) {
      active.blur();
      return true;
    }
    return false;
  }

  function composeSurface(body) {
    let el = body;
    while (el && el !== document.body) {
      if (
        labeledButton([/^Send\b/i, /^Discard draft/i, /^Discard$/i], el) ||
        el.getAttribute("role") === "dialog"
      ) {
        return el;
      }
      el = el.parentElement;
    }
    return body ? body.parentElement : null;
  }

  // Find the scrollable ancestor of the first visible thread row and pin it to
  // top or bottom. Falls back to scrolling [role="main"].
  function listScrollContainer() {
    const row = firstVisible(SEL.listRow) || firstVisible(SEL.threadList);
    let el = row;
    while (el && el !== document.body) {
      const style = getComputedStyle(el);
      const oy = style.overflowY;
      if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight) return el;
      el = el.parentElement;
    }
    return firstVisible(SEL.main);
  }

  function listScrollTop() {
    const el = listScrollContainer();
    if (el) el.scrollTop = 0;
  }

  function listScrollBottom() {
    const el = listScrollContainer();
    if (el) el.scrollTop = el.scrollHeight;
  }

  // The scrollable region that holds the OPEN CONVERSATION (a long single message
  // or the stack of message cards). Walk up from a rendered message to the nearest
  // scrollable ancestor (Gmail's is a div.Tm.aeJ), falling back to the visible
  // [role="main"]. Same pattern as listScrollContainer, kept separate because the
  // reading pane and the list pane are different scroll containers.
  function threadScrollContainer() {
    const msg = firstVisible(SEL.renderedMessage) || firstVisible(SEL.threadFallback);
    let el = msg;
    while (el && el !== document.body) {
      const style = getComputedStyle(el);
      const oy = style.overflowY;
      if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 1) return el;
      el = el.parentElement;
    }
    return firstVisible(SEL.main);
  }

  // Scroll the reading pane (dir: 1 down, -1 up) by a fraction of its height.
  // Arrow keys use the default step; PageUp/PageDown pass a larger frac. We scroll
  // the container ourselves rather than relying on native arrow-scroll, because the
  // reading pane usually isn't the focused element, so the browser wouldn't scroll it.
  function threadScrollBy(dir, frac = 0.15) {
    const el = threadScrollContainer();
    if (!el) return false;
    const step = Math.max(80, Math.round(el.clientHeight * frac)) * dir;
    if (typeof el.scrollBy === "function") el.scrollBy({ top: step, behavior: "auto" });
    else el.scrollTop += step; // environments without scrollBy (e.g. jsdom)
    return true;
  }

  // In-Gmail smoke probe over the selector registry: check every probe that
  // should exist on the CURRENT surface (list vs thread) and report what is
  // missing. Run from the palette ("Verify Gmail selectors") when a shortcut
  // stops working — the failing probe names exactly what Gmail changed,
  // without devtools archaeology. Conditional controls (the pager, hover-only
  // row buttons) are deliberately not probed: their absence is often
  // legitimate, and a smoke check that cries wolf gets ignored.
  const PROBES = [
    { name: "search input", sel: SEL.searchInput, requiredIn: "always" },
    { name: "main region", sel: SEL.main, requiredIn: "always" },
    { name: "compose button", sel: SEL.composeButton, requiredIn: "always" },
    { name: "list rows (tr.zA)", sel: SEL.listRow, requiredIn: "list" },
    { name: "thread list area", sel: SEL.threadList, requiredIn: "list" },
    { name: "row checkboxes", sel: SEL.listRow + " " + SEL.rowCheckbox, requiredIn: "list" },
    { name: "toolbar", sel: SEL.toolbars, requiredIn: "list" },
    { name: "rendered message", sel: SEL.renderedMessage, requiredIn: "thread" },
    { name: "message cards", sel: '[role="main"] ' + SEL.card, requiredIn: "thread" },
    { name: "card headers", sel: '[role="main"] ' + SEL.card + " " + SEL.cardHeader, requiredIn: "thread" },
    { name: "message bodies", sel: '[role="main"] ' + SEL.messageBody, requiredIn: "thread" },
    { name: "inline reply links (.ams)", sel: SEL.inlineActions, requiredIn: "thread" },
    { name: "row sender chips", sel: SEL.listRow + " " + SEL.personEmail, requiredIn: "list" },
    { name: "card sender", sel: '[role="main"] ' + SEL.cardSender, requiredIn: "thread" },
    { name: "nav label links", sel: SEL.navLabel, requiredIn: "always" },
  ];

  function verifySelectors() {
    const surface = inThread() ? "thread" : "list";
    const results = PROBES.map((p) => {
      const applies = p.requiredIn === "always" || p.requiredIn === surface;
      const count = Array.from(document.querySelectorAll(p.sel)).filter(isVisible).length;
      return { probe: p.name, selector: p.sel, requiredIn: p.requiredIn, applies, count, ok: !applies || count > 0 };
    });
    const failed = results.filter((r) => !r.ok);
    if (typeof console !== "undefined" && console.table) console.table(results);
    if (InboxKeys.toast) {
      if (failed.length) {
        InboxKeys.toast(
          `Selector check: ${failed.length} FAILED — ${failed.map((r) => r.probe).join(", ")} (details in console)`,
          { kind: "warn", timeout: 6000 }
        );
      } else {
        const checked = results.filter((r) => r.applies).length;
        InboxKeys.toast(`Selector check: all ${checked} probes OK on this ${surface} view`, { kind: "info" });
      }
    }
    return { surface, results, failed };
  }

  // Coarse "what am I looking at" classifier, in priority order. Drives the
  // hotkey context gate so bindings only fire where they make sense.
  function getContext() {
    // 1) Palette open.
    if (InboxKeys.palette && InboxKeys.palette.isOpen && InboxKeys.palette.isOpen()) return "paletteOpen";

    const active = document.activeElement;

    // 2) A modal dialog / menu is open (and not the compose surface itself).
    // isShowing (not isVisible) so a closed-but-lingering dialog — notably the
    // attachment projector, which stays sized but visibility:hidden/aria-hidden
    // after Escape — doesn't keep us stuck in modalOpen/attachmentPreview.
    const dialogs = Array.from(
      document.querySelectorAll('[role="dialog"], [role="menu"]')
    ).filter((d) => isShowing(d) && !(d.closest && d.closest(".inboxkeys-overlay"))); // our own palette is paletteOpen above, never a Gmail modal
    const body = composeBody();
    for (const d of dialogs) {
      // A message window is not a modal: an open one is handled below, and a
      // minimized one is only a bar at the bottom of the page. Its editor stays
      // in the DOM at 0x0 (verified live, Dec 2026), so look for the marker
      // itself, not for a visible editor.
      if (d.querySelector(SEL.composeBodyMarked) || (body && d.contains(body))) continue;
      if (inThread() && attachmentPreviewDialog() === d) return "attachmentPreview";
      return "modalOpen";
    }

    // 3) Compose: focused contenteditable message body, or a visible standalone
    // compose body. Inline replies inside a thread should stop capturing global
    // hotkeys once Escape blurs the editor.
    if (active && active.isContentEditable && active.closest('[aria-label="Message Body"], [g_editable="true"], [contenteditable="true"][role="textbox"]')) {
      return "compose";
    }
    if (body && (!inThread() || composeWindowOf(body))) return "compose";

    // 4) Thread view: in a thread AND a rendered message present. This must win
    // over stale Gmail search focus after submitting a search query. The
    // [data-message-id] probe is primary; if Gmail ever renames it, the
    // structural shape of an open conversation (a card header or message body
    // inside main) keeps thread detection alive. Both stay gated by inThread()
    // so a list never classifies as a thread (the long-bare-word query guard).
    if (inThread() && (firstVisible(SEL.renderedMessage) || firstVisible(SEL.threadFallback))) {
      return "threadView";
    }

    // 5) Inbox list: a visible thread row / thread-list area. Search results
    // render as a list while the search box can remain focused.
    if (firstVisible(SEL.listRow) || firstVisible(SEL.threadList)) {
      return "inboxList";
    }

    // 6) Search field focused and no active list/thread surface is available.
    if (active && active.matches && active.matches(SEL.searchInput)) {
      return "searchFocused";
    }

    return "unknown";
  }

  InboxKeys.gmail = {
    SEL,
    threadComposeReady,
    waitFor,
    firstVisible,
    verifySelectors,
    accountIndex,
    basePath,
    setHash,
    inThread,
    findByTooltip,
    clickByTooltip,
    exactButton,
    primeToolbarLabels,
    primeUnlabeledButtons,
    clickControl,
    clickFromMoreMenu,
    realClick,
    hover,
    isSynthesizingHover,
    compose,
    action,
    undo,
    undoSend,
    sendUndoControl,
    sendUndoLink,
    undoSendSelect,
    undoSendSelectSeconds,
    setSelectSeconds,
    settingsSaveButton,
    UNDO_SEND_CHOICES,
    toggleStar,
    attachFile,
    discardDraft,
    markReadUnread,
    snooze,
    snoozeUntil,
    scheduleSendAt,
    composeScope,
    markNotDone,
    mute,
    unsubscribe,
    hasUnsubscribe,
    waitFor,
    openLinkOrAttachment,
    extractOpenCandidates,
    openLabelMenu,
    removeLabel,
    removeAllLabels,
    openMoveMenu,
    currentEmail,
    threadIdIn,
    openThreadId,
    threadUrl,
    copyThreadLink,
    senderOfRow,
    senderOfCard,
    domainOf,
    search,
    navLabels,
    visiblePeople,
    composeBody,
    composeRecipients,
    composeSubject,
    hasOpenThreadReply,
    hasAttachmentPreview,
    closeAttachmentPreview,
    isVisible,
    back,
    replyToThread,
    replyAllToThread,
    forwardThread,
    forwardMessage,
    nextThread,
    prevThread,
    nextPage,
    prevPage,
    archiveThread,
    exitReply,
    listScrollContainer,
    listScrollTop,
    listScrollBottom,
    threadScrollContainer,
    threadScrollBy,
    getContext,
  };
})();
