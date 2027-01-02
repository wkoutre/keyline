# Keyline (fork of Inbox Keys)

A Superhuman-style layer for Gmail, shipped as a zero-dependency Chrome extension (Manifest V3). It adds a Cmd+K command palette, keyboard shortcuts and chords, split-inbox tabs, fast account switching, a calendar key, and a unified-calendar layer on Google Calendar. No Gmail API, no server, no AI, no build step. The only permission requested is `storage` (plus `host_permissions` for `mail.google.com` and `calendar.google.com`). Everything works by driving Gmail's and Google Calendar's own UI from content scripts.

This file is the working guide for agents. `README.md` is the user-facing overview; [CONTRIBUTING.md](CONTRIBUTING.md) has the pull request rules. Read this before changing behavior.

## The one principle that explains most of the code

Gmail ignores synthetic input in two ways. Almost every past bug traces back to forgetting this:

1. Gmail's native keyboard router rejects synthetic key events (`isTrusted === false`). Dispatching a fake `j` or `r` does nothing. So we never send keystrokes to Gmail. We drive Gmail's real controls instead.
2. Many Gmail controls (role=tab side-rail items, toolbar icons, the reply-type caret) ignore a bare `element.click()`. They only react to a full pointer plus mouse gesture.

The fix used everywhere is `gmail.realClick(el)` in `gmail.js`, which dispatches the full sequence `pointerover, pointerdown, mousedown, pointerup, mouseup, click` at the element center. When something "does not respond to our click," the answer is almost always realClick plus the correct selector, not a synthetic key.

Corollary for navigation: drive Gmail's hash router directly (`location.hash = "#inbox"`, `#search/<query>`, etc.). That is the most stable hook Gmail exposes.

## Architecture

Chrome MV3. Content scripts share a single `window.InboxKeys` namespace and load in a fixed order (see `manifest.json` `content_scripts`):

```
src/shared/hashutil.js    pure hash helpers (thread detection, parent hash). Unit-tested in Node.
src/shared/keymap.js      command catalog: ids, titles, default keys, contexts, fixed flag.
                          Loaded both as first content script AND by options.html.
src/shared/writing.js     remember()/resume() the text field and caret an overlay took the keyboard from, plus
                          isEditable. Used by the Gmail palette and every Calendar overlay.
src/content/storage.js    chrome.storage wrapper + DEFAULTS (tabs, toggles, keyOverrides). Settings live in
                          chrome.storage.sync; LOCAL_ONLY keys (accountNames, accountLabels, paletteRecents) stay local.
                          Also loaded by popup.html and options.html; never call chrome.storage directly.
src/content/toast.js      small toast UI.
src/content/gmail.js      THE CORE. realClick, getContext, inThread, setHash, reply/replyAll/
                          forward, archive, back, compose, action(), waitFor poll helper, list scroll.
src/content/accounts.js   g+digit account switching (/mail/u/N), accounts config modal.
src/content/account-bridge.js  MAIN-world script (manifest world:"MAIN", mail+calendar). Reads
                          the signed-in account list (email + /u/N index) out of window.gbar
                          (a page global the isolated world can't see) and posts it via
                          window.postMessage. Read-only. See "Account enumeration" below.
src/content/account-sync.js    ISOLATED-world receiver (mail+calendar). Validates the posted
                          list and persists it to the shared accountNames map.
src/content/calendar.js   the 0 / 0 0 calendar key.
src/content/listnav.js    keyboard cursor + multi-select over list rows (tr.zA). Shift range select.
src/content/threadnav.js  cursor over message cards in an open conversation; expand/collapse.
src/content/tabs.js       split-inbox tab bar (each tab = a saved Gmail search), config modal.
src/content/commands.js   command registry: single source of truth for palette + hotkeys.
src/content/palette.js    the Cmd+K overlay UI.
src/content/hotkeys.js    the keyboard engine: capture-phase keydown, context gating, consume().
src/content/content.js    bootstrap.
src/content/gcal.js       CALENDAR driver (loads only on calendar.google.com). Own selector
                          registry, realClick, waitFor; drivers: calendars(), toggle/focusOnly/
                          showAll, addByUrl (Outlook/iCal), createEvent, today, view (radio +
                          dropdown fallback), period, accountEmail/accountIndex/switchAccount,
                          verifySelectors.
src/content/gcal-ui.js    in-calendar layer UI: Cmd+K overlay (toggle/focus layers, switch
                          account, two add flows — Google sharing guide + Outlook/iCal
                          paste — mirror create/today/views) + curated single keys
                          (c/t/j/k/d/w/m, ←/→) + persistent "keep adding" nudge.
src/content/palette.css   scoped styles (palette, toasts, tab bar, config modal), colors only via --ik-* tokens.
src/shared/themes.css     theme tokens (--ik-*), one light + dark block per theme.
src/shared/theme.js       theme catalog + apply/init/set (data-inboxkeys-theme on <html>).
src/popup/                toolbar popup (quick toggles + configure tabs).
src/options/              settings page (toggles, per-command key remap UI, accounts, cheat sheet).
src/background/           MV3 service worker (message relay).
```

Where things live: keys and contexts are declared once in `keymap.js`; `commands.js` joins each catalog id to its `run()`. To add or change a binding you usually touch both. The palette is rebuilt every open so key overrides, tabs, and accounts stay current.

Isolated world caveat: content scripts run in the ISOLATED world, so `window.InboxKeys` is invisible to page main-world JS. Browser-automation tools and the devtools console default to the main world and will see `InboxKeys` as undefined. DOM and `location.hash` inspection are world-independent, so verify live state through those. In Chrome devtools you can switch the console context to the extension content script to reach `InboxKeys`.

## Account enumeration (the one main-world script)

The palette switches accounts at `/mail/u/N` and `/calendar/u/N`, and the whole point is to label each `u/N` with its email. Google's account chooser menu is a CROSS-ORIGIN iframe (accounts.google.com / ogs.google.com), so no content script can read the rendered list — verified live on both Gmail and Calendar. We used to only learn an account's email when you actually visited it, so most accounts showed as a useless "account u/N".

The real list IS available same-origin, but only as a page (MAIN-world) global: the OneGoogle bar stores it on `window.gbar`. Verified live (Jun 2026): on mail.google.com `gbar` holds an array of account objects — each carries the email, the display name, and the `/u/N` index, both as a number and inside a switch URL like `https://mail.google.com/mail/u/7/`. The active account is the one entry with NO switch URL. The path to that array runs through a minified Closure listener on a DOM node (`gbar.a.v.i.o…closure_lm_<random>…`) and the key names (`Ba`/`Ca`/`Ea`/`Wh`) and the listener id CHANGE between builds, so NEVER hardcode the path.

`account-bridge.js` (manifest `world: "MAIN"`, mail+calendar, no new permission) finds the array by SHAPE, not by key name: BFS over `gbar` for the first array of >=2 distinct objects that each own an email-valued string; per element it reads the email by regex and the index by parsing `/u/(\d+)` out of any URL-valued property; the lone URL-less entry is resolved to the current index. DOM-tree links (parentNode/children/…) are pruned so the crawl stays inside gbar instead of exploding into the document; CSSOM objects are skipped (their getters throw). Found in ~80ms over ~37k nodes. It polls a few times (gbar populates a beat after load), then `window.postMessage`s the list and stops.

