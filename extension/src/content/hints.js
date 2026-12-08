// Link hints: press w (remappable) and every link, button, tab, checkbox and
// conversation row on screen gets a short letter label; typing a label clicks
// that control through gmail.realClick, the same full pointer gesture every
// other Keyline action uses. Holding Shift on the last letter opens a real link
// in a new tab instead. Esc (or any click, scroll or navigation) cancels;
// Backspace takes back a letter.
//
// Labels are prefix free, so a label fires the moment it is complete and no
// Enter is needed: one letter when few controls are on screen, two when there
// are more (the alphabet is home row first). Only controls that are inside the
// viewport, have a box, and are not covered by something else (a menu or a
// dialog on top) get a label. When a control sits inside another one (a span
// with role=link inside a button), only the outer one is labelled, except
// inside a conversation row or a message header, which hold their own
// controls (checkbox, star, reply, the message kebab) next to the row's open
// click.
//
// While hints are showing the engine (hotkeys.js) routes every key here first,
// before any shortcut, so a letter can never reach Gmail as a shortcut. Nothing
// is stored and no synthetic keystroke is ever sent.
window.InboxKeys = window.InboxKeys || {};

(function () {
  const ALPHABET = "sadfjklewcmpgh";
  const CLICKABLE = [
    "a[href]",
    "button",
    'input:not([type="hidden"])',
    "select",
    "textarea",
    '[contenteditable="true"]',
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
    '[role="option"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="treeitem"]',
    '[role="gridcell"][tabindex]',
    "tr.zA",
    ".gE",
  ].join(", ");
  // Candidates that hold other candidates: a list row (checkbox, star, sender
  // chip) and an expanded message header (reply, star, kebab, unsubscribe).
  const CONTAINER = "tr.zA, .gE";
  // Keyline's own transient overlays never get a label.
  const OWN = ".inboxkeys-hints, .inboxkeys-overlay, .inboxkeys-toast, .inboxkeys-cheatsheet";
  const MAX = 600;

  let root = null;
  let hints = [];
  let typed = "";

  // Prefix-free labels, shortest first: breadth-first over the alphabet, so
  // with n <= ALPHABET.length every label is one letter, and beyond that each
  // label is one or two letters (three past 196 controls) and no label is the
  // start of another.
  function labels(n) {
    if (n <= 0) return [];
    const out = [""];
    let offset = 0;
    while (out.length - offset < n || out.length === 1) {
      const head = out[offset++];
      for (const ch of ALPHABET) out.push(head + ch);
    }
    return out.slice(offset, offset + n);
  }

  function rectOf(el) {
    const r = el.getBoundingClientRect();
    return r && r.width > 0 && r.height > 0 ? r : null;
  }

  function inViewport(r) {
    const h = window.innerHeight || document.documentElement.clientHeight || 0;
    const w = window.innerWidth || document.documentElement.clientWidth || 0;
    return r.bottom > 0 && r.right > 0 && r.top < h && r.left < w;
  }

  function styleHidden(el) {
    if (typeof getComputedStyle !== "function") return false;
    const s = getComputedStyle(el);
    return !!s && (s.visibility === "hidden" || s.display === "none" || s.opacity === "0");
  }

  function disabled(el) {
    return el.disabled === true || el.getAttribute("aria-disabled") === "true";
  }

  // Something else drawn over the control's center (a menu, a dialog, the
  // palette scrim) means a click would not reach it. jsdom has no layout, so
  // without elementFromPoint every control counts as uncovered.
  function covered(el, r) {
    if (typeof document.elementFromPoint !== "function") return false;
    const x = Math.min(Math.max(r.left + r.width / 2, 0), (window.innerWidth || 1) - 1);
    const y = Math.min(Math.max(r.top + Math.min(r.height / 2, 10), 0), (window.innerHeight || 1) - 1);
    const hit = document.elementFromPoint(x, y);
    if (!hit) return false;
    return !(hit === el || el.contains(hit) || hit.contains(el));
  }

  // The controls a hint can point at, in document order.
  function targets(scope) {
    const all = Array.from((scope || document).querySelectorAll(CLICKABLE));
    const picked = [];
    const set = new Set();
    for (const el of all) {
      if (el.closest(OWN)) continue;
      if (el.closest('[aria-hidden="true"]')) continue;
      if (disabled(el)) continue;
      const r = rectOf(el);
      if (!r || !inViewport(r) || styleHidden(el) || covered(el, r)) continue;
      // Outer wins: skip a control nested in another labelled one, unless that
      // ancestor is a row or a message header (which hold real controls).
      let p = el.parentElement;
      let nested = false;
      while (p) {
        if (set.has(p) && !p.matches(CONTAINER)) { nested = true; break; }
        p = p.parentElement;
      }
      if (nested) continue;
      picked.push(el);
      set.add(el);
      if (picked.length >= MAX) break;
    }
    return picked;
  }

  // Where a control's label sits and what gets clicked. A conversation row is
  // opened through its subject, the same spot listnav.open clicks, and its
  // label sits there too, clear of the checkbox's and star's own labels.
  function aim(el) {
    if (el.matches("tr.zA")) {
      const subject = el.querySelector('.xS, .bog, span[data-thread-id], [role="link"]');
      if (subject && rectOf(subject)) return subject;
    }
    return el;
  }

  function isActive() {
    return !!root;
  }

  function onScrollOrResize() {
    stop();
  }
  function onPointer(e) {
    if (root && !root.contains(e.target)) stop();
  }

  function start() {
    stop();
    const els = targets(document);
    if (!els.length) {
      InboxKeys.toast("No links or buttons on screen");
      return false;
    }
    const names = labels(els.length);
    root = document.createElement("div");
    root.className = "inboxkeys-hints";
    root.setAttribute("aria-hidden", "true");
    hints = els.map((el, i) => {
      const r = aim(el).getBoundingClientRect();
      const tag = document.createElement("span");
      tag.className = "inboxkeys-hint";
      tag.style.left = Math.max(0, Math.round(r.left)) + "px";
      tag.style.top = Math.max(0, Math.round(r.top)) + "px";
      const done = document.createElement("span");
      done.className = "inboxkeys-hint-typed";
      const rest = document.createElement("span");
      rest.textContent = names[i].toUpperCase();
      tag.appendChild(done);
      tag.appendChild(rest);
      root.appendChild(tag);
      return { el, label: names[i], tag, done, rest };
    });
    typed = "";
    document.documentElement.appendChild(root);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("hashchange", onScrollOrResize);
    document.addEventListener("pointerdown", onPointer, true);
    return true;
  }

  function stop() {
    if (!root) return;
    root.remove();
    root = null;
    hints = [];
    typed = "";
    window.removeEventListener("scroll", onScrollOrResize, true);
    window.removeEventListener("resize", onScrollOrResize);
    window.removeEventListener("hashchange", onScrollOrResize);
    document.removeEventListener("pointerdown", onPointer, true);
  }

  function render() {
    for (const h of hints) {
      const match = h.label.startsWith(typed);
      h.tag.hidden = !match;
      if (!match) continue;
      h.done.textContent = typed.toUpperCase();
      h.rest.textContent = h.label.slice(typed.length).toUpperCase();
    }
  }

  function isTextField(el) {
    const tag = el.tagName;
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (el.isContentEditable || el.getAttribute("contenteditable") === "true") return true;
    if (tag !== "INPUT") return false;
    const type = String(el.getAttribute("type") || "text").toLowerCase();
    return !["button", "submit", "reset", "checkbox", "radio", "image", "file", "color", "range"].includes(type);
  }

  // A link that leads somewhere else, so Shift can open it in a new tab.
  // Gmail's own hash links (#inbox, #label/x) and javascript: stay clicks.
  function realHref(el) {
    if (el.tagName !== "A") return "";
    const raw = el.getAttribute("href") || "";
    if (!raw || raw.startsWith("#") || /^javascript:/i.test(raw)) return "";
    return /^https?:/i.test(el.href) ? el.href : "";
  }

  function activate(el, newTab) {
    stop();
    if (!el.isConnected) {
      InboxKeys.toast("That control went away");
      return;
    }
    if (isTextField(el)) {
      el.focus();
      return;
    }
    const href = newTab ? realHref(el) : "";
    if (href) {
      window.open(href, "_blank", "noopener");
      return;
    }
    InboxKeys.gmail.realClick(aim(el));
    if (typeof el.focus === "function" && el.matches('[role="tab"], [role="menuitem"], button')) {
      try { el.focus({ preventScroll: true }); } catch { /* not focusable */ }
    }
  }

  // Called by the engine for every keydown while hints are showing. Returns
  // true when the key was ours (the engine then consumes it). A key with Cmd,
  // Ctrl or Alt cancels the hints and goes on to the browser or the engine,
  // so Cmd+K still opens the palette and Cmd+R still reloads.
  function handleKey(e) {
    if (!root) return false;
    if (e.metaKey || e.ctrlKey || e.altKey) {
      stop();
      return false;
    }
    if (e.key === "Escape") {
      stop();
      return true;
    }
    if (e.key === "Backspace") {
      if (typed) {
        typed = typed.slice(0, -1);
        render();
      } else {
        stop();
      }
      return true;
    }
    const ch = typeof e.key === "string" && e.key.length === 1 ? e.key.toLowerCase() : "";
    if (!ch || ALPHABET.indexOf(ch) === -1) return true; // swallow, keep hints up
    const next = typed + ch;
    const matching = hints.filter((h) => h.label.startsWith(next));
    if (!matching.length) return true; // a typo: ignore it, keep what was typed
    const exact = matching.find((h) => h.label === next);
    if (exact) {
      activate(exact.el, !!e.shiftKey);
      return true;
    }
    typed = next;
    render();
    return true;
  }

  function toggle() {
    if (root) stop();
    else start();
  }

  InboxKeys.hints = { start, stop, toggle, isActive, handleKey, labels, targets, ALPHABET };
})();
