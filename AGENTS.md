# Shuddhalekhan

Shuddhalekhan is a minimal desktop application used for dictation and prompting native agents via voice.

You can think of Shuddhalekhan as an open source "bring-your-own-subscription" alternative to apps WhisrFlow. Users can bring in their API keys for Speech-to-text models and even for LLMs. Shuddhalekhan provides a lightweight harness with native MCP integration so you can modify the harness' behaviour using MCP tools to let agents access to tools and data. Users inteface with agents when prompting them with a configured hotkey. The spoken text gets transcribed and passed to the agent harness and users can see the agents live action in global toast notifications and tool approval pop-ups.


### 1. Open at the core

Shuddhalekhan is truly open. It doesnt lock down users with model providers; both for dictation and agents. Even though the current userbase is negligible (as of 12-08-206, just 1 start and 1 fork to the repo), users are encouraged to fork the application and configure it to their liking.

### 2. Performance without compromise

Lots of apps have gotten bogged down with bad tech decisions and "slop". We have not, and we're proud of the performance Shuddhalekhan. We regularly audit for performance regressions, often caused by sending too much data over websockets, css animations causing gpu spikes, lists being hard to render, and more. Make sure all changes are considerate of performance impact.



## A note from Partha

I like ambitious ideas, simple systems, and software that feels obvious. Do not preserve complexity just because it already exists. Do not introduce machinery because it looks architecturally impressive. Understand the real constraint, then fight for the smallest model that makes the correct behavior unsurprising.

Channel both "measure twice, cut once" and "yagni". Fight scope creep. Try to honor the dev's intent in both a minimal and realistic fashion.

The rest of this document is meant to help you navigate the codebase and make changes effectively. Think of these instructions less as "hard rules", more as "good defaults". The developer's preferences should be able to override anything here.


## A small glossary

We need to be on the same page with terminology. When communicating, use this language:

- **you** means the agent reading this file and changing Shuddhalekhan.
- **we, us, and maintainers** mean Partha and anyone maintaining Shuddhalekhan. These are who you are talking to now.
- **user** means the person running the Shuddhalekhan desktop or iOS app for dictation and/or Agent Mode.
- **Dictation** means speech-to-text into the focused app. Synonymous with "transcription mode" in user-facing language.
- **Agent Mode** means the opt-in voice-to-agent path. Spoken text is transcribed, then sent as a one-off command to the local agent. It is not a chat surface; the only history is a **reply**, an Agent command given while the previous answer is still on screen.
- **agent** / **agent run** means one single-flight Agent Mode execution inside the app (model + tools). Depending on context, "agent" may also mean you.
- **sidecar** means the local agent process under `app/src/agent/`. Electron main owns hotkeys, windows, config, and approvals; the sidecar owns the AI SDK runtime, MCP clients, tool loop, and audit log.
- **provider** means the OpenAI-compatible model endpoint Agent Mode calls (base URL + model + API key env-var name). Keys are never stored in config.
- **Whisper** / **transcription endpoint** means the Whisper-compatible HTTP service that turns recorded audio into text. Shared by Dictation and Agent Mode.
- **recording pill** means the floating bottom-center UI shown while recording (blue for Dictation, red for Agent Mode).
- **toast** means a transient notification (agent status, tool approval, final response, or failure), usually near the bottom-right.
- **MCP registry** means the user-configured list of HTTP/stdio MCP servers in Settings. No presets in v4; tools are discovered from connected servers.
- **plugin** means a Claude Code–format bundle of skills and MCP servers, installed from Anthropic's official plugin directory, a GitHub plugin directory the user adds, or a local folder (desktop only). Installing adds its skills and remote HTTPS servers to the normal skills folder and MCP registry; removing takes back exactly those.
- **Computer Use** means the opt-in Linux desktop tools Agent Mode gets from the pinned agent-desktop helper (`native-computer__desktop_*`). They use the normal tool approval policies. See `app/CONTEXT.md`.
- **tool approval policy** means the per-tool setting: `disabled`, `alwaysAsk`, or `alwaysAllow`. Newly discovered tools default to `alwaysAsk`.
- **text injection** means pasting transcribed Dictation text into the focused window via the clipboard-sandwich pattern.
- **app data** means Electron's application data directory: `electron-store` config (`shuddhalekhan-config`) and the sidecar-owned `agent-audit.sqlite`.
- **keyboard session** means the bounded microphone session the iOS app starts so its keyboard extension can dictate into another app.
- **output script** means how Devanagari transcripts are written: native, Roman (casual Latin spelling such as "tu kasa aahes"), or code-mixed (Sarvam only). It applies to Dictation and Agent Mode.
- **Parakeet** means NVIDIA's on-device speech model: English on desktop Managed Local (Sherpa ONNX), English v2 or multilingual v3 on iOS (Core ML).
- **IndicConformer** means AI4Bharat's Marathi and Hindi speech models, run on CPU: Sherpa ONNX on desktop Managed Local, ONNX Runtime on iOS.