`account-sync.js` (ISOLATED world, mail+calendar) listens for that message (guards `e.source===window`, origin, and an `__inboxkeys` marker), validates every `{index,email}` (integer 0–25, email regex), and merges into the shared `accountNames` map. Because `accountNames` is shared `chrome.storage` and `storage.onChange` is wired, enumerating once on Gmail populates emails for BOTH surfaces — Calendar's `gbar` usually carries only the current account, so Calendar relies on the map Gmail filled. The palettes (`commands.js accountCommands`, `gcal-ui.js accountSwitchCommands`) now show EXACTLY the known accounts (every row an email); only on a cold machine where nothing is known yet do they fall back to the g 0–g 8 slots so switching still works.

Names people type: `accountNames` is what was detected, `accountLabels` (`{ email: "Work" }`) is what the person calls an account. They are keyed by email so a name follows its account when Google reorders `/u/N`, and detection never overwrites one. Show an account with `storage.accountName(index)`, save an edited list with `storage.saveAccounts(rows)`, and report a detected email through `accountSync.ingest`; never write `accountNames` directly.

Testing: `extractAccounts` is dual-exported (Node branch when `window` is undefined) and unit-tested against synthetic gbar-shaped graphs (`tests/account-bridge.test.js`); the receiver's `ingest` is exposed as `InboxKeys.accountSync.ingest` and tested in the jsdom harness. The full extract→postMessage→validate path was verified live against real Gmail (9 accounts, correct indices). The MAIN-world injection itself can only be confirmed after an extension reload.

## The changelog (scripts/gen-changelog.py)

The settings page's Changelog section, the palette row "What's new in Keyline (changelog)" and each GitHub Release's notes are one list, and nobody writes it. `scripts/gen-changelog.py` reads it from git history: a release is a `vX.Y.Z` tag (the publish workflow's bump job makes it), and its changes are the squash commits merged since the tag before, minus the bot's `Release vX.Y.Z` bumps, Dependabot, and commits that touch none of the publish workflow's push `paths` (docs, tests, tooling). `release.sh` writes it to `src/changelog.json` inside the zip (gitignored; `npm run changelog` makes one for an unpacked copy), and the `release-notes` job posts the release's entry as its GitHub Release. So:

- Never add a CHANGELOG file or a hand-kept list.
- The PR title becomes the line. Write it as someone who uses Keyline would want to read it, and keep the `(#123)` GitHub adds.
- When squash-merging, a `Changelog: <line>` in the commit message replaces the title, and `Changelog: none` leaves out a change nobody would notice.
- `tests/changelog.test.js` runs the generator's own cases (`--self-test`) and the section's renderer.

## Settings sync (storage.js)

Preferences sync between computers through `chrome.storage.sync`, the browser's own sync. No new permission (`storage` covers both areas), no Keyline account, no server. Rules:

- Every key in `DEFAULTS` syncs unless it is in `LOCAL_ONLY` (`accountNames`: /u/N order differs per machine; `accountLabels`: names those emails; `paletteRecents`: changes every palette run and would burn the sync write quota). A new setting syncs by default; add it to `LOCAL_ONLY` only if it describes the machine, not the user.
- One-time migration per machine (`syncMigrated` in local): pre-sync local values are pushed up only where sync has no value yet, so a second machine adopts the synced setup. `keyOverrides` merges (synced entry wins per command).
- Quota: a value over `QUOTA_BYTES_PER_ITEM` (8 KB) or any failing sync write (total quota, rate limit) is kept in local and listed in `syncOverflow`; that local copy wins on load until a later sync write of the key succeeds. The user gets a toast and the options page lists the unsynced keys.
- Extension ID: `chrome.storage.sync` is keyed by extension ID, and an unpacked copy without a manifest `key` gets an ID hashed from its folder path, so two unpacked copies (or unpacked vs the store build) never share synced settings. `manifest.json` pins the Web Store item's public key, so every copy is `ndemgnbgodahfbbachpcefknleljgboj`; `release.sh` strips `key` from the zip because the Web Store refuses it (`tests/extension-id.test.js`). Sync still needs the browser signed in to Google with extension sync on; a Chromium browser without Google sync keeps `storage.sync` on that machine only.
- A setting nothing reads any more goes in `RETIRED`: `load()` deletes it from sync and local. `calendarFeeds` is there because it held the private iCal links people pasted into the Calendar layer; those go to Calendar's own form and are never stored.
- `enabled` is the master switch and every surface follows it live: each module that draws something reacts to `changes.enabled` itself (tab bar, focus mode, contact sidebar, list cursor, Calendar layer), and `content.js` closes the overlays and ignores the popup's messages. Switched off, a module must not change the saved setting (the contact sidebar stays `contactSidebar: true`). `hotkeysEnabled` off keeps the palette and stops the rest, on Calendar too.
- `onChange` reads each key only from the area that owns it, so stale copies in the other area are ignored. Popup, options and service worker go through `InboxKeys.storage`, never `chrome.storage.*` directly (pinned by `tests/storage.test.js`).

## Themes (src/shared/theme.js + themes.css)

Five UI themes: Keyline (default, indigo/slate), Clay (Claude-inspired), Mono (Codex-inspired), Aurora (Gemini-inspired), Plush (family.co-inspired). Each borrows a mood (colors, type stack, radii) and copies no logos, assets or webfonts; fonts fall back to what the system or the Google page already has.

- Every Keyline surface (palette.css, the Calendar overlay css in `gcal-ui.js`, options.css, popup.css) reads ONLY `--ik-*` tokens. No hex colors and no `prefers-color-scheme` outside `src/shared/themes.css`; `tests/themes.test.js` pins this and checks every theme defines every token in both its light and dark block. A new color goes into the default block first, then every theme.
- `themes.css` keys themes off `data-inboxkeys-theme` on `<html>`; the default block also targets bare `:root`, so pages without the attribute look like Keyline. Light/dark still follows the system, per theme.
- `storage.theme` (default `"keyline"`) syncs like other settings. `InboxKeys.theme.init(storage)` runs after `storage.load()` in `content.js` and `gcal-ui.js` init, applies it and follows `onChange`. Pickers: the Appearance pane in the in-Gmail settings modal (click previews, Save keeps, Cancel/Esc reverts via `closeConfig`), the Theme section of the options page (click saves), and "Theme: …" rows in both Cmd+K palettes.

## The context classifier (gmail.getContext)

The keyboard engine gates every shortcut by the current Gmail context so a binding fires only where it makes sense. `getContext()` returns one value in strict priority order:

```
paletteOpen > modalOpen > compose > threadView > inboxList > searchFocused > unknown
```

Subtleties that caused regressions:

- A message window is `role="dialog"` but never `modalOpen`. Open, over a list or a conversation, it is `compose`. Minimized, it is a 328x40 bar whose editor stays in the DOM at 0x0, and it must not count at all: `getContext` skips every dialog holding a `SEL.composeBodyMarked` editor, visible or not. Its buttons are still on screen, so `exitReply` never takes a control inside a message window. `composeWindowOf` tells a message window from a docked Chat box by its subject field.
- `threadView` requires both `inThread()` true AND a rendered message in the DOM, and is checked before `searchFocused`. After a Gmail search, Gmail often leaves focus in the search input even while you read a thread, so a stale focused box must not win.
- An inline reply inside a thread is intentionally classified `threadView`, not `compose`, so message navigation keeps working. Reply exit is handled separately via `gmail.hasOpenThreadReply()`.

The engine uses a capture-phase keydown listener and `consume(e)` (preventDefault plus stopImmediatePropagation) to claim a key so Gmail never double-handles it. `isEditable(target)` must guard non-Element targets, because a keydown target can be the `document` (no `getAttribute`), which once crashed the handler.

## The palette hotkey (remappable, yields to insert-link)

