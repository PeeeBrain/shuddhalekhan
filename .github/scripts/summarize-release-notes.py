#!/usr/bin/env python3
"""Put a model-written summary above GitHub's generated release notes.

Usage: summarize-release-notes.py <owner/repo> <release-notes.md>

Rewrites the file as summary bullets followed by the original list folded in
<details>. Any failure leaves the file untouched, so the release ships
GitHub's plain notes instead of a broken summary.
"""
import json
import os
import re
import subprocess
import sys
import urllib.request

# Free models churn; OpenRouter tries these in order. openrouter/free picks any free model still up.
# Override with the OPENROUTER_MODELS repository variable (comma-separated) instead of editing this file.
DEFAULT_MODELS = "nvidia/nemotron-3-ultra-550b-a55b:free,google/gemma-4-31b-it:free,openrouter/free"
PR_LINE = re.compile(r"^\* (.+) by @\S+ in \S+/pull/(\d+)\s*$")
BODY_LIMIT = 300

INSTRUCTIONS = """Write up to 6 highlights for the Shuddhalekhan release notes, shown on GitHub and in the app's What's New. Shuddhalekhan is voice dictation and a voice-driven agent for Windows, Linux and iOS.

Give a change a highlight only when it lets users do something they could not before, removes a limitation they hit in normal use, or fixes something that broke a core workflow (a crash, lost text, a missed hotkey). Skip CI, tests, docs, lint, benchmarks, refactors and dependency bumps. Group changes only when they deliver the same user outcome. Six is a ceiling; stop when qualifying changes run out, even at zero.

Each highlight has a short feature name and one plain sentence of at most 20 words saying what the user can now do or what now works. Name the platform when it is not all of them. Use names users see in the app. No hype, PR numbers or em dashes.

Return only JSON: {"highlights": [{"label": "...", "detail": "...", "changes": [1, 2]}]} where "changes" lists the bracketed numbers of every change the highlight covers."""


def trim_body(body):
    prose = re.split(r"\n#+\s*(?:Evidence|Verification|Test|Testing|Screenshots)\b", body or "", flags=re.I)[0]
    text = " ".join(line.strip() for line in prose.splitlines() if line.strip() and not re.match(r"\s*[!|#<]", line))
    return text if len(text) <= BODY_LIMIT else text[:BODY_LIMIT] + "..."


def build_input(changes, bodies):
    lines = []
    for index, (subject, number) in enumerate(changes, 1):
        lines.append(f"[{index}] {subject}")
        if body := trim_body(bodies.get(number, "")):
            lines.append(f"  > {body}")
    return "\n".join(lines)


def format_notes(changes, reply, notes):
    """Returns the new notes, or None when the reply is not a usable summary."""
    match = re.search(r"\{.*\}", reply, re.S)
    if not match:
        return None
    try:
        highlights = json.loads(match.group())["highlights"][:6]
        bullets, covered = [], set()
        for item in highlights:
            label, detail, ids = item["label"].strip().rstrip("."), item["detail"].strip(), item["changes"]
            # A number outside the list means the model made the change up.
            if not label or not detail or not ids or any(not isinstance(i, int) or not 1 <= i <= len(changes) for i in ids):
                return None
            covered.update(ids)
            bullets.append(f"- **{label}.** {detail}")
    except (ValueError, KeyError, TypeError, AttributeError):
        return None
    if not bullets:
        return None
    rest = sum(1 for i, (subject, _) in enumerate(changes, 1) if i not in covered and re.match(r"(fix|perf)\b", subject))
    if rest:
        bullets.append(f"\nPlus {rest} more {'fix' if rest == 1 else 'fixes'} and improvements.")
    return "\n".join(bullets) + f"\n\n<details>\n<summary>Full changelog</summary>\n\n{notes.strip()}\n\n</details>\n"


def ask_model(prompt):
    # OpenRouter accepts at most 3 fallback models.
    models = [m.strip() for m in (os.environ.get("OPENROUTER_MODELS") or DEFAULT_MODELS).split(",") if m.strip()][:3]
    print(f"Asking {', '.join(models)}", file=sys.stderr)
    request = urllib.request.Request(
        "https://openrouter.ai/api/v1/chat/completions",
        data=json.dumps({
            "models": models,
            "messages": [{"role": "system", "content": INSTRUCTIONS}, {"role": "user", "content": prompt}],
        }).encode(),
        headers={"Authorization": f"Bearer {os.environ['OPENROUTER_API_KEY']}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=180) as response:
        payload = json.load(response)
    print(f"Summary from {payload.get('model')}", file=sys.stderr)
    return payload["choices"][0]["message"]["content"] or ""


def main(repo, path):
    if not os.environ.get("OPENROUTER_API_KEY"):
        print("OPENROUTER_API_KEY is not set; keeping GitHub's notes.", file=sys.stderr)
        return
    with open(path) as file:
        notes = file.read()
    changes = [(m[1], int(m[2])) for m in map(PR_LINE.match, notes.splitlines()) if m]
    if not changes:
        return
    bodies = {n: subprocess.check_output(["gh", "api", f"repos/{repo}/pulls/{n}", "--jq", ".body // \"\""], text=True)
              for _, n in changes}
    summary = format_notes(changes, ask_model(build_input(changes, bodies)), notes)
    if summary is None:
        print("Model reply was not a usable summary; keeping GitHub's notes.", file=sys.stderr)
        return
    with open(path + ".tmp", "w") as file:
        file.write(summary)
    os.replace(path + ".tmp", path)


if __name__ == "__main__":
    main(*sys.argv[1:])
