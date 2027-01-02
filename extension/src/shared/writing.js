// Giving the keyboard back. Every Keyline overlay (the Gmail palette, the
// Calendar palette and its link box) takes the keyboard from whatever was being
// typed in. remember() records that field and where the caret was; resume() puts
// both back. With focus left on the page, the rest of the sentence ran as
// shortcuts: it archived mail in Gmail, and in Calendar it would change the view
// or start a new event.
window.InboxKeys = window.InboxKeys || {};

(function () {
  function isEditable(el) {
    // A keydown target can be the document/window (no Element methods), e.g. when
    // focus sits on nothing, so guard before touching getAttribute/tagName.
    if (!el || typeof el.getAttribute !== "function") return false;
    const tag = el.tagName;
    return (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      !!el.isContentEditable ||
      el.getAttribute("contenteditable") === "true" ||
      el.getAttribute("role") === "textbox"
    );
  }

  function remember() {
    const el = document.activeElement;
    if (!isEditable(el)) return null;
    const sel = document.getSelection();
    const range = sel && sel.rangeCount && el.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    return { el, range };
  }

  function resume(was) {
    if (!was || !was.el.isConnected) return false;
    was.el.focus({ preventScroll: true });
    // Inputs keep their own caret. A rich text editor loses it: focus() alone
    // puts it at the start of the text.
    if (!was.range || !was.el.contains(was.range.commonAncestorContainer)) return true;
    const sel = document.getSelection();
    sel.removeAllRanges();
    sel.addRange(was.range);
    return true;
  }

  InboxKeys.writing = { isEditable, remember, resume };
})();