`storage.paletteHotkey` (default `Mod+K`) is one modified key, recorded in Settings ("Open the command palette" row) and matched by `InboxKeys_KEYMAP.matchesPaletteHotkey` in `keymap.js`, which Gmail (`hotkeys.js`), Calendar (`gcal-ui.js`), the options recorder and the popup all share. Letters and digits match by `e.code`, so Option+K on a Mac (e.key `˚`) works. `normalizePaletteHotkey` upgrades the old dropdown's lowercase values (`mod+k`, `mod+j`, `mod+/`). `paletteHotkeyProblem` refuses a key without Cmd/Ctrl/Option (the palette fires while typing, so a bare key would eat text), browser/editing keys (Cmd+C/V/X/A/Z/T/W/N/...), and keys already bound to a Keyline command.

Both command recorders (options page and in-Gmail modal) share `bindingFromEvent`, `bindingFromParts`, `keyProblem`, `keyCollisions` and `withBinding` in `keymap.js`. `keyProblem` refuses what would never run: keys the engine handles before looking up bindings (`ENGINE_KEYS`, per context), `g` alone, `g 0` to `g 8`, the palette key, browser keys, and fixed commands' keys. A new special-cased key in `hotkeys.js` must be added to `ENGINE_KEYS`.

Insert-link rule: Cmd/Ctrl+K inside a contenteditable editor WITH a non-empty selection inside that editor (`isEditorLinkShortcut`) is left unconsumed so Gmail's (and Calendar's) own insert-link handles it. With just a caret, Cmd+K still opens the palette; with the palette already open, it still closes it. Remapping the palette key makes Cmd+K entirely Gmail's.

## Overlays own the keyboard

From the instant the palette (or a `palette.choose` picker) opens, any unmodified key whose target is not the palette input is consumed by the engine and fed to the filter (`palette.typeKey`; printable keys append, Backspace deletes), and `openWith` focuses the input synchronously. Before this, keys typed in the moment before focus landed reached Gmail's native shortcuts as trusted keystrokes (f/c/u/s fired on a real thread). Keyline settings modals (`.inboxkeys-cfg-overlay`, tabs and accounts) stop propagation of every non-editable, non-Escape, non-Mod key so neither our hotkeys nor Gmail's act behind them (stopPropagation, not stopImmediate, so the modal's own recorder and Escape listeners still run; printable keys are also preventDefault'ed, because Gmail's native shortcuts act on the keypress, which only a cancelled keydown suppresses: verified live, j j o on a focused settings button opened a conversation). The cheat sheet swallows keys through its own window capture listener; the Calendar overlay feeds stray keys to its search box. Tests: hotkeys.test.js and gcal-ui.test.js.

The palette also gives the keyboard back. `openWith` remembers the text field that had focus and its caret (`rememberWriting`), and `hide` restores both, however the palette closes: Escape, the hotkey, a click outside, or running a command. Before this, focus stayed on the page after a close and the rest of the sentence ran as shortcuts (it archived mail). Restoring the range is not optional: `focus()` alone puts Gmail's caret at the start of the message (verified live, Dec 2026). The exception is the search box: not after running a command, and not when Gmail merely left focus there after a submitted search (`isLeftoverSearchFocus`), because it would take the shortcuts typed on the results. Tests: `tests/drafts.test.js`.

Every Calendar overlay does the same through `takeKeyboard` / `giveKeyboardBack` in `gcal-ui.js`; it leaves focus alone when the person clicked into another field.

## Hash routing (hashutil.js)

Gmail routes everything through the URL hash. The conversation id is always the LAST slash-separated segment, no matter how many list/query/label segments precede it:

```
#inbox                        list
#search/<query>               search results list
#label/<name>                 label list
#inbox/<thread-id>            conversation opened from inbox
#search/<query>/<thread-id>   conversation opened from search
#label/<name>/<thread-id>     conversation opened from a label
```

While a message window is open, minimized included, Gmail adds its draft to the end of every hash (`#inbox?compose=new`, `#inbox/<thread-id>?compose=<draft-id>`) and puts it back after each navigation, so setting a plain hash is safe and does not close the draft (verified live, Dec 2026). Never compare or parse `location.hash` raw: go through `hashutil.route(hash)`, which drops that tail (`hashIsThread` and `parentHash` already do).

`hashIsThread(hash)` checks whether the last segment looks like a thread id (a long `[A-Za-z0-9_-]` token, floor 20 chars; real ids are around 32). The floor is low on purpose so a real id is never missed; a rare long single-word query can match by shape, but `getContext` also requires a rendered message, so it never produces a false `threadView`. `parentHash(hash)` strips the trailing thread id. Both are pure and fully unit-tested.

## Fragile areas and the real Gmail selectors

Every load-bearing selector lives in ONE registry: `gmail.SEL` at the top of `gmail.js`. Code reads `SEL.*` (listnav, hotkeys, threadnav, tabs included); `verifySelectors()` probes the registry and is surfaced in the palette as "Verify Gmail selectors (smoke check)". When a shortcut dies in the field, run that command first: the failing probe names exactly which Gmail hook moved. The Playwright smoke (`npm run smoke:gmail:readonly`, see `SMOKE.md`) probes the same names from outside.

Hardening rules (audited Jun 2026, all enforced by tests):

- Failed actions toast. An action the user invoked must never silently eat the keystroke; `clickOr(el, what)` and `action()` toast "Gmail control not found: X" when the lookup fails. Exception: list paging stays silent at boundaries and in sectioned inboxes (deliberate, the pager is legitimately absent there).
- Native passthrough (opt-in, `gmailNativeShortcuts`, off by default): in threadView, `e # ! s z` are left unconsumed so Gmail acts on the real trusted keystroke (`NATIVE_THREAD_KEYS` / `passToGmailNatively` in `hotkeys.js`). Only while the binding is still the native key, never in the list view (Gmail's cursor differs from ours), never `u` (Gmail's thread `u` means back to list). It exists because toolbar lookup needs labels Gmail only adds on hover; only useful when Gmail's own shortcuts are on, which we cannot detect.
- Toolbar actions resolve through `gmail.clickControl(find, what, {menu})`: a synchronous first look, then prime every unlabeled button (`primeToolbarLabels` + `primeUnlabeledButtons`) and poll ~1s for a late label, then, when `menu` patterns are given, `clickFromMoreMenu` opens the toolbar's More menu and clicks the matching item (closing the menu again if it isn't there), and only then toast. New label-based actions must go through it, not `clickOr(findControl(...))`. Callers that hold a temporary row selection must keep it for that ~1s window (`listnav.withTemporarySelection`).
- The palette offers only commands whose `.contexts` include the context it was opened in (`offeredIn` in `palette.js`; a focused search box counts as the list, and compose/dialogs keep the universal commands). List actions with no cursor row toast "No conversation selected" instead of doing nothing.
- No synthetic-keyboard fallbacks anywhere. Gmail ignores synthetic keys, so such a fallback "succeeds" while doing nothing and masks breakage. `sendKey` was removed; the sim test pins its absence.
- `findControl` probes toolbars (`[gh="tm"]`, `[gh="mtb"]`, `[role="toolbar"]`) before the document-wide scan, because `controlLabel` falls back to textContent and a newsletter link whose text is exactly "Mute" used to get realClicked. Non-toolbar controls (Undo snackbar, Unsubscribe header button) are still reached by the fallback scan.
- Structural fallbacks for the two single points of failure: `listnav.rows()` falls back to `[gh="tl"] tr` rows carrying a `[role="checkbox"]` if `tr.zA` is renamed; `getContext` threadView falls back to `SEL.threadFallback` (card header / message body inside main) if `[data-message-id]` is renamed, still gated by `inThread()`.

