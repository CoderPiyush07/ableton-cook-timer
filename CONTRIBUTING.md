# Contributing to Cook with Ableton

Thanks for stopping by. This is a small free Windows companion for Ableton Live
producers — plugin search, Focus Mode, a Key & BPM finder, Discord status, and
a timer that counts only focused Ableton time.

## Quick start

```bash
git clone https://github.com/CoderPiyush07/ableton-cook-timer.git
cd ableton-cook-timer
npm install
npm start        # run the Electron app (Windows recommended)
npm test         # logic tests, no Ableton needed
npm run dist     # build the Windows installer
```

The app itself targets Windows 10/11 (it watches the foreground window and
scans VST folders), but the logic tests run anywhere Node runs.

## Good first contributions

- Plugin-name spacing cases (`lib/plugin-search.js`) — add a failing name + test
- Key & BPM accuracy cases (`test/bench-keybpm.js`)
- Docs, screenshots, README fixes
- Issues labelled `good first issue`

## Ground rules

- Keep it zero-setup for producers: no accounts, no per-user developer setup,
  defaults that work on any Windows PC.
- No telemetry. Stats stay on the user's machine.
- Honest claims: Key & BPM detection is good, not perfect — don't oversell it.
- Small, focused PRs with a test where it makes sense.

## Reporting bugs

Open an issue with your Windows version, Ableton edition, what you did, and
what happened. Screenshots help a lot.

## License

MIT — see [LICENSE](LICENSE). Fork it, learn from it, ship your own thing.
If it helps your sessions, a ⭐ on the repo helps other producers find it.
