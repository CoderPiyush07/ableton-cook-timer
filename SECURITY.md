<!--
  Destination in the repo: SECURITY.md (top level, next to README.md)
  Before applying: enable private vulnerability reporting once in
  repo Settings -> Security, so the first reporting route below is true.
  That one click is step S1 in APPLY-CHECKLIST.md.
-->

# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| v1.6.1 (latest) | ✅ Yes |
| Older than v1.6.1 | ❌ No — please update first, then check if the issue still happens |

Only the latest release gets security fixes. This is a small project, so
fixes ship as a new release rather than as patches to old versions.

## Reporting a vulnerability

Found a security issue? Thank you — please report it privately first, so it
can be fixed before the details are public.

**Preferred route — GitHub private vulnerability reporting:**
Go to this repository's **Security** tab → **Report a vulnerability**.
Only you and the maintainer can see that report.

**If that button is not available:**
Open a GitHub issue titled `Security report — please contact me` with **no
exploit details** in it, and the maintainer will follow up with you through
GitHub to arrange a private exchange.

Please do **not** open a public issue containing exploit details, and please
do not publish details until a fix has been released.

No personal email address is published for this project; the two GitHub
routes above are the contact routes.

## What to include

- What you found, in plain words.
- The app version (for example v1.6.1) and your Windows version.
- Steps to reproduce it, if you have them.
- What an attacker could do with it, if you know.

## What happens next

- You will get a reply through GitHub as soon as the maintainer sees the
  report. This is a small project run by one person, so please allow a few
  days.
- If the report is accepted, a fix will ship in a new release and you will
  be credited in the release notes unless you ask not to be.
- If it is not a security issue, we will say so plainly and, with your
  permission, turn it into a normal public issue so it still gets fixed.

## Notes on this app

Cook with Ableton stores its stats locally on your PC and has no account
system and no in-app telemetry. Reports about the installer, the update
check, or plugin-folder scanning are especially welcome.