These selectors were verified live in Chrome and are mirrored in the test fixtures on purpose. If Gmail changes its DOM, recheck these first.

```
tr.zA                              a list row
.at, .hN, .aim                     label chips and sidebar labels (SEL.labelName). They carry the label's own name, so a
                                   label called "Archive" looks like the Archive button; control lookups skip them
[role="checkbox"]                  per-row select control
[gh="tl"]                          the thread list area
[data-message-id]                  a rendered message in a thread
[role="listitem"] + .gE            a message card and its header
.a3s                               a message body
.ams (classes bkH, bkG)            inline action links: "Reply", "Forward"
[aria-label="Type of response"]    the open reply's reply-type caret
[role="menuitem"] / .J-N           menu items (plain text, no aria-label)
[gh="cm"], [role="button"].T-I-KE    compose button (gh="cm" gone live Nov 2026)
[gh="tm"]                          toolbar
input[aria-label="Search mail"], input[name="q"]   the search box
```

The compose-body lookup (`composeBody()` in `gmail.js`) is the hinge for Escape-exits-reply, the forward draft guard, discard, and Cmd+U attach. Gotcha verified live (Sep 2026): Gemini's "Describe your message" (Help me write) box renders UNDER an open inline reply as a bare `[contenteditable="true"][role="textbox"]`, AFTER the real editor in the DOM. The old rule "last visible `SEL.composeBody` match" returned that box, so `hasOpenThreadReply()` saw focus in the real "Message Body" but a body that did not contain it, came back false, and Escape fell through to nothing while the reply stayed open: the "Escape gets stuck in a thread" bug. Rules now, each pinned by a sim test: prefer the editor that OWNS focus; prefer Gmail's marked editors (`SEL.composeBodyMarked`: aria-label "Message Body" / `g_editable`) over the structural shape; exclude assistant prompts (`ASSISTANT_TEXTBOX`: "Describe your message", "Help me write", "Ask Gmail"). Never take `querySelectorAll(SEL.composeBody)…pop()` directly; go through `composeBody(scope)` / `composeEditors(scope)`. Note also that the search box is now labelled "Ask Gmail" on Gemini-enabled accounts, so `SEL.searchInput` must keep the `input[name="q"]` alternative.

Reply-all is the most fragile path and has regressed repeatedly. `replyAllToThread(scope)` is now deliberately simple, and crucially it does NOT open Gmail's response-type caret menu:

1. Click Gmail's inline "Reply all" button (`inlineReplyAll`: the bottom `.ams` link, or a labeled/exact "Reply all" / "Reply to all" button). Gmail renders it at the BOTTOM of the conversation whenever the thread has other recipients; clicking it opens the composer addressed to everyone in ONE step (verified live: a three-person thread opened with all three on it). Look in the focused card first, then fall back to the whole thread (document), because the inline controls live at the bottom OUTSIDE the message card listitem (`amsInsideLastCard` was empty live) and the per-message reply icon is hover-gated.
2. If there is no inline "Reply all" (a two-person thread), open a plain reply via `replyToThread` (same scope-then-document fallback). A plain reply already goes to the only other person, so it IS the reply-all. Done, no menu.

Why no caret menu: the old flow opened a reply, then clicked the reply-type caret `[aria-label="Type of response"]` to switch to "Reply to all". On a two-person thread (no reply-all) that menu opened pointlessly and sat over the compose box, conflicting with typing — the reported "very very weird" Enter behavior. Driving reply-all straight from the inline "Reply all" button avoids the menu entirely.

- Do NOT reintroduce the response-type caret menu, and do NOT try the per-message kebab. The kebab's aria-label varies across threads ("More message options" vs "More email options"), it is hover-gated, and it is easily confused with the conversation toolbar "More email options" menu, which has no reply-all item at all (Snooze / Add to Tasks / Forward all / Mute / …). Both were tried and reverted.
- Known tradeoff: if a multi-recipient thread ever fails to render an inline "Reply all", reply-all degrades to a plain reply rather than silently popping a menu. Live testing on current Gmail showed the inline button present whenever reply-all applied, so this is acceptable; if it ever regresses, detect recipient count rather than reopening the caret menu.

Open link or attachment (Cmd+O, threadView) is a ranked decision, not first-match. `extractOpenCandidates(scope)` in `gmail.js` collects attachment chips (`SEL.attachmentChip`: `span.aZo, [download_url]`, filename from `SEL.attachmentName` `.aV3` or the `download_url` "mime:filename:url" attribute) and body links (visible `a[href]` inside `SEL.messageBody`, excluding `mailto:`/`tel:`/`javascript:`/`#`), classifying links inside `SEL.signature` (`.gmail_signature`) or `SEL.quotedText` (`.gmail_quote`, `.adL`) as weak. Duplicate destinations dedupe to the best-ranked occurrence; google.com/url redirect wrappers are unwrapped for display/dedupe only — the original anchor is always what gets realClicked. Decision rule: 0 candidates → toast; exactly 1 candidate, or exactly 1 strong (attachment or body link) above any signature/quoted noise → open it directly; anything else → `palette.choose()` picker (the Cmd+K overlay in one-shot mode: same fuzzy filter, arrows/Enter/Escape via the engine's `palette.isOpen()` routing, groups Attachments → Links → Signature/Quoted). So one attachment beats six signature links with zero extra keystrokes, and two attachments ask which. Caveat: the attachment-chip selectors come from Gmail's long-stable attachment DOM but were NOT verified live on this box (no smoke profile); if Cmd+O misses attachments in the field, probe `span.aZo` / `[download_url]` / `.aV3` first. Attachments open via realClick on the chip's ANCHOR (realClick has no hit-testing, and Gmail's open handler lives on the anchor filling the chip, not the aZo wrapper) — Gmail's previewer, never URL navigation. If no chips match, labeled per-attachment controls ("Download attachment …") are a structural fallback, excluding toolbars so "Download all" can't masquerade as a file. While the picker (or palette) is open the engine also consumes Mod+O/Mod+U so they can't fall through to Chrome's file dialog / view-source.

Forward (f, threadView) is message-aware because of a Gmail scoping trap: the bottom inline "Forward" `.ams` link forwards ONLY the LAST message of the conversation, with only THAT message's attachments — the quoted text of the whole thread rides along, so the draft looks complete while attachments on earlier messages are silently dropped (the reported "recipients didn't get the files"). `forwardThread(scope)` in `gmail.js` now takes the threadnav-focused card (wired in `commands.js` like reply-all). Decision rule: cursor on an EARLIER card → `forwardMessage(card)` directly; default (last card) → if no other card has visible attachment chips AND every card is expanded, click the inline Forward as before (single keystroke); otherwise open a `palette.choose()` picker listing every message (attachment-bearing ones ranked first with counts; collapsed cards say "attachments unknown" since their chips aren't in the DOM). `forwardMessage(card)` is the only path with per-message identity: expand the card if collapsed (header click), `hover()` the header (the kebab is hover-gated), open the card-scoped kebab (`SEL.messageMenuButton`, BOTH label spellings "More message options"/"More email options", `closest(SEL.toolbars)` excluded so the conversation-toolbar "More email options" can never be hit), then click the menu item whose label is EXACTLY "Forward" — never a prefix match, because "Forward all" and "Forward as attachment" have different attachment semantics. The old `labeledButton(/^Forward\b/)` document-wide fallback is gone for the same reason; do not reintroduce it (sim test pins its absence). Hardening (each pinned by a test): a collapsed "N older messages" stack (`threadnav.hiddenMessageControls()`) also makes the target ambiguous — the picker gets an extra "expand to inspect attachments" row that reveals the stack and re-runs forward (each expansion strictly grows the card list, so no loop); the draft guard is `threadInlineDraft()`, scoped to `role=main`, so a background standalone compose popup or docked Chat box (both match `SEL.composeBody` document-wide) never blocks f — only a blurred INLINE draft refuses, with a "Close the open draft first" toast; `forwardMessage` snapshots showing menus before clicking the kebab and only accepts a Forward item from a menu that was not already showing (a stale menu could belong to another card), and its give-up path only re-clicks the kebab if a new menu is actually showing (a blind second click would OPEN a menu after polling stopped); a detached card (Gmail re-rendered under the picker) fails fast with "The thread changed — press f again". Every kebab-path failure toasts stage-specifically ("Forward (message menu)", "(message menu item)", "(expand message)"). Caveat: the kebab flow was built from Gmail's known DOM but NOT verified live on this box; if per-message forward fails in the field, probe the two kebab labels first.

