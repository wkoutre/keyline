# Security policy

Keyline runs inside Gmail and Google Calendar and clicks their own buttons for you. A bug that lets a web page or an email drive Keyline, reach its settings, or make it send, delete or reveal mail is a security bug.

## Reporting a vulnerability

Please report it privately, through GitHub (the repository's **Security** tab, **Report a vulnerability**) or by email to nick@simplyautomated.io. Don't open a public issue.

Include the Keyline version (on `chrome://extensions`), your browser and its version, and the steps that show the problem, with anything private removed.

Expect a reply within a week. Fixes ship in the next release, and the advisory credits you unless you ask otherwise.

## Supported versions

Only the latest release gets security fixes. The browser installs it by itself.

## How Keyline limits what it can do

- The only permission is `storage`; it runs only on `mail.google.com` and `calendar.google.com`.
- It makes no network requests and has no server. [PRIVACY.md](PRIVACY.md) says what it reads and keeps.
- One script (`src/content/account-bridge.js`) runs in the page's own world, to read the list of signed-in accounts. What it posts is checked again before anything is saved.
- Releases are built and submitted to the Chrome Web Store by GitHub Actions from `main`. No store credential is saved anywhere.
