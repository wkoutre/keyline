# Keyline

[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/ndemgnbgodahfbbachpcefknleljgboj?label=Chrome%20Web%20Store)](https://chromewebstore.google.com/detail/ndemgnbgodahfbbachpcefknleljgboj)
[![Users](https://img.shields.io/chrome-web-store/users/ndemgnbgodahfbbachpcefknleljgboj)](https://chromewebstore.google.com/detail/ndemgnbgodahfbbachpcefknleljgboj)
[![Rating](https://img.shields.io/chrome-web-store/rating/ndemgnbgodahfbbachpcefknleljgboj)](https://chromewebstore.google.com/detail/ndemgnbgodahfbbachpcefknleljgboj/reviews)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/ndemgnbgodahfbbachpcefknleljgboj)** (free)

Superhuman-speed Gmail, without giving anyone your email.

Keyline is a fork of [Inbox Keys](https://github.com/hadijaveed/inbox-keys) by Hadi Javeed (MIT). It carries fixes that aren't merged upstream yet, starting with [hadijaveed/inbox-keys#2](https://github.com/hadijaveed/inbox-keys/pull/2), which fixes "Gmail control not found: Archive" in a freshly opened conversation by priming Gmail's unlabeled toolbar buttons before looking them up. Internal identifiers (`inboxkeys` CSS classes, storage keys) are left as-is so upstream changes merge cleanly.


Keyline is a **Cmd+K command palette**, **keyboard shortcuts**, **split-inbox tabs**, **fast account switching**, and a **unified calendar layer** for Gmail and Google Calendar, shipped as a zero-dependency Chrome extension (Manifest V3). Install it, press `Cmd+K` in Gmail, and every action is a keystroke away.

## Why you'd want this

Superhuman costs $30/month and works by reading your entire mailbox through the Gmail API on their servers. Keyline gives you the part that actually makes you fast, the keyboard-first workflow, for free, with a design that makes reading your mail impossible:

- **No Gmail API.** It never authenticates against your mail. There is no OAuth screen because there is nothing to grant.
- **No server, no analytics, no AI.** Nothing leaves your browser. There is no backend to trust because there is no backend.
- **One permission: `storage`.** That's your settings, kept in the browser (and carried between your computers by the browser's own sync, if you have it on), plus host access so the content scripts can run on Gmail and Calendar. You can verify this in `manifest.json` in about ten seconds.
- **No build step, no dependencies.** The code that runs is the code in this repo. Auditing the whole extension is an afternoon, not a project.

Everything works by driving Google's own UI from content scripts: the same buttons you would click, clicked faster. Keyline never reads, sends, or stores your mail or calendar events.

## Features

- **Command palette (`Cmd/Ctrl+K`)**: fuzzy-search every action: compose, triage, jump to any folder, tab, or account, run anything.
- **Hotkeys and chords**: `c` compose, `e` archive, `r` reply, `Enter` reply-all, `f` forward, `s` star, `h` snooze, `x` select, `/` search, plus `g`-chords (`g i` inbox, `g t` sent, `g d` drafts, `g a` all mail, `g h` snoozed).
- **Instant reply and forward**: `r` reply, `a` reply all and `f` forward also work straight from the inbox list: Keyline opens the conversation under the cursor and starts the draft in one keystroke.
- **Remind me if no reply**: `Shift+H` (in a conversation or on a list row, typically right after you send) picks a day (1, 2, 3 days, a week, or type `4` or `fri`). Keyline snoozes the conversation in Gmail until then; Gmail brings a snoozed conversation back as soon as someone replies, so it only resurfaces on that day if nobody did. No server, no new permission.
- **Undo send**: right after sending, `Cmd+Z` (outside a text field) clicks Gmail's own Undo, and a countdown chip shows how long you have. Set the window from Cmd+K ("Undo send window: 5 / 10 / 20 / 30 seconds"): Keyline changes Gmail's own Undo Send setting, so Gmail holds the message. No server, no extra permission.
- **Snooze and schedule-send presets**: `h` (snooze) and `Cmd+Shift+Enter` in a draft (schedule send) open a quick picker: later today, tomorrow morning, Monday, or type a time like `fri 3pm`, `dec 3 9am` or `in 2h`. Keyline enters the time in Gmail's own "Pick date & time" dialog, so Gmail does the snoozing and scheduling.
- **Remappable keys**: every non-engine shortcut can be rebound from the settings page or the in-Gmail config modal. Collisions are detected; built-ins show read-only.
- **Split-inbox tabs**: a tab bar over Gmail where each tab is any Gmail search (`in:inbox is:unread`, `label:Clients`, `from:boss@x.com`, `category:updates`). Starts as Inbox, Important and Starred, and Other. `Tab`/`Shift+Tab` (or `]`/`[`) cycle. One-click preset suggestions, gear modal to edit, Reset to defaults. Gmail renders the lists itself via its own hash router.
- **List navigation**: keyboard cursor over the thread list, `j`/`k` movement, `x` multi-select, anchor-based `Shift+Arrow` range select, `Shift+N`/`Shift+P` paging that lands you at the top of the new page, `g g`/`Shift+G` top and bottom.
- **Thread navigation**: `j`/`k` between conversations, arrows across message cards, `o` expand/collapse, `:` expand all, `Enter` reply-all, `Escape` exits a reply first, then returns to the list with your cursor and scroll position restored.
- **Link hints**: `w` puts a short letter label on every link, button, tab and conversation row on screen; type the letters and Keyline clicks it (`Shift` on the last letter opens a link in a new tab, `Esc` cancels). Gmail without the mouse.
- **Contact sidebar**: `i` opens a panel about whoever you're reading (or have the cursor on): name, email, photo, who else is on the thread, your recent conversations with them, and one click to search all mail with them or their domain. Recent conversations come from the lists Gmail has already shown in that tab, kept in memory only.
- **Copy email link**: `Shift+C` (in a conversation, or on the list row under the cursor) copies a link that opens that conversation for the right account, on any computer where you're signed in to it. Paste it in a doc, a task or a chat. Also in `Cmd/Ctrl+K` as "Copy email link".
- **Account switching**: `g 0` through `g 8` jump straight to `/mail/u/N/`. Every signed-in account shows up in the palette by email, auto-detected, no setup.
- **Calendar key**: `0` opens Google Calendar beside Gmail, `0 0` opens it in a new tab, always for the account you are in.
- **Themes**: five looks for every Keyline surface (palette, cheat sheet, toasts, tab bar, settings, Calendar overlay): Keyline (default), Clay (Claude-inspired), Mono (Codex-inspired), Aurora (Gemini-inspired) and Plush (family.co-inspired). Each follows your system light or dark mode. Pick one in Settings, the in-Gmail settings Appearance tab, or by typing "theme" in `Cmd/Ctrl+K`. It syncs with your other settings.
- **Unified calendar layer**: on Google Calendar, `Cmd/Ctrl+K` opens a layer palette to toggle or focus any calendar, switch accounts, and add more sources, plus single keys (`c` create, `t` today, `←`/`→` (or `j`/`k`) previous/next, `d`/`w`/`m` day/week/month). Two simple add flows pull everything into one view: to add another Google account's calendar, Keyline opens Calendar's own "Subscribe to calendar" pane in a new tab and keeps a short guide open with a Refresh button; to add an Outlook/iCal calendar, paste its published `.ics` link. The merge is Google's own (calendar subscription and sharing); Keyline just drives the UI and reads no event data.

## Install

### Chrome Web Store

**[Add Keyline to Chrome](https://chromewebstore.google.com/detail/ndemgnbgodahfbbachpcefknleljgboj)**. Free, and it works in any Chromium browser (Chrome, Edge, Brave, Arc, Dia). For the smoothest behavior, turn Gmail's own shortcuts on: Gmail Settings, See all settings, Keyboard shortcuts on.

### From source (2 minutes)

1. Clone this repo.
2. Open `chrome://extensions`, toggle **Developer mode** on.
3. Click **Load unpacked** and select the `extension/` folder.

Same code as the store build; there is no build step to diverge.

## For developers: why this repo is worth reading

Gmail's DOM is undocumented, minified, and shifts under every extension that touches it. Google also actively ignores synthetic input: dispatching a fake `j` keydown does nothing, and many controls reject a bare `.click()`. Building something reliable on top of that is the actual engineering here, and the patterns transfer to automating any hostile web UI:

- **Never synthesize keystrokes.** Gmail's keyboard router drops untrusted events. Every action drives a real Gmail control through a full pointer gesture (`pointerover → pointerdown → mousedown → pointerup → mouseup → click`), see `gmail.realClick`.
- **Hash routing first.** Navigation, tabs, and account switching ride Gmail's own URL router (`#inbox`, `#search/<query>`, `/mail/u/N/`), the most stable hook Gmail exposes. Those features survive any redesign.
- **One selector registry.** Every load-bearing DOM hook lives in `gmail.SEL` (and `gcal.SEL` for Calendar). The palette command **"Verify Gmail selectors (smoke check)"** probes the registry live and names exactly what moved if Gmail changes.
- **A context classifier gates every key.** `getContext()` resolves palette > modal > compose > thread > list > search, so shortcuts only fire where they make sense and never steal your typing.
- **Loud failures.** If a control goes missing, you get a toast naming it, never a silently eaten keystroke.
- **Structural fallbacks.** The two most load-bearing selectors (`tr.zA` rows, `[data-message-id]` messages) have shape-based fallbacks, so a Gmail class rename degrades gracefully instead of killing navigation.
- **Real tests.** Nine jsdom suites dispatch real keydown events against fixtures built from verified Gmail selectors, plus a Playwright smoke test against live Gmail (`npm run smoke:gmail:readonly`).
- **Reading a page-world global from a content script.** Account enumeration finds the signed-in account list inside Gmail's minified `window.gbar` by crawling for the *shape* of the data (an array of objects that each own an email string) rather than key names that change every build, then hands it across the world boundary with a validated `postMessage`. See `src/content/account-bridge.js`.

## How it works

```
extension/
  manifest.json            MV3 manifest (only the "storage" permission)
  src/shared/              hash helpers + the shortcut catalog (shared with options)
  src/content/
    gmail.js               the core: selector registry, realClick, context classifier
    listnav.js             list cursor, multi-select, paging, position restore
    threadnav.js           message-card cursor inside a conversation
    tabs.js                split-inbox tab bar + config modal
    commands.js            command registry (single source for palette + hotkeys)
    palette.js / hotkeys.js  the Cmd+K overlay and the key/chord engine
    account-bridge.js      MAIN-world reader for the signed-in account list
    gcal.js / gcal-ui.js   the Google Calendar driver and its palette + keys
  src/popup/  src/options/  toolbar popup and the settings page
  src/background/          MV3 service worker (message relay)
```

Two principles explain most of the code:

1. Gmail ignores synthetic keyboard events, so Keyline never fakes keystrokes. Every action drives a real Gmail control through a full pointer gesture (`gmail.realClick`).
2. A context classifier (`getContext()`) gates every shortcut (palette, modal, compose, thread, list, search), so keys only fire where they make sense and never steal your typing.

## Develop and test

No build step. Edit a file, refresh the extension card, reload Gmail.

```bash
cd extension
npm install        # jsdom, dev only
npm test           # unit, context classifier, full keyboard integration
```

Read `AGENTS.md` for the working guide (architecture, fragile areas, conventions) and `extension/SMOKE.md` for the live smoke test setup.

## Limitations

- English Gmail UIs only for label-matched actions today. Navigation works in any locale; to help with yours, [open an issue](https://github.com/wkoutre/keyline/issues/new/choose) with the label strings from `gmail.js` translated.
- Gmail redesigns can still move things. The verify command and the smoke test exist to make those one-minute fixes instead of mysteries.
- The half-screen calendar needs pop-ups allowed for `mail.google.com`.

## Roadmap

- Default split-inbox preset (Inbox / Important and Starred / Other) with `[` `]` cycling.
- Localized label matching.
- Firefox (MV3) packaging.

## Support Keyline

Keyline is free and has no ads, accounts or upsells. If it saves you time:

- **[Leave a review](https://chromewebstore.google.com/detail/ndemgnbgodahfbbachpcefknleljgboj/reviews)** on the Chrome Web Store. It's the main way other people find it.
- **Share it** with someone who lives in Gmail (Cmd+K, then "Share Keyline" copies the link).
- **[Open an issue](https://github.com/wkoutre/keyline/issues/new)** for bugs and feature ideas. I read every one and usually ship fixes within days.
- Star the repo.
- **Leave a tip** if you'd like: [PayPal](https://www.paypal.com/donate/?business=nick.koutrelakos%40gmail.com&currency_code=USD&item_name=Support%20Keyline) or Zelle to (443) 878-8819. Also in the toolbar popup under Donate.

## License

MIT, see [LICENSE](LICENSE). Original work copyright Hadi Javeed; fork changes copyright Nick Koutrelakos.