## Link hints (hints.js)

`w` (catalog id `link-hints`, inboxList/threadView/unknown, remappable; free in both Gmail's and Keyline's maps) labels every on-screen control: `CLICKABLE` (links, buttons, inputs, ARIA roles, `tr.zA`, `.gE`), skipping disabled, `aria-hidden`, off-viewport, zero-size and covered ones (`elementFromPoint` at the center must hit the control or its child). Nested controls: the outer one wins, except inside `CONTAINER` (`tr.zA`, `.gE`), whose checkbox/star/reply/kebab keep their own labels. Labels are prefix free from `ALPHABET` (breadth-first, so <=14 controls get one letter), so a label fires as soon as it is complete. While active the engine routes EVERY key to `hints.handleKey` first (top of `onKeydown`), so no letter reaches Gmail; a Cmd/Ctrl/Alt key cancels and continues (Cmd+K still opens the palette). Pick = `gmail.realClick`; text fields get `focus()`; Shift on the last letter `window.open`s a real http link. Scroll, resize, hashchange or any pointerdown cancels (positions would be stale). Tests: `tests/hints.test.js`.

## Unsubscribe (Cmd+U, remappable)

`unsubscribe` (default `Mod+U`, list and thread, NOT fixed) drives Gmail's own flow, so Gmail sends the List-Unsubscribe request itself: no server, no permission. Verified live Nov 2026: the control is `span.Ca[role="link"]`, text exactly "Unsubscribe", no aria-label, right after the sender name inside the card header `.gE`, not hover-gated (`SEL.unsubscribe`). Every newsletter body also has its own "Unsubscribe" link inside `.a3s`, and hidden list-row snippets say "unsubscribe" too: `unsubscribeControls` never takes anything inside `SEL.messageBody`, a list row, a compose body or a dialog, so a Gmail redesign degrades to a toast, never to clicking the sender's page. Order: the focused card's control, else the latest in the thread. Then the confirm button of a NEW dialog (dialogs already showing are snapshotted and skipped): "Unsubscribe", or "Go to website" for senders without one-click. From the list, `listnav.unsubscribe` opens the cursor row, runs the same flow and goes back (cursor restored); it never acts on a multi-selection. Compose keeps Cmd+U as Attach files (engine special case runs first). The engine accepts the catalog's `Mod+U` and the recorder's `Mod+u` spellings (`keyAliases`).

## Snooze and schedule-send presets (later.js, when.js)

`h` and Mod+Shift+Enter (in a draft) open a `palette.choose` picker: presets from `InboxKeys_WHEN.presets` plus a top row parsed from the typed text by `InboxKeys_WHEN.parse` (`src/shared/when.js`, pure, unit-tested in `tests/when.test.js`; unknown words are refused, never guessed). The pick is entered into Gmail's OWN dialog, so Gmail does the work. Verified live Nov 2026: Snooze button → `[role=menu][aria-label="Snooze menu"]` → item "Pick date & time" (NOT "Select date and time"); compose `[aria-label="More send options"]` → menu item "Schedule send" → `[role=dialog][aria-label="Schedule send"]` → "Pick date & time". Both end in one shared dialog with text inputs `input[aria-label="Date"]` / `input[aria-label="Time"]` that accept "Nov 14, 2026" / "3:00 PM" set via focus + native value setter + input/change + blur. Its confirm button ("Save" / "Schedule send") has no aria-label and NEVER disables, so `fillDateTime` reads `aria-invalid` on the inputs and cancels with a toast instead of confirming a rejected value. A draft with no recipient gets Gmail's own alertdialog; we stop there. The picker's last row opens Gmail's native menu untouched. The draft is captured (`gmail.composeScope`) before the picker steals focus.

## Contact sidebar (contacts.js)

`i` (inboxList + threadView, remappable, catalog id `contact-sidebar`) toggles a right-hand panel about the focused message's sender (thread) or the cursor row's sender (list): name, email, Gmail's own avatar (`img.ajn[data-hovercard-id=<email>]`, which sits OUTSIDE the `.gE` header), the others on the conversation (`span.gD` / `span.g2` chips), recent conversations with them, and buttons for "All mail with them" (`from:x OR to:x`), the sender's domain, and copy email. Open state persists (`storage.contactSidebar`, syncs); while open it polls every 400ms to follow the cursor/thread. It sits left of Gmail's right-hand rail (`[role=complementary][aria-label="Side panel"]`) and below main's top.

Recent conversations come from an IN-MEMORY index of every `tr.zA` row this tab has rendered (MutationObserver, debounced), never storage (PRIVACY.md says so; a source-grep test pins it). Row fields verified live Nov 2026: `.bog` subject, `.y2` snippet, `td.xW span[title]` date ("Tue, Nov 10, 2026, 5:35 PM" with a U+202F before PM), unread `zE`, and thread ids on DESCENDANTS of the row (`[data-thread-id="#thread-f:…"]`, `[data-legacy-thread-id]`). A recent item opens by realClicking its row when Gmail still renders it, else `#all/<legacy id>`.

Why not a real search: without the Gmail API there is no background search. Verified live: a hidden same-origin Gmail iframe boots (~6s) but drives the PARENT tab's URL (it navigated the open thread away); a sandboxed iframe leaves the parent alone but Gmail refuses to boot (`_GM_setData is not defined`, "Temporary Error"). Do not retry either. The sidebar is honest about its source and offers the real Gmail search one click away.

## Copy email link (gmail.copyThreadLink)

