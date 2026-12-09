# Browser use: findings

This branch (PR #321) is exploratory. It collects what we learned; implementation PRs take pieces from it.
Every number is from `app/scripts/cu-bench` (web suite) on Windows, gpt-6-luna high, 3 trials per task, local
sites on 127.0.0.1 graded from what the site recorded or from the answer. Reproduce with
`bun scripts/cu-bench/bench.ts run --suite web [--observation text|hybrid] [--disable browser_eval]`.

## 1. Observation: text, not hybrid

| | text | hybrid |
|---|---|---|
| Original 5 tasks | 15/15, 8.9k tokens/pass | 15/15, 14.0k |
| 10 tasks (5 original + 5 realistic) | **23/30**, **9.0k** tokens/pass | 21/30, 14.1k |

Tokens/pass = median cost tokens per passing run, cached input at 10%.

- The accuracy gap is noise (95% CIs overlap); cost is not: hybrid is ~1.5x the tokens for nothing.
- Hybrid fails on content that isn't on screen: forum "View 3 more comments" missed 2/3; it played a reaction video
  instead of the talk 3/3.
- No task needs pixels (maps, canvas charts, "the red thumbnail"). If those matter, add an on-demand screenshot tool
  to text mode rather than keeping a mode that pays for an image every step.

## 2. Long pages: expose eval (`browser_eval`)

A 900-comment thread (74 KB of text, over the 64 KiB result cap), text mode:

| | without eval | with eval |
|---|---|---|
| Find one user's comment | 1/3, 19.8k tokens, 68 s | **3/3, 14.1k, 27 s** |
| Count commenters reporting >= 35 kmpl | 0/3 (answered 262, ~300, 294; truth 287), 67.4k tokens | **3/3, 13.2k, 31 s** |

- The model wrote the scripts we hoped for, e.g. `[...document.querySelectorAll('#comments .comment')]` + filter +
  count, returning a count and three samples instead of the page.
- It picks eval only where it helps: used on forum, shop and long-thread tasks, never on short pages. The original
  10 tasks went 25/30 with eval available against 23/30 without (noise-level, no regression).
- Prototype here: `browser_eval` -> agent-browser `agent_browser_eval` (`script`, 10 s timeout), `alwaysAsk` by
  default (new tools start there); results over 64 KiB are refused with "return less", not truncated.
- Prior art, T3 Code `preview_evaluate`: expression sent unwrapped to CDP `Runtime.evaluate` in the page's main world,
  `returnByValue`, top-level await (retries with `replMode`), 64,000-byte result cap enforced by rejecting,
  `Runtime.terminateExecution` on timeout. No per-call approval: safety is an isolated profile per agent tab and
  agent/human tab ownership (the agent is locked out while a human drives the tab).
- Open question for the implementation: default policy. `alwaysAsk` per the repo rule makes every filter a prompt;
  `alwaysAllow` like T3 Code needs Partha's sign-off. Exfiltration risk is the same as `browser_open` (both can send
  page data to any URL), and the profile is the agent's own.

## 3. Text snapshot hides page text

`browser_snapshot` calls agent-browser with `compact: true` and its default `interactive: true`, so it returns
controls only. On the 900-comment thread it returned 357 bytes (title and buttons, no comments) and the agent
concluded "the thread only shows a preview". Text mode passes elsewhere only because the model reaches for
`browser_get_text`. agent-browser 0.45.0 already supports `interactive: false` (keep visible text), `selector`
(scope to CSS matches) and `delta` (only what changed); we pass none of them.

## 4. What fails regardless of mode

- **Source identity**: "Play Kavya Sings' newest video" played the fan channel's newer upload in 6/6 reruns
  (both modes), sometimes saying "it's a fan upload". Needs an instruction like "confirm the channel, seller or
  author is who the user named".
- **Step cap**: the store task takes 20-30 steps and hits the 30-step cap about 1 run in 3.
- **Threshold misreads**: picked the 11:05 train for "before 11", and once quoted a tracking number not on the page.

## 5. Bench and infrastructure

- Run interruptions on 9 Dec were local DNS (`getaddrinfo ENOTFOUND api.openai.com`, Windows DNS-Client event 1014),
  not the ChatGPT endpoint refusing. A refusal would show an HTTP status in `agent-audit.sqlite`'s `run_failed`.
- The bench now stops at the first provider failure and prints `run --resume <dir>`, which reruns only those trials.
- Test-site lessons: record a click synchronously (the agent may finish and close the browser right after it); key
  handlers on the element, not `event.target` (hybrid's labels sit on top); accept any dash in graded text.

## 6. Proposed implementation PRs

1. Text observation only: remove hybrid and the screenshot tool (keep the shared loop's image accounting if desktop
   Computer Use needs it).
2. Snapshot that reads: `interactive: false` with an optional `selector`; measure on the long-thread tasks.
3. `browser_eval` with the result cap, timeout, instruction line and a policy decision (section 2).
4. Browser instructions: source identity and threshold checks; re-measure video-latest and rail.
5. Settings UI, tool policies and the visible-Chrome handoff, per the original spike.
6. cu-bench web suite with the realistic and long-page tasks, `--resume` and `--disable`.
