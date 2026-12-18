# Shuddhalekhan

Voice Dictation and voice-to-agent for Windows, Linux (`app/`, Electron) and iOS (`mobile/`, Expo). Users bring their own speech and LLM providers; nothing locks them to one. Performance is a feature: no idle CPU or GPU cost, no oversized IPC payloads, no lists that render everything.

From Partha: I like ambitious ideas, simple systems, and software that feels obvious. Don't preserve complexity because it exists, and don't add machinery because it looks impressive. Find the real constraint, then the smallest model that makes the correct behavior unsurprising. Measure twice, cut once; YAGNI. If a rule here fights the task, say so loudly and get sign-off before breaking it.

## Words

- **Dictation**: speech to text pasted into the focused app ("transcription mode" in UI copy). **Agent Mode**: opt-in, one-off voice command to a local agent; its only history is a **reply** to the answer still on screen.
- **sidecar**: the agent process in `app/src/agent/`. Electron main owns hotkeys, windows, config and approvals; the sidecar owns the AI SDK loop, MCP clients and the audit log. Desktop and iOS share the loop in `packages/shared`.
- **provider**: an OpenAI-compatible model or a transcription engine (Managed Local, Whisper-compatible endpoint, cloud). Keys come from env vars, ChatGPT sign-in or the OS-encrypted credential vault, never plaintext config.
- **Computer Use**: opt-in desktop Agent Mode tools backed by a private cua-driver MCP process. Follow upstream’s stable channel (plain X.Y.Z tags even when GitHub marks them prerelease), verify SHA256SUMS, disable telemetry and driver updates, and enforce the reviewed tools in both the app and driver policy. Linux uses X11 or XWayland. iOS has no sidecar.
- **Browser Use**: opt-in Agent Mode capability beside Computer Use that drives the **agent browser**, a Chrome profile the agent owns, never the user's own browser or sign-ins. Desktop only; needs Google Chrome. A **browser session** lasts for one command and its replies. A **site approval** lets the agent act on one site (and its subdomains) for that session; browser tools have site approvals instead of tool approval policies.
- **recording pill** (blue Dictation, red Agent), **toast**, **tool approval policy** (`disabled`, `alwaysAsk`, `alwaysAllow`; new tools start at `alwaysAsk`), **output script** (native, Roman, code-mixed Devanagari), **keyboard session** (iOS app mic session the keyboard extension dictates through).

## Hit every surface

The most common defect here is a change that works on the path you tested and is missing everywhere else. Before calling product work done, say which of these applied:

- **Surfaces**: Windows, Linux (X11, KDE/Wayland, portal shortcuts), iOS. Skipping iOS needs a platform reason; "not asked for" is not one.
- **Modes**: Dictation and Agent Mode stay separate intents. A change to one must not require or break the other.
- **Entry points**: desktop hotkeys, tray and Settings; iOS in-app recording, keyboard extension and Live Activity.
- **Providers**: every transcription and agent provider gets a decision, even "not supported here".
- **Contracts**: shared ids and schemas live in `packages/shared`. Change them there and let typecheck show every surface that must decide. Never copy them into `app/` or `mobile/`.
- **Reverse states**: start needs cancel, enable needs disable, and both need a visible state.
- **Docs**: fix or delete any doc the change makes untrue (`AGENTS.md`, READMEs) in the same change.

## Running and verifying

- Before debugging code, check the active providers in Settings. A Whisper-compatible provider needs a server you run (default `http://localhost:8080/inference`); an env-var key must be in the process environment.
- Mobile-only work: `bun install --frozen-lockfile --ignore-scripts`. Broken desktop native modules: `bun x electron-builder install-app-deps` in `app/`.
- Verify with the smallest proof: `bun test <path>` for what you touched; ask before a full-suite `bun test`. Behavior changes in main, sidecar, IPC, MCP, approvals or config ship with focused tests; bug fixes get one regression test that fails on the old code. Assert on typed messages and terminal states, never on sleeps.
- Launch the real app (`bun run dev`) only when asked. Subagents never launch Electron. Stop only processes you started, by PID.
- iOS: follow [mobile verification](mobile/README.md#verification). Distribution is free only (no paid Apple program, TestFlight or paid Expo); native changes need a new IPA from the manual Mobile iOS workflow, JS-only changes ship with `eas update`.

## Tests earn their keep

Name the user-visible behavior a test protects and the realistic bug that would fail it, or don't write it. No tests that mirror declarations or copy inventories, assert a mock's own return value, re-test a dependency, or grep source. Test each contract once at its strongest boundary; shared logic moves to `packages/shared` and is tested there. Never add an export, parameter or flag to production code just for a test. Tests that spawn processes or burn CPU are gated behind an env var.

## Changes and PRs

- Make a PR only when asked. One concern per PR; rebase onto latest main first. CI requires a conventional-commit title and a `Surfaces:` line naming Windows, Linux and iOS.
- The Perf check runs main and the PR (`app/scripts/perf/`): model-request, sidecar-to-main and MCP request bytes and counts fail it when they grow more than 5% or main can't run that layer; Dictation and sidecar times are reported. Find the cause, or ask Partha for the `perf-regression-accepted` label and re-run the job.
- PR body: the problem, the fix, and any config, storage, IPC, MCP, OAuth or native behavior change. UI changes attach before/after images (motion: a short video) with `gh pr edit --attach`; keep evidence out of commits. End with the model and harness that did the work.
- User-visible changes go under `## Unreleased` in `app/CHANGELOG.md`.
- A decision that outlives the PR goes in the commit message; if it constrains future work, make it a test or lint, not a doc.

## Taste

Complexity belongs at the edges (native hooks, provider clients, the MCP/sidecar boundary); Electron main stays a thin orchestrator and UI stays dumb. Prefer inferred types. Comments say how a thing is used. Users notice a sticky pill, a lying toast, a missed hotkey or a clobbered clipboard before anything else.