`copy-link` (default `Shift+C`, list and thread, remappable; consuming it also stops Gmail's own Shift+C compose-in-new-tab) copies `https://mail.google.com/mail/?authuser=<email>#all/<legacy hex id>`. Verified live Dec 2026: `authuser=<email>` lands on the right `/mail/u/N/#all/<id>` with the conversation open, while `/mail/u/<email>/` (encoded or not) gives Gmail's "Temporary Error"; never use it. The account comes from `currentEmail()`, else the current `/u/N`. `#all` keeps the link working after the thread is archived or relabelled. The id: the open thread's `h2.hP[data-legacy-thread-id]` (`SEL.threadSubject`), else the hash's own thread token; in the list, the cursor row's `data-legacy-thread-id`, else its `data-thread-id="#thread-f:<decimal>"`, which is the same number in decimal (`hexFromPermId`). Tests: `tests/copy-link.test.js`.

## Instant reply / forward from the list, and remind-if-no-reply

`r` / `a` / `f` carry `inboxList` in their contexts. In the list, `commands.js fromList` routes them to `listnav.openThen(action, what)`: open the cursor row (same path as Enter, so Escape still restores the list), poll with `gmail.waitFor` until `getContext()` is `threadView` AND `gmail.threadComposeReady()` sees an inline Reply / Reply all / Forward control, then run the exact thread action. If the controls never appear but the thread opened, the action still runs so its own "control not found" toast names the missing hook; if the thread never opened, it toasts "Couldn't open the conversation to <what>". Enter in the list stays "open" (engine special case before the matcher).

`Shift+H` ("Remind me if no reply…", `later.remindNoReply`) is snooze with day presets (`InboxKeys_WHEN.presets(now, "followup")`: 1/2/3 days, 1 week, all 8 AM; a bare typed number means days). It works because Gmail itself unsnoozes a conversation the moment a new message arrives in it, so the snooze only fires on the day when nobody replied. No label, no storage, no server. Tests: `tests/instant-reply.test.js`.

## Rate and share (share.js, src/shared/links.js)

Public URLs (store, reviews, share link with `utm_source=keyline-share`, new-issue page) live once in `src/shared/links.js` (`InboxKeys_LINKS`), loaded by the Gmail content scripts, popup and options; `LINKS.wire(onMessage)` fills `[data-ik-link]` anchors on those pages. `share.js` counts each Keyline command run (palette run and hotkey dispatch both call `InboxKeys.share.count()`) into `shareNudge` (LOCAL_ONLY: `{uses, since, until, laters}`, never leaves the browser). After 40 commands AND 5 days since first use, in `inboxList` only, at most once per page, it shows a bottom-right card (`.inboxkeys-nudge`, `role=region` on purpose: a `role=dialog` would flip `getContext` to `modalOpen` and kill shortcuts) with Rate / Copy share link / Send feedback / Later / No thanks. Later snoozes 21 days once; any other answer, rating or sharing (also from the popup or options) sets `shareNudgeDone`, which SYNCS so the card stops on every computer. Palette rows "Rate Keyline…", "Share Keyline (copy link)", "Send feedback or report a bug" are always there. Tests: `tests/share.test.js`.

## Brand, toolbar popup and donations (brand.css, popup/)

`src/shared/brand.css` holds the components the popup and settings page share so they read as one product with the palette: the `.ik-hero` brand band (the store art's gradient, per theme via `--ik-hero` / `--ik-hero-text`, defined in every theme block), wordmark + logo tile, `.ik-switch` toggles, `.ik-btn`, `.ik-kbd`, `.ik-eyebrow`. Tokens only, like every other surface (themes.test.js lists it). Load order on both pages: themes.css, brand.css, page css. The popup (340px): hero header with the master on/off switch, a palette-style launcher (relays `inboxkeys:open-palette`), an "Open Gmail" card instead when the active tab isn't Gmail, feature switches, Edit tabs / All shortcuts (relays `inboxkeys:open-cheatsheet`, handled in content.js) / Settings, and Support: Rate, Share, Feedback, Donate. Donations: PayPal donate URL by email and a Zelle number (Nick's, published at his request) live in `InboxKeys_LINKS` (`paypal`, `zelle`); `[data-ik-copy="zelle"]` copies the number and, unlike share, does not end the rate card. The palette row "Donate to Keyline" asks the service worker (`inboxkeys:open-options`, section name whitelisted to `[a-z-]`) to open `options.html#support`. Tests: `tests/popup.test.js`.

## Undo send (undosend.js)

Gmail itself holds a sent message for its Undo Send period (Settings > General, select with options 5/10/20/30) and shows a "Message sent  Undo  View message" snackbar; its Undo is `span#link_undo` (`SEL.sendUndo`). Keyline only drives that: Mod+Z outside text fields (engine special case in the "Modified Superhuman bindings" block; inside an editor Cmd+Z stays the editor's undo) and the "Undo send" palette row call `gmail.undoSend()`, which clicks the send Undo or toasts that the window closed. `sendUndoControl()` falls back to a visible Undo outside toolbars whose snackbar text matches `SEL.sendSnackbarText`, so an archive's Undo never counts. A countdown chip (`.inboxkeys-undosend`, polled every 250ms by `undoSend.tick`, cheap id lookup) follows the snackbar; its seconds come from `undoSendWindows` (LOCAL_ONLY, keyed by account email), learned when Settings > General is on screen or set by the "Undo send window: N seconds" palette rows, which open `#settings/general`, find the select by its option SHAPE (not a name), set it via the native setter + change, and click "Save Changes". Never hold sends ourselves: Gmail's hold is the whole mechanism.

Verified live Nov 2026: the snackbar is `div[role=alert][aria-live=assertive] > .J-J5-Ji > .vh > span.aT > span.bAq (text) + span.bAo > span#link_undo`. Phase 1 reads "Sending..." with the link labelled "Cancel", then "Message sent" with "Undo". Gotchas, each pinned by a test: (1) Gmail REUSES `#link_undo` for other snackbars ("Draft discarded. Undo"), so `sendUndoLink()` always checks the snackbar text, id or not; (2) Gmail keeps the link visible well past the window (~37 s for a 20 s window), so once the chip closes (window over or clicked) it stays `spent` until the link goes away, and the link's presence alone never means the window is open; (3) the settings select is `<select id=":3o">` with no name (hence the shape match) and Save Changes is `button[guidedhelpid="save_changes_button"]`, disabled until a change; after the click Gmail RELOADS the page (~340 ms), so the confirmation toast is carried across the reload through a one-shot sessionStorage note (`keyline:undoSendSaved`, shown by `undoSend.start()`).

## The unified calendar layer (calendar.google.com)

A SECOND content script runs on `calendar.google.com` (its own `content_scripts` entry in `manifest.json`, gated by `host_permissions` for `https://calendar.google.com/*`). This is why the permission story changed from "storage only" to "storage + runs on Gmail and Google Calendar". Same engine philosophy as Gmail: never synthesize keys, drive the real control through a full pointer gesture (`gcal.realClick`), poll with `gcal.waitFor`, and keep every load-bearing selector in ONE registry (`gcal.SEL`) with a `verifySelectors()` smoke probe.

The merge itself is Google's own feature: cross-account calendars layer in via Google calendar sharing (real time) and external feeds via iCal subscription. The extension does NOT aggregate event data; it drives Calendar's UI and tracks nothing about your events. Its value is the in-calendar keyboard layer plus a persistent nudge that keeps prompting you to add more accounts and Outlook/iCal feeds.

Keyboard model: two surfaces, both in `gcal-ui.js`.

- Cmd+K overlay owns what Calendar has NO shortcut for: it leads with the two "add a source" actions (so "keep adding" is always on top), then "go to" account switches (`switchAccount(N)` to `/calendar/u/N/r`, labelled by email from the shared `accountNames` store), then per-calendar toggle/focus, show-all, and mirrored nav (today / day / week / month / create) so those work from the palette even with Calendar's own keys off. The two add flows are deliberately asymmetric and kept SIMPLE: (1) `addGoogle` opens Google's OWN "Subscribe to calendar" pane in a NEW tab (`window.open(gcal.addCalendarUrl(), "_blank")` — addCalendarUrl is `/calendar/u/N/r/settings/addcalendar` for the current account, verified live to land directly on the `input[aria-label="Add calendar"]` box), and keeps THIS tab open with a PERSISTENT education panel (`showGuide({persist:true})`): add the email there, get the permission email, then come back and press the panel's "Refresh now" button (`location.reload()`). We do NOT steer Google's box/autocomplete/dialogs ourselves — earlier attempts (a self-driven `subscribeByEmail` that drove `role=option` ▸ "Request access"; a "paste a link" panel using Google's secret iCal address that did NOT merge Google→Google) were unreliable and are gone. (2) `promptIcs` (`openInput`) takes an Outlook/iCal `.ics` link and runs `gcal.addByUrl` (the `+` menu ▸ "From URL" ▸ the addbyurl URL field ▸ "Add calendar"); refreshes every few hours. The `persist` flag on `showGuide` skips `bindAutoClose` — REQUIRED here because opening a new tab blurs this one, and without it the focus-out auto-close would kill the education panel. Password-manager guard: every text box we create (palette search and the Outlook URL field) is run through `hardenField`, which sets `autocomplete=off` plus `data-1p-ignore` / `data-lpignore` / `data-bwignore` / `data-form-type=other` so 1Password/LastPass/etc. stop popping an autofill menu over the palette (the field looked like a login). Keep `hardenField` on any new input.
- Curated single keys `← → c t j k d w m` (←/→ = back/forward a period mirroring the on-screen ‹ › buttons, c create, t today, j/k also prev/next, d/w/m day/week/month). Only the horizontal arrows are bound; the vertical arrows are left to scrolling. Unlike the Gmail side we DO bind these, but we capture them (capture-phase) and `consume` (preventDefault + stopImmediatePropagation), then drive Calendar's real control via `realClick`. So the action fires exactly once and is identical whether or not Calendar's native shortcuts are enabled, with no double-advance (a `defaultPrevented` check defers when Calendar's own shortcuts already handled the key). Suppressed while typing (`isTyping`), while our overlay/input owns the keyboard, and for any modified/Shift chord. The palette mirrors these as "Go back (previous)" ← and "Go forward (next)" → plus the view/today/create rows, each showing its key. Keys Calendar has but we leave to it (n/p/y/a/g/x/r/s and `1`-`9`) are simply not in our map, so Calendar handles them natively.

`createEvent` clicks the main Create split-button, identified by its "Create" text ligature and the absence of an aria-label, explicitly excluding the "Create appointment schedule" lookalike. `view(label)` drives the view-switcher dropdown (there is NO segmented radio on current Calendar): it locates the `aria-haspopup="menu"` button whose label starts with a view name, opens it, and clicks the menu item whose text starts with the label. `period(dir)` matches `"Next/Previous " + view unit` and clicks the topmost (the mini-calendar renders a duplicate month-nav lower down).

Escape gotcha (verified live, traced June 2026): Calendar registers a window-level CAPTURE keydown handler before our content script, and for Escape with a text field focused it calls stopImmediatePropagation to blur the field, so our keydown handler never sees the first Escape (Cmd+K and other keys pass through fine; only Escape-while-typing is swallowed). Racing the event is impossible from a content script that loads later. The fix is `bindAutoClose`: close the overlay on `focusout` (the blur Calendar triggers moves focus out of our overlay, which we catch), giving a reliable single-press close. The keydown Escape branch stays as a backup for when focus is not in a text field.

Verified live selectors (Google Calendar, June 2026 — mirrored in `tests/gcal.test.js` fixtures):

```
[aria-label="My calendars"] / [aria-label="Other calendars"]   the rail lists (role=list)
  └ li[role="listitem"] > div[data-id] > input[type="checkbox"][aria-label="<calendar name>"]   a layer toggle
[aria-label="Add other calendars"]                             the + that opens the add menu
menuitem "From URL"                                            iCal subscribe (also: Subscribe to calendar, Import)
/calendar/u/N/r/settings/addbyurl                              the add-by-URL form route (SPA, no reload)
  └ the lone text input on the pane (NOT aria-label "Search for people") + button "Add calendar"
/calendar/u/N/r/settings/addcalendar                           the Subscribe-to-calendar pane; opening this URL
                                                               in a new tab lands on input[aria-label="Add calendar"]
                                                               (the email box) — addGoogle window.opens it
view switcher: button[aria-haspopup="menu"], label starts with view  ("Weekarrow_drop_down")
  └ menu items role="menuitem", text "<View><shortcut>" e.g. "MonthM"  matched by prefix
period nav: button[aria-label^="Next "|"Previous "] + view unit  ("Next week"/"Next month"…)
  └ a mini-calendar duplicate sits lower in the sidebar, so take the TOPMOST match
[aria-label^="Today"]                                          the Today button (aria includes the date)
[aria-label^="Google Account:"]                                account switcher; email parsed from "(…)"
main Create button: text contains "Create", no aria-label     (NOT [aria-label="Create appointment schedule"])
/calendar/u/N/r                                                account index in the URL
```

Gotcha verified live: Google unmounts the rail calendar list (the `input[type="checkbox"]` rows vanish from the DOM) while the tab is backgrounded or mid-rerender, then remounts it. So `calendars()` can momentarily return empty; always `waitFor(() => gcal.calendars().length)` before relying on it (the nudge does). The settings form's URL field has no aria-label and the page also has a "Search for people" text input, so `addByUrl` picks the text input that is NOT "Search for people" and confirms the pane by route or the "subscribe to a calendar by its URL" heading before typing — never type an ICS URL into the people-search box.

## Develop and test

No build step. Edit a file, click the refresh icon on the extension card at `chrome://extensions`, then reload Gmail.

Dev self-reload (unpacked only, opt-in): create an empty `extension/dev-autoreload.flag` (gitignored, never zipped by `release.sh`). Then the service worker (`src/background/dev-reload.js`) fingerprints manifest, content scripts, css and itself, every content script asks it to recheck every 3s, and on a change it calls `chrome.runtime.reload()`, but only once the folder is loadable (manifest parses, every file it lists exists) and unchanged across two checks, because a reload mid-checkout leaves an unpacked extension dead until a click on chrome://extensions; the following `onInstalled` (reason `update`) reloads open Gmail and Calendar tabs. So a `git checkout` in the test clone is live within a few seconds, with no trip to `chrome://extensions`. It is inert unless `management.getSelf().installType` is `development` AND the flag exists, so the Web Store build never does it. No new permission. Tests: `tests/dev-reload.test.js`.

Load unpacked: `chrome://extensions` to Developer mode on to Load unpacked to select the `extension` folder. For smoothest hotkeys, turn on Gmail's own shortcuts (Gmail Settings, Keyboard shortcuts on).

Tests run from `extension/`:

```
npm install   # once; installs jsdom (dev dependency, node_modules is gitignored)
npm test
```

The suite is plain `node:assert` scripts, no framework. `npm test` runs `tests/run.js`, which discovers every `tests/*.test.js` (no hand-kept list), runs each in its own process with a 60s per-file timeout (`KEYLINE_TEST_TIMEOUT_MS`) and a 5 minute suite deadline (`KEYLINE_SUITE_TIMEOUT_MS`). A file that leaves a timer, interval or jsdom window open fails at the timeout with its open handles listed (`tests/guard.js`), instead of hanging the run; close what a test starts (`window.close()`, stop polls). `tests/runner.test.js` pins this and also requires `timeout-minutes` on every CI job. CI: `Tests` workflow runs the suite on every PR; a failed or cancelled publish run opens or comments on a `release-failure` issue, and the next run that works closes it. The ones to know:

- `tests/hashutil.test.js` pure unit tests of the hash logic across every hash shape.
- `tests/getcontext.test.js` loads real `gmail.js` into jsdom and asserts `getContext` for every state, including a thread opened from search.
- `tests/hotkeys.test.js` the integration suite. Loads ALL content scripts into jsdom via `helpers.tryLoadContentScripts`, dispatches real keydown events, and asserts real outcomes (cursor moved, row archived, reply-all reached, palette opened). This is where regressions get caught.
- `tests/key-behavior-sim.test.js` pure logic re-implementations plus source greps that pin selector strings and guard against known bad patterns.

Test rules:

- Test the fragile DOM-driving logic against fixtures that use the real verified selectors above. A fixture that mimics Gmail's actual reply flow beats a logic-only test.
- Keep fixtures synchronous. jsdom dispatchEvent is synchronous and `waitFor` probes synchronously first, so the whole click chain resolves without timers; tests stay fast and deterministic.
- `helpers.js` provides `tryLoad` (gmail only) and `tryLoadContentScripts` (full stack). Both return null if jsdom is missing, so the suite skips rather than hard-fails on a clean clone. The helper stubs `chrome`, overrides `getBoundingClientRect` so `isVisible` works, and stubs `scrollIntoView`.
- When you fix a bug, add the failing scenario as a test in the same commit.

Known gap: fixtures encode Gmail's current DOM. If Gmail renames a selector, tests stay green while production breaks, because jsdom cannot see real Gmail. Source-grep tests pin the selector strings so an accidental code change fails, but a Gmail-side rename is only caught by a periodic live smoke test, which does not exist yet (see pending work).

Live-testing safety: when testing against real Gmail, take no destructive actions on real mail (no archiving, deleting, sending, or discarding a non-empty draft). Read-only DOM inspection and opening an empty reply are fine.

## What works today

- Cmd+K command palette, fuzzy search over all actions. The key is remappable in Settings, and Cmd+K over selected text in the editor is left to Gmail's insert-link.
- Hotkeys and g-prefixed chords (g i inbox, g t sent, g d drafts, g a all mail, g h snoozed, etc.).
- Per-command key remapping via the options page (`keyOverrides` in storage); engine-special-cased keys are shown read-only.
- Account switching g0 through g8 to /mail/u/N, with palette entries labelled by email for EVERY signed-in account (auto-enumerated from the OneGoogle bar on Gmail and shared to Calendar; see "Account enumeration"). Manual "Configure accounts…" remains as an override/fallback.
- Calendar key: 0 opens a half-window calendar, 0 0 opens a new tab.
- Split-inbox tab bar with a gear config modal. Each tab is a saved Gmail search driving the hash router. Tab / `]` and Shift+Tab / `[` cycle the tabs, only when `tabs.canCycle()` and a list is showing (`onListPage`), and never while a search is being typed (`searchEditing`). Defaults: Inbox, Important and Starred, Other; "Reset to defaults" in the gear. Add/rename/remove, suggestion chips, persistence.
- List cursor and multi-select over rows. The cursor is always drawn, so the first `e` or `j` never acts on an unmarked row: `listnav.syncCursor` repaints it (without scrolling) whenever Gmail rebuilds the list. Shift+Arrow is an anchor-based range (Shift+Down grows, Shift+Up shrinks and deselects the row it leaves).
- Thread message navigation with j/k across message cards. Enter reply-alls. Escape exits an open reply first, then a second Escape goes back to the list. The colon key expands or collapses all messages.
- "Verify Gmail selectors (smoke check)" in the palette: probes the `gmail.SEL` registry for the current surface, toasts a pass/fail summary, details in the console. First diagnostic step for any "key does nothing" report.
- Failed actions toast "Gmail control not found: X" instead of silently eating the keystroke (paging excepted, see its caveat).
- List paging with Shift+N (next/older page) and Shift+P (previous/newer page) via `gmail.nextPage()`/`prevPage()`. Two pager flavors: All Mail / Sent / labels use the toolbar buttons `aria-label="Older"`/`"Newer"`; SEARCH RESULTS keep that toolbar in the DOM but HIDDEN and expose their own visible pager `aria-label="Next results"`/`"Previous results"`. `nextPage`/`prevPage` try Older/Newer first, then fall through to Next/Previous results (`exactButton` filters by visibility, so the hidden ones are skipped). After the page turns, `listnav.page(dir)` waits for the hash to gain/lose its `/pN` segment, then pins the new page to the TOP with the cursor on row one (Gmail otherwise leaves the scroll near the bottom). Engine-special-cased before the editable guard so it also works from search where Gmail keeps the search box focused (only leftover focus: while a search is being typed, N and P are letters). CAVEAT: a Priority ("Important first") / sectioned inbox has NO global pager (sections use "Show more messages", and `#inbox/p2` redirects back to `#inbox`), so paging is a harmless no-op in that view. Verified live Jun 2026: `#all` → `#all/p2`, `#label/<x>` → `/p2`, `#search/<q>` → `/p2` (the last via "Next results").

## Pending work

### 1. Split-inbox MVP polish (done)

`DEFAULTS.tabs` ships the agreed split: Inbox, "Important and Starred" (`in:inbox (is:important OR is:starred)`) and "Other" (`in:inbox -is:important -is:starred`), so together the two splits cover the whole Inbox and both clear with Archive. Verified live Dec 2026 (18-conversation inbox): nothing missing, nothing outside the inbox, but 2 long conversations showed in BOTH splits, because Gmail matches `is:important` and its negation per MESSAGE ("Important because previous messages in the conversation were important" leaves later messages unmarked). `-label:important`, `-in:important`, `-{…}` and `NOT` all behave the same, and search has no conversation-level negation, so this overlap is Gmail's and cannot be removed with a query; do not hide rows client-side to fake it. Users who saved tabs keep theirs. The gear modal has "Reset to defaults", a soft-cap hint past `tabs.SOFT_CAP` (7; more still save), and Save runs `tabs.cleanTabs` (trims names, drops empty rows, keeps the first tab per search, case and whitespace insensitive, and toasts how many duplicates it dropped). `]` and `[` cycle tabs alongside Tab and Shift+Tab: they are extra `defaultKeys` on the fixed `next-tab` / `prev-tab` entries and go through the ordinary matcher, so they act only in `inboxList` (a focused search box types them, a thread leaves them to Gmail). The AI Auto-Label layer stays out of scope (no AI in Keyline for now).

### 2. Live smoke test (done, two layers)

In-Gmail: the palette command "Verify Gmail selectors (smoke check)" runs `gmail.verifySelectors()` over the selector registry and toasts what is missing on the current surface. Outside: `npm run smoke:gmail:readonly` (Playwright, see `SMOKE.md`) probes the same names against real Gmail with a logged-in test profile. Both catch Gmail-side DOM renames the jsdom fixtures cannot.

### 3. Rename to Inbox Keys (done)

The product is Inbox Keys everywhere (was Open Superhuman; before that the internal namespace was a `CMDK` carryover). Current state: namespace `window.InboxKeys`, keymap global `InboxKeys_KEYMAP`, CSS prefix `inboxkeys-` (e.g. `inboxkeys-tab`, `inboxkeys-overlay`, `inboxkeys-cursor`), runtime message types `inboxkeys:...`, npm package `inboxkeys`, manifest name "Inbox Keys: Gmail command palette, hotkeys, split inbox & calendar". Done as one mechanical pass with `npm test` green. The repo directory is still `open-superhuman/` (renaming it is a user-side move; it breaks open editor sessions and remotes). The user-facing `Cmd+K` / `⌘K` shortcut text is the actual keystroke, not a brand name.

## Conventions

- No dashes or em-dashes as punctuation in prose.
- Concise over thorough. Direct answers over caveats.
- Real behavior over mocks in tests. Root-cause fixes over workarounds.
- Never add Claude as a co-author on commits or PRs.
- When in doubt about a Gmail interaction, drive the real control with realClick and the correct selector. Do not fight Gmail with synthetic keys.
