<div align="center">

<img src="docs/images/banner.png" alt="Cook with Ableton — plugin search, Focus Mode, Key & BPM Finder, Discord status, and a timer that counts only focused Ableton time" width="100%">

<br>

[![Latest release](https://img.shields.io/github/v/release/CoderPiyush07/ableton-cook-timer?style=for-the-badge&label=version&color=b8e62e&labelColor=111111)](https://github.com/CoderPiyush07/ableton-cook-timer/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/CoderPiyush07/ableton-cook-timer/total?style=for-the-badge&label=downloads&color=b8e62e&labelColor=111111)](https://github.com/CoderPiyush07/ableton-cook-timer/releases)
[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011%2064--bit-111111?style=for-the-badge&labelColor=111111&color=b8e62e)](#install)
[![Free](https://img.shields.io/badge/free-no%20account-111111?style=for-the-badge&labelColor=111111&color=b8e62e)](#install)
[![Open source](https://img.shields.io/badge/open%20source-MIT-111111?style=for-the-badge&labelColor=111111&color=b8e62e)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/CoderPiyush07/ableton-cook-timer?style=for-the-badge&label=%E2%AD%90%20stars&color=b8e62e&labelColor=111111)](https://github.com/CoderPiyush07/ableton-cook-timer/stargazers)

### You opened Ableton for 3 hours. How much did you actually cook?

**Cook with Ableton** is a free Windows companion for Ableton Live producers. It counts only the time Ableton is actually focused — alt-tab and it pauses — and puts the tools you keep leaving your session for one shortcut away.

<br>

[![Download for Windows](https://img.shields.io/badge/⬇%20Download%20for%20Windows-b8e62e?style=for-the-badge&labelColor=b8e62e&color=b8e62e)](https://github.com/CoderPiyush07/ableton-cook-timer/releases/latest/download/Ableton-Cook-Timer-Setup.exe)
[![Get it on Microsoft Store](https://img.shields.io/badge/Get%20it%20on-Microsoft%20Store-111111?style=for-the-badge&labelColor=111111&color=222222)](https://apps.microsoft.com/detail/9NN0KN542V5Z)
[![Website](https://img.shields.io/badge/cookwithableton.web.app-111111?style=for-the-badge&labelColor=111111&color=222222)](https://cookwithableton.web.app)

<sub>Windows 10/11 · 64-bit · free · no account · no setup</sub>

</div>

<br>

<img src="docs/images/app.png" alt="Cook with Ableton main window — session timer, graph stats, session intentions, Plugins and Focus pills" width="100%">

---

## Features

### 🔍 Plugin search — `Ctrl+Shift+Space`

You didn't lose the idea. You lost it scrolling for a plugin.

While Ableton is focused, press **Ctrl+Shift+Space**, type a name, hit **Enter** — it opens. Fuzzy search over your installed **VST3/VST2 plugins + Ableton stock devices**, favourites first, caps and spacing ignored (`dun` finds DUNE 3).

### 🔒 Focus Mode — `Ctrl+Shift+F`

One ping becomes voice chat, voice chat becomes the evening. Focus Mode keeps **Ableton + your default browser** and bounces everything else away. Nothing is closed or killed — blocked apps are right where you left them. Starts OFF every launch, so it can never lock you out.

<img src="docs/images/focus-mode.png" alt="Focus Mode turned on — only Ableton and your browser are allowed" width="100%">

### 🎹 Key & BPM Finder — offline

Drop a song or sample in, get **tempo (0.1 BPM), key, Camelot code, relative key, scale notes, tuning and confidence** — with ranked candidates and half/double-time when it's unsure. Record from your mic or try the demo. Analysis runs fully on your PC; your audio is never uploaded.

### ⏱️ Focused-time timer + graph stats

Session, today, week and all-time — counted **only while Ableton is the focused window** (or switch to "while Ableton is open" for renders). Last 7/14-day graphs, today-by-hour, best day, streak. No fake hours.

### 🎯 Session intentions

Type one line before you cook — *"finish chorus drums"*. When you close Ableton: **Kept / Scrapped / Revisit**. See not just how long you cooked, but what actually survived.

### 💬 Discord status — zero setup

Keep the Discord desktop app open and your profile shows you're cooking in Ableton, with a live session timer and today's total. Alt-tab and it shows paused; close Ableton and it clears. No token, no developer setup — it's built in.

<table>
  <tr>
    <td width="42%" valign="top">
      <img src="docs/images/plugin-search.png" alt="Plugin search overlay — type a plugin name, Enter opens it" width="100%">
      <br><sub><b>Plugin search</b> — Ctrl+Shift+Space inside Ableton</sub>
    </td>
    <td width="58%" valign="top">
      <img src="docs/images/key-bpm.png" alt="Key & BPM Finder — 124.0 BPM, A minor, Camelot 8A, confidence and candidates" width="100%">
      <br><sub><b>Key &amp; BPM Finder</b> — offline, with confidence + candidates</sub>
    </td>
  </tr>
</table>

---

## Install

1. **[Download the installer](https://github.com/CoderPiyush07/ableton-cook-timer/releases/latest/download/Ableton-Cook-Timer-Setup.exe)** or get it from the **[Microsoft Store](https://apps.microsoft.com/detail/9NN0KN542V5Z)**.
2. Run it. It installs for your Windows user only — no admin needed — and adds Desktop + Start menu shortcuts.
3. Open Ableton. That's it, tracking just works.

> **SmartScreen warning?** The installer isn't code-signed yet, so Windows may warn on first run. Click **More info → Run anyway**. The Microsoft Store version doesn't have this step.

**Updates are automatic.** The app quietly checks after launch; when a new version exists, a banner offers **Update now → Restart to update**. Your stats and settings are always preserved.

---

## Shortcuts

| Shortcut | What it does | Where |
|---|---|---|
| `Ctrl+Shift+Space` | Open plugin search | While Ableton is focused |
| `Ctrl+Shift+F` | Toggle Focus Mode | Anywhere |
| `↑` `↓` + `Enter` | Pick a plugin and open it | In plugin search |
| `Esc` | Close plugin search | In plugin search |

---

## Privacy

Your stats and settings live in a small file on your PC (`%APPDATA%\Ableton Cook Timer`) and are never uploaded. No account, no in-app telemetry. The app only talks to the network to check for updates and to fetch the Discord app icon for your profile status. Full details: [privacy policy](https://cookwithableton.web.app/privacy.html).

---

## FAQ

<details>
<summary><b>Why does the timer pause when I alt-tab?</b></summary>
<br>
That is the default <b>Focused only</b> mode: the timer counts only while Ableton is the foreground window, so time in a browser or chat does not count as session time. If you want renders and exports to count while you work in another app, switch the timer to <b>While Ableton is open</b>. It then keeps counting for as long as Ableton stays open, even when another window is in front.
</details>

<details>
<summary><b>Which Ableton versions does it work with?</b></summary>
<br>
Ableton Live Intro, Lite, Standard and Suite — any version. If Ableton is the focused window, it counts.
</details>

<details>
<summary><b>Does plugin search really open the plugin?</b></summary>
<br>
Ableton has no external plugin API, so the app types the name into Ableton's own browser search and opens the first result for you — invisibly, no copy-paste on your side. If that ever picks the wrong thing, untick "Auto-open first result" in the search box and it just searches.
</details>

<details>
<summary><b>Is the Key & BPM Finder 100% accurate?</b></summary>
<br>
No tool is, on every song. That's why it shows confidence scores, ranked candidates and half/double-time options — when it's unsure, it says so instead of guessing quietly. Relative major/minor is the classic trip-up; check the candidates there.
</details>

<details>
<summary><b>Discord status isn't showing. Why?</b></summary>
<br>
The Discord <b>desktop</b> app must be running (the browser version can't do Rich Presence), and Discord Settings → Activity Privacy → "Share your detected activities with others" must be ON. Tracking works the same either way.
</details>

<details>
<summary><b>Will Focus Mode close my apps?</b></summary>
<br>
Never. It bounces you back to Ableton; everything else stays open exactly as you left it. Ctrl+Shift+F turns it off instantly, and it starts OFF on every launch.
</details>

<details>
<summary><b>Where did my stats go when I closed the window?</b></summary>
<br>
Closing hides the app to the system tray so tracking keeps going. Right-click the tray icon → Quit to fully exit. Stats are saved on your PC and survive updates and reinstalls.
</details>

## Open source — help build it

Cook with Ableton is **open source (MIT)** — the code is public and you are
welcome to improve it.

New to open source? Start with a
[good first issue](https://github.com/CoderPiyush07/ableton-cook-timer/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
These are small tasks picked for first-time contributors: the FAQ and
translation ones need no setup at all, just GitHub in your browser, and the
test-case one runs anywhere Node runs. No Windows or Ableton needed for
those.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the 3-step version
(claim an issue → make the change in your fork → open a pull request).

---

<div align="center">

**[cookwithableton.web.app](https://cookwithableton.web.app)** · [Microsoft Store](https://apps.microsoft.com/detail/9NN0KN542V5Z) · [Releases](https://github.com/CoderPiyush07/ableton-cook-timer/releases) · [@cookwithableton](https://www.instagram.com/cookwithableton)

<sub>Made by Piyush for producers who'd rather finish songs than scroll folders. MIT licensed.</sub>

</div>

