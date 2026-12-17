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
about 2.1 GB of sources, mostly Dakshina's tar. The bench needs a recent Swift (`swiftc`): it
is checked with 6.3.3, and 6.0 is too old for the decoders' `nonisolated` types. It runs on
macOS or Linux and takes about 15 minutes. `bun test mobile/keyboard-bench` checks the model
writer.

## What it runs

- **Decoders, unchanged.** `swift/build.sh` compiles `TypingDecoder.swift`, `SwipeDecoder.swift`
  and the keyboard's layout files as they are in the target, beside `swift/Stand-ins.swift` (three
  small UIKit-side types) and, on Linux, `swift/linux/` (CoreGraphics' `CGVector`, Darwin as
  Glibc), and the first extension of `AutocorrectEngine+Dictionaries.swift` for the English
  contractions Swipe typing adds, as `SwipeTyping.syncWords` does. `swift/Bench.swift` drives
  `TypingDecoder.decide` and `SwipeDecoder.decode` on an iPhone 17 Pro's portrait letters page and
  logs every decision. There are no words of your own and no never-suggest list.
- **Touches are synthetic.** Each word's taps (Gaussian around the key centre, typical 0.2 and
  sloppy 0.3 of a key pitch) and swipe (a port of Hex's path generator) are seeded by its
  sentence, so every model reads the same touches. No real touch data is used. The word before
  is always the intended one (oracle context), even after the decoder got it wrong.
- **Two dictionaries for taps.** On a phone `UITextChecker` says whether a typed literal is a
  word. Here it is either only the model's own words, so a model that adds a word also stops it
  being corrected, or one shared list of every word any model has. The shared list fixes which
  literals count as words; it does not equalise the models, which still score and offer
  different words. Neither is `UITextChecker`.
- **Text is real or authored, never both in one set.** Held-out OpenAssistant user turns and
  Dakshina's romanized Hindi test file are real text; `fixtures/` holds messages written for this
  benchmark, labelled as authored in every table and never used to build or tune anything.
- **Models, same format and byte budget.** `conversational` mixes the stock model's probabilities
  with OpenAssistant user turns; `conversational-hinglish` adds Dakshina's romanized sentences
  and its romanization variants. Mixture weights are chosen on dev sentences only, by mean
  decoder LM cost: -ln P(word | word before) as the decoder reads it, quantised and backed off.
  That is not a normalised cross-entropy, so it compares models only on the decoder's terms.
  Train and dev drop any sentence that repeats a test sentence or shares any run of six words
  with one, across punctuation too, and train does the same for dev.
- **Rerankers, outside the format.** A pruned trigram (triples seen twice in train) and a
  97-parameter MLP rescore the decoder's own candidates. The trigram's interpolation weight and
  the MLP's weights and thresholds are fitted on dev sentences. A swiped contraction starts
  from the LM cost the swiper gave it, which weighs its first word after the word before. A
  tapped word changes only when its best reading beats the literal by the decoder's margin, a
  rule that alone keeps some words the decoder changed, so taps also report that rule with no
  trigram (μ 0); the trigram's own effect is the difference. They run only here, in Bun, where
  the report times their inference per decision.
- **Deterministic.** The decoder breaks cost ties in dictionary order, which Swift randomises
  per process; the bench fixes the hash seed and fails if its two passes decide differently.

## Sources

| Source | Licence | Used for |
| --- | --- | --- |
| Bundled `en.typingmodel` | Google Books Ngram v3, CC BY 3.0; SCOWL (`Typing/NOTICE.md`) | Baseline; checked byte-equal to Hex's `en.hextm` at f38e9fc. Hex's builder also adds its own `en-extra-words.tsv` and raises each contraction's count to its expansion pair's ("do not") |
| [OpenAssistant oasst1](https://huggingface.co/datasets/OpenAssistant/oasst1) 2023-04-12 | Apache-2.0 | English user turns: train, dev, test by conversation |
| [Dakshina v1.0](https://github.com/google-research-datasets/dakshina) | CC BY-SA 4.0 | Romanized Hindi sentences and variants |
| `fixtures/` | This repository's licence | Authored eval messages |

`data.ts` pins each download, and each file taken from Dakshina's tar, by SHA-256 and refuses a
file that differs. `build.json` lists each built artifact's sources and licences. The bench
refuses to score unless the bundled model is still Hex's, and the built models and trigram came
from it and from the same sentences, words and variants it reads. A model built from Dakshina is
ShareAlike: shipping one needs that licence on the model and a `NOTICE.md` entry.

## Limits

- Neither tap dictionary is `UITextChecker`'s, so false corrections on a phone may differ
  from both runs here.
- OpenAssistant turns are prompts to an assistant, and Dakshina's sentences are romanized
  Wikipedia, not chat. The authored sets are small (50 messages each).
- Latency and memory are measured on the machine running the bench, not on an iPhone.
- Accuracy is over the words the bench can touch: taps skip words with a character off the
  letters page (English's apostrophes, about 1% of words), and swipes also skip words of one
  key ("i", "a"; about 6% of English). The report counts the words it scored.
- OpenAssistant turns are sampled singly, and intervals resample sentences, so turns of one
  conversation (500 test turns come from 275) are treated as independent; that may narrow
  the English intervals.
