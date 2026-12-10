# Testing the live view spike on Linux

This spike adds the agent browser's live view and take-over to the runtime shell (spec: issue #323). It is hidden
behind an env var until Settings has a switch. Launch the real app only when the user asks you to. Subagents never
launch Electron.

## Prerequisites

- Google Chrome on `PATH` as `google-chrome-stable` or `google-chrome`. Chromium and Edge don't count.
- Linux x64 or arm64. On first launch the app downloads the agent-browser 0.45.0 helper (about 23 MB) into
  `<app data>/browser-use/`.
- Agent Mode on, with a provider that supports tool calls. Check Settings first.

## Run

```sh
cd app
SHUDDHALEKHAN_BROWSER_USE=1 bun run dev
```

Setup problems print to the terminal: `Browser Use needs Google Chrome installed.`,
`Browser Use has no helper for this platform.` or `Browser Use could not start: …`.
To watch a real Chrome window next to the live view, add `SHUDDHALEKHAN_BROWSER_HEADED=1`.
To drive the windows over CDP, use the `verify-shuddhalekhan` skill.

## What to check

Note the session type (`echo $XDG_SESSION_TYPE`, plus the desktop) for every result. KDE Wayland is the open question.

1. **Watching.** Give an Agent command that names a website, such as "open wikipedia.org and read me today's
   featured article". A search-shaped question ("find the opening hours of…") goes to a web search MCP server if one
   is connected. Approve the browser actions it asks for. After the first browser call the page appears above the
   agent card. If it doesn't, check Agent History: the run's tools must include `native-browser__browser_*`.
   - The live view never takes focus: typing in another app keeps going there.
   - The shell stays above other windows.
2. **Take-over.** Ask for something behind a sign-in ("log into my Gmail and read my last unread email"), then click
   the page.
   - The card becomes "Agent browser · You're in control" with a Hand back button; the run ends with "You took over
     the agent browser…".
   - Within a few seconds a normal Chrome window opens on the same page. Typing, paste and passkeys work there as in
     any Chrome. It's the agent's own profile, so your saved passwords aren't in it.
3. **Hand back.** Press "Hand back", or speak a reply. The Chrome window closes and the agent continues hidden on the
   same page, still signed in (a reply carries on from there).
4. **Ending.** Each of these closes Chrome and the live view:
   - dismissing the card;
   - cancelling a run;
   - a new command (not a reply);
   - 5 minutes idle;
   - quitting the app.
   Check for leftover processes with `pgrep -fa 'agent-browser|chrome.*browser-use'`.
5. **Cost.** While the live view is hidden, CPU should be idle; frames only flow while something acknowledges them.
   Check main and Chrome in `top` with the card shown, then hidden.
6. **Beside the user's Chrome.** Run with your own Chrome open. The agent uses its own profile and never your logins.

## Known gaps in the spike

- Actions still ask per tool. Site approvals aren't built yet.
- No Settings switch, download progress, "Open agent browser" or "Clear agent browser data".

Report results on issue #323 with the session type, what worked, and screenshots or a short video of anything wrong.
