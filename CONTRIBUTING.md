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

## Your first contribution (3 steps)

New here? This is the whole process. No question is too small — ask in the
issue comments.

1. **Pick and claim an issue.**
   Browse the [good first issues](https://github.com/CoderPiyush07/ableton-cook-timer/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
   (small tasks picked for newcomers) and comment `I'll take this` on the one
   you want. Claiming just means leaving that comment, so two people don't
   do the same work. Wait for a thumbs-up or a reply before you start if the
   issue looks busy; if nobody replies in a couple of days, go ahead anyway
   and say so in a comment.
2. **Make your change in your own copy.**
   Click **Fork** (top-right of the repo page). A fork is your own copy of
   the project where you can change anything safely. Make the change there.
   Docs changes can be done entirely in GitHub's web editor — open the file
   in your fork, click the pencil icon, edit, and save. No install needed.
   If you are working on your own computer, a branch (a named line of work
   inside your copy) keeps things tidy: `git checkout -b fix-short-name`.
3. **Open a pull request.**
   In your fork, click **Contribute → Open pull request**. A pull request
   (PR) just means "here's my change, please merge it". Say what you changed
   in one or two lines and link the issue with `Closes #<number>`.
   Small is perfect. One issue per PR.

### Do I need Windows or Ableton?

- **Docs, translations, FAQ, and test-case PRs: no.** They can be done in
  GitHub's web editor or anywhere Node runs (`npm test`).
- **Plugin overlay and Focus Mode changes: yes** — a Windows PC with
  Ableton Live, because that behaviour only exists there. The issue will
  say so when this applies.

### What happens after I open a PR?

We aim to reply to every PR within a few days. A reviewer may ask for a
small change — that is normal, not a rejection. If your PR sits longer than
a few days with no reply, comment and poke us; it is not ignored, it is
just a small project.

### Stuck or unsure?

Comment on the issue and say where you got stuck. "I tried X, then Y
happened" is the most helpful thing you can write. Being stuck is not a
failure — it usually means the issue description needs improving, and
telling us helps the next person too.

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
- Be kind and specific — see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- Found a security issue? Don't open a public issue with details — see [SECURITY.md](SECURITY.md).

## Reporting bugs

Open an issue with your Windows version, Ableton edition, what you did, and
what happened. Screenshots help a lot.

## License

MIT — see [LICENSE](LICENSE). Fork it, learn from it, ship your own thing.
If it helps your sessions, a ⭐ on the repo helps other producers find it.
