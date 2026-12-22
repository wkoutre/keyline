# Contributing to Keyline

Issues are welcome: [open one](https://github.com/wkoutre/keyline/issues/new/choose) for a bug or an idea. Only the maintainer's account can open pull requests here, but the code is MIT licensed, so you can fork it. [AGENTS.md](AGENTS.md) explains how the code is laid out and what is easy to get wrong; it is written for coding agents and reads fine for people.

## Build and test

There is no build step and the extension has no dependencies. Node 22 runs the tests.

```sh
cd extension
npm install   # jsdom, for the tests only
npm test
```

To run your copy, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `extension/` folder. [extension/SMOKE.md](extension/SMOKE.md) has the check against real Gmail. When you test on a real account, don't archive, delete or send anything you didn't create for the test.

## Pull requests

- Add the failing case as a test in the same pull request as its fix.
- The title is the line people read in the changelog, so write it for someone who uses Keyline. AGENTS.md says how to reword it or leave a change out when merging.
- Never bump the version or add a CHANGELOG file. Merging to `main` releases a change to the extension by itself.
- Drive Gmail's real controls, never fake key presses; Gmail ignores those.
- CI runs the tests and [zizmor](https://github.com/zizmorcore/zizmor) on every pull request. Actions are pinned to full commit SHAs, and Dependabot proposes updates after a week's cooldown.

## License

By contributing you agree your work is released under the [MIT license](LICENSE).
