# Offline keyboard benchmark

Measures the iOS keyboard's typing models against held-out messages, with the keyboard's own
decoders, and builds experimental models to compare. Nothing here ships: the keyboard still
bundles `targets/transcript-keyboard/Typing/Resources/en.typingmodel`, and no file in this folder
is part of the app or its extension.

```sh
bun install --frozen-lockfile --ignore-scripts
bun mobile/keyboard-bench/build.ts   # downloads and checks the sources, writes the candidate models
bun mobile/keyboard-bench/bench.ts   # runs the decoders over every model, writes report.md
```

Everything lands in `~/.cache/shuddhalekhan-keyboard-bench` (`KEYBOARD_BENCH_CACHE` moves it):
about 2.1 GB of sources, mostly Dakshina's tar. The bench needs Swift 6 (`swiftc`) on macOS or
Linux and takes about 8 minutes. `bun test mobile/keyboard-bench` checks the model writer.

## What it runs

- **Decoders, unchanged.** `swift/build.sh` compiles `TypingDecoder.swift`, `SwipeDecoder.swift`
  and the keyboard's layout files as they are in the target, beside `swift/Stand-ins.swift` (three
  small UIKit-side types) and, on Linux, `swift/linux/` (CoreGraphics' `CGVector`, Darwin as
  Glibc). `swift/Bench.swift` drives `TypingDecoder.decide` and `SwipeDecoder.decode` on an iPhone
  17 Pro's portrait letters page and logs every decision.
- **Touches are synthetic.** Each word's taps (Gaussian around the key centre, typical 0.2 and
  sloppy 0.3 of a key pitch) and swipe (a port of Hex's path generator) are seeded by its
  sentence, so every model reads the same touches. No real touch data is used.
- **Text is real or authored, never both in one set.** Held-out OpenAssistant user turns and
  Dakshina's romanized Hindi test file are real text; `fixtures/` holds messages written for this
  benchmark, labelled as authored in every table and never used to build or tune anything.
- **Models, same format and byte budget.** `conversational` mixes the stock model's probabilities
  with OpenAssistant user turns; `conversational-hinglish` adds Dakshina's romanized sentences
  and its romanization variants. Mixture weights are chosen by dev-set cross-entropy only.
- **Rerankers, outside the format.** A pruned trigram (triples seen twice) and a 97-parameter MLP
  rescore the decoder's own candidates; both are fitted on dev sentences and run only here.

## Sources

| Source | Licence | Used for |
| --- | --- | --- |
| Bundled `en.typingmodel` | Google Books Ngram v3, CC BY 3.0; SCOWL (`Typing/NOTICE.md`) | Baseline; checked byte-equal to Hex's `en.hextm` at f38e9fc |
| [OpenAssistant oasst1](https://huggingface.co/datasets/OpenAssistant/oasst1) 2023-04-12 | Apache-2.0 | English user turns: train, dev, test by conversation |
| [Dakshina v1.0](https://github.com/google-research-datasets/dakshina) | CC BY-SA 4.0 | Romanized Hindi sentences and variants |
| `fixtures/` | This repository's licence | Authored eval messages |

`data.ts` pins each download by SHA-256 and refuses a file that differs. A model built from
Dakshina is ShareAlike: shipping one needs that licence on the model and a `NOTICE.md` entry.

## Limits

- Tap literals count as valid only when the model has them; on a phone the system dictionary
  also vouches, so false corrections here run higher than a user would see.
- OpenAssistant turns are prompts to an assistant, and Dakshina's sentences are romanized
  Wikipedia, not chat. The authored sets are small (50 messages each).
- Latency and memory are measured on the machine running the bench, not on an iPhone.