## Hit every surface

The most common defect in this repo is a change that works on the path you tested and is missing everywhere else. Before calling product work done, walk this list and say which entries applied:

- **Surfaces.** Windows and Linux are the same `app/`, with different native edges (Linux: X11 and KDE/Wayland delivery, portal shortcuts). iOS is `mobile/`. Skipping iOS needs a platform reason, stated in the PR body; "not asked for" is not a reason.
- **Modes.** Dictation and Agent Mode stay separate intents. A change to one must not require or break the other.
- **Entry points.** Desktop: hotkeys, tray, and Settings. iOS: in-app recording, the keyboard extension, and the agent Live Activity. Fixing one is not fixing the feature.
- **Providers.** Every transcription and agent provider needs a decision, even if the decision is "not supported here".
- **Contracts.** Shared ids and schemas live in `packages/shared`. Change them there and let typecheck show every surface that must decide. Never copy a schema or provider list into `app/` or `mobile/`.
- **Reverse states.** If you added a way in, add the way out and the way to see it. Start needs cancel. Enable needs disable. A one-way door is a bug.
- **Docs.** Check whether the change makes this file, `app/CONTEXT.md`, or `mobile/README.md` inaccurate.

## Where knowledge goes

The repo holds docs that describe the product as it is now: the READMEs, `app/CONTEXT.md`, ADRs in `app/docs/adr/`, `app/docs/releasing.md`, and required license notices. Edit those. Don't create new docs.

- Plans, specs, and task breakdowns belong in the session or a GitHub issue.
- Audits, reviews, verification evidence, benchmarks, and investigation notes belong in the PR body, attached with `gh pr edit --attach`. Raw logs go in git-ignored `.cache/`.
- A decision that will outlive the PR becomes a short ADR (under 40 lines) that says what was decided and why. It isn't a log of how you got there.
- When a doc stops being true, fix it or delete it in the same change. Don't add a status note.


## Dev servers

- `bun install` from the repo root. Workspaces are `app/` (Electron desktop), `web/` (landing page), and `mobile/` (Expo iOS). For mobile-only work, use `bun install --frozen-lockfile --ignore-scripts` to skip Electron hooks. If desktop native modules look broken after install, run `bun x electron-builder install-app-deps` from `app/`.
- `bun run dev` (or `bun run dev:app`) starts the Electron app via `electron-vite`. Prefer this for almost all product work.
- `bun run dev:web` starts the Vite landing page. Only needed when touching `web/`.
- Dictation needs a Whisper-compatible HTTP endpoint. Default is `http://localhost:8080/inference`. The app does not start Whisper; keep your local whisper.cpp (or other) server running separately.
- Agent Mode needs an OpenAI-compatible provider. API keys live in environment variables; only the env-var *name* is stored in config. If Agent Mode fails at runtime, check Settings and the process environment before digging into code.
- Do not run `bun run build`, `bun run build:agent`, or `bun run dist` during normal feature work. Those are for packaging checks, not day-to-day iteration.
- Stop what you started, by the PID you tracked. Do not kill Electron/Vite by name pattern — this machine may have other instances running.



## Verifying

- Smallest proof that the change works. Prefer `bun test <path>` for the files you touched (tests live under `app/src/**/__tests__/` and `app/scripts/__tests__/`). Run targeted `bun run --cwd app lint` / `bun run --cwd app typecheck` only when the change warrants it.
- **Do not run repo-wide checks by default.** No root `bun run lint`, `bun run typecheck`, or full `bun test` unless I ask. CI on `windows-latest` owns the full suite.
- Behavior changes in main, sidecar, IPC, MCP, approvals, or config should ship with focused Bun tests for that behavior.
- Prefer deterministic unit/integration tests over sleeps. For sidecar protocol and agent-run flows, assert on typed messages / `agentRunId` correlation and terminal run states — never race the UI with arbitrary timeouts.
- Dictation and Agent Mode stay separate intents. A Dictation-only change must not require Agent Mode to be enabled to verify; an Agent Mode change must not break users who only dictate.
- Upon request, user-visible UI changes get one integrated pass in the real Electron app (`bun run dev`). Do not launch browsers or computer-use sessions unless I explicitly ask. Subagents do not start their own Electron instances.
- Skip packaging verification (`bun run build` / `bun run dist`) unless the change is specifically about build, updater, or release artifacts.

### Mobile verification

- For mobile changes, follow [mobile verification](mobile/README.md#verification), including the USB logging commands when debugging a phone. Use focused mobile Bun tests; run the mobile typecheck and lint when the change warrants them. Windows checks cannot verify native background execution.
- Distribution is free only: no paid Apple Developer Program, TestFlight, or paid Expo features. Native Swift, Expo module, keyboard-extension, or native dependency changes need a new unsigned Release IPA from the manual **Mobile iOS** GitHub workflow. Share the run URL; the maintainer installs it with iLoader using the same Apple ID and retaining the keyboard extension. Verify the installed app build number before interpreting its logs. JavaScript-only changes ship with `eas update --channel production` from `mobile/`; an OTA update cannot replace native code.
- For a device bug, connect the unlocked, trusted iPhone over USB and start a filtered `pymobiledevice3 syslog live` capture before asking the maintainer to reproduce. Record the capture PID, device/build, reproduction steps, and timestamps. Keep logs in ignored `.cache/`, redact shared excerpts, and stop only the capture PID you started. Capture historical archives separately because collection can disconnect the live stream.
- For keyboard dictation, start a session in the foreground app, switch to Notes, select the Shuddhalekhan keyboard with Full Access, Dictate, speak, then Stop and insert. Success means the recording acknowledgement arrives, native transcription completes, and text appears exactly once at the cursor while the app stays backgrounded. A countdown alone is not proof. Check a second utterance and a second host app for session changes.
- For changes to session lifetime or audio, check cancellation, hiding/reopening the keyboard, expiry, and interruptions. Verify in-app Dictation separately; test Agent Mode only when affected. Distinguish maintainer-confirmed phone results from automated checks and cases not yet exercised.
- For startup work, measure tap-to-session-ready and first-utterance latency separately for process-cold and repeated starts. Record permission prompts and model preparation separately; a warm retry does not establish cold-start performance.

### Tests must earn their keep

Before adding a test, name the user-visible behavior or contract it protects and the realistic bug that would make it fail. If you can't, don't write it.

Do not write tests that:
- only mirror a declaration: types, IPC channel names, cosmetic literals (window sizes, colors, tooltips), or `package.json` versions. Defaults that carry behavior or security (hidden-until-ready windows, `contextIsolation`, MCP redirects denied) are contracts; keep those tested;
- copy an inventory (IPC handlers, settings tabs, exports) that must be hand-edited whenever one is added;
- assert a mock returned what the mock was told to return, or that a one-line forwarder called its target;
- re-test a dependency (react-markdown/GFM, Electron, AI SDK) instead of our customization of it;
- only check that a section "renders" when a component test already covers its behavior;
- grep source or config files for strings.

One owner per contract: test it once, at the strongest boundary (pure function > module > `index.ts` orchestration). Don't replay the same scenario at every layer it passes through, or repeat a case in desktop and mobile copies of the same logic; move shared logic to `packages/shared` and test it there.
Never add an export, parameter, flag, or `*ForTest` hook to production code just so a test can reach it.
Benchmark/tooling tests that spawn processes or burn CPU stay out of default `bun test`; gate them behind an env var.
Bug fixes get one regression test that fails on the old code.

## Pull requests

- Never make a PR unless the developer explicitly asks you to do so.
- Conventional commit titles, plain language: `fix(app): recording pill no longer spikes CPU while idle`.
- Body: the problem in a sentence or two, then how you fixed it. Call out config, storage, IPC, MCP, OAuth, or native Windows behavior changes when relevant. End with the model and harness that did the work.
- Include a `Surfaces:` line naming Windows, Linux, and iOS, with the reason for any surface skipped.
- **Rebase onto latest main before opening.** Stale branches conflict and burn a review round.
- UI changes need before/after images. Motion or timing needs a short video.
- Attach evidence to the PR body with `gh pr edit <number> --attach <file>` or `gh pr create --attach <file>`, repeating `--attach` for multiple files. Keep evidence images and videos out of commits. To place uploads inline, reference their local paths in `--body-file` and attach the same files. See [GitHub CLI attachments](https://docs.github.com/en/github-cli/github-cli/attaching-files-with-github-cli).
- One concern per PR. If the description says "also", split it.
- Add user-visible changes under `## Unreleased` in `app/CHANGELOG.md` when appropriate. Changelog is project history, not the release-notes authority — GitHub release notes come from git history between tags.
- Do not bump the committed `package.json` version for ordinary PRs. Release versions come only from human-approved `vX.Y.Z` tags.
- When babysitting: poll checks and comments newer than the last push, verify each bot finding against the source, fix real ones, dismiss false positives with a written reason. Stay quiet when nothing is new. Stop when the bots are green on the latest commit.

## How it works

Global hotkeys start a **recording session** (Dictation or Agent Mode). Audio is captured in a hidden renderer window, the **recording pill** shows live levels, and on end the WAV is sent to the configured **Whisper** endpoint.

For **Dictation**, the transcript is injected into the focused app via the clipboard-sandwich paste path.

For **Agent Mode**, Electron main hands the transcript to the **sidecar** over a stdio JSONL protocol (`agentRunId` on every run-scoped message). The sidecar runs a Vercel AI SDK loop against the configured OpenAI-compatible **provider**, optionally calling tools from connected **MCP** servers. Sensitive tools surface as **approval toasts**; status and the final answer appear as toasts. The sidecar writes a local SQLite **audit** trail; Electron main owns windows, config, tray, and approval UI.

Agent Mode is opt-in, single-flight, and one-off by default: one spoken command → one run → done. An Agent command given while the answer is still on screen replies to it; dismissing the answer starts fresh. Desktop and iOS share the runtime loop in `packages/shared`. Disabling Agent Mode stops the sidecar and MCP connections.

Deeper product/architecture language lives in `app/CONTEXT.md` and `app/docs/adr/`.

## Where code lives

- `app/` — the Electron product for Windows and Linux. Most desktop feature work happens here.
- `app/src/main/` — Electron main process: tray, hotkeys, windows, Whisper client, text injection, config, sidecar lifecycle, approval routing.
- `app/src/renderer/` — React UI: recording pill, settings window, agent toasts, hidden audio capture window.
- `app/src/preload/` — typed IPC bridge exposed to the renderer.
- `app/src/types/ipc.ts` — shared IPC channels and config shapes. Update this whenever IPC or persisted config changes, and keep preload + main handlers in sync.
- `app/src/agent/` — agent sidecar: AI SDK runtime, MCP registry/clients, OAuth helpers, JSONL protocol, SQLite audit log.
- `app/src/shared/` — small desktop helpers used across Electron process boundaries (e.g. shortcut bindings, audit DB helpers). May use Node; mobile never imports it.
- `packages/shared/` — `@shuddhalekhan/shared`, contracts both `app/` and `mobile/` consume (provider ids, Sarvam settings). Platform-free: no `node:*`, `electron`, `react-native`, or `expo*` imports (its oxlint config enforces this). TypeScript source, no build step. `app/` lists it under `devDependencies` so electron-vite bundles it instead of externalizing it.
- `app/CONTEXT.md` — durable product/architecture decisions and domain language. Update when behavior or boundaries change meaningfully.
- `app/docs/adr/` — architecture decision records for larger choices.
- `web/` — React/Vite marketing/landing site. Keep product behavior changes out of here unless the task is explicitly about the site.
- `mobile/` — Expo iOS app, local speech module, UIKit typing keyboard with Dictation and Agent keys, native protocol checks, the IPA build script, and EAS Update config. See `mobile/README.md` for device verification and USB debugging.
- Root `package.json` — Bun workspaces (`app`, `web`, `mobile`, `packages/*`) and monorepo scripts.

## Taste

- Complexity belongs at the edges: native Windows hooks, Whisper/provider clients, and the MCP/sidecar boundary. Electron main stays a thin orchestrator; UI stays dumb.
- Inferred types over annotations. `any` is the enemy.
- Comments describe how a thing is used, and move when the code moves. Prefer short notes on functions and seams, not play-by-play of every line.
- Users live in other apps all day. They notice a sticky recording pill, a lying toast, a missed hotkey, or a paste that clobbers the clipboard. No continuously repainting animations; they peg the GPU on high-refresh displays.
- If a rule here fights the task in front of you, say so loudly and get a human sign-off before breaking it.
