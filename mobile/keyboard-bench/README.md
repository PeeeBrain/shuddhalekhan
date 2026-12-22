# Offline keyboard benchmark

Measures the iOS keyboard's typing models against held-out messages, with the keyboard's own
decoders, and builds models to compare. `ship.ts` puts one of them, `multilingual`, in the keyboard
with its tap reranker (`Typing/Resources/multilingual.*`), for Hindi and Marathi Typing; the rest
stay here, and the keyboard uses the stock `en.typingmodel` with that switch off.

```sh
bun install --frozen-lockfile --ignore-scripts
bun mobile/keyboard-bench/build.ts   # downloads and checks the sources, writes the candidate models
bun mobile/keyboard-bench/train.ts   # trains the multilingual model's reranker
bun mobile/keyboard-bench/bench.ts   # runs the decoders over every model, writes report.md
bun mobile/keyboard-bench/ship.ts    # copies the multilingual model and reranker into the keyboard
```

Everything lands in `~/.cache/shuddhalekhan-keyboard-bench` (`KEYBOARD_BENCH_CACHE` moves it):
about 2.1 GB of sources, mostly Dakshina's tar. The bench needs a recent Swift (`swiftc`): it
is checked with 6.3.3, and 6.0 is too old for the decoders' `nonisolated` types. It runs on
macOS or Linux: about five minutes to build, five to train and ten to bench, in up to 7.4 GB of
memory. `bun test mobile/keyboard-bench` checks the model writer, the speller and the reranker.

Text is split into train, validation (`dev` in the code) and test. Everything is fitted on train
and chosen on validation; test is only scored.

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
  Dakshina's romanized Hindi and Marathi test files are real text; `fixtures/` holds messages written for this
  benchmark, labelled as authored in every table and never used to build or tune anything.
- **Models, same format and byte budget.** `conversational` mixes the stock model's probabilities
  with OpenAssistant user turns; `conversational-hinglish` adds Dakshina's romanized sentences
  and its romanization variants. `multilingual` is English, romanized Hindi and romanized Marathi
  (below). Mixture weights are chosen on validation sentences only, by mean
  decoder LM cost: -ln P(word | word before) as the decoder reads it, quantised and backed off.
  That is not a normalised cross-entropy, so it compares models only on the decoder's terms.
  Train and validation drop any sentence that repeats a test sentence or shares any run of six
  words with one, across punctuation too, and train does the same for validation.
- **The multilingual model** (`multilingual.ts`). Hindi and Marathi counts come from Dakshina's
  romanized sentences and its native-script Wikipedia, and for Marathi also from web and news text
  (IndicCorp v2). Native words are spread over the spellings annotators gave them and the ones
  `spell.ts` gives them: it learns from Dakshina's lexicon how each Devanagari letter is written
  among its neighbours, so words nobody romanized get spellings too. What follows a word is read from each source by its share of
  that word, so Hindi pairs aren't diluted by English. It keeps the 60,000 commonest words
  and Marathi's 90,000 commonest, about 121,000 in all, since Marathi inflects most of its words.
  A swipe's cost grows with the vocabulary, so it is slower to swipe with than stock's 86,247. A second small file (two bytes a word)
  says how much each word belongs to Hindi or Marathi rather than English.
- **Its neural reranker** (`rerank.ts`, `train.ts`). One hidden layer of 32 ReLU units, 947
  parameters, with one net for taps at any noise and one for swipes. It scores the decoder's own
  candidates from their costs, their spelling, their language and that of the four words before.
  It is trained on every train sentence, each quarter read by a model built without it, so its
  decisions look like those on unseen text. A tapped word changes when the best reading beats the
  literal by a threshold, the lowest that keeps validation words wrongly changed within
  `mostChanged`. `reranker.json` is refused with models it wasn't trained on.
  It never saw a missed space, an apostrophe or a word of your own, so on the phone the decoder's
  margins still decide those (`AutocorrectEngine+Reranking.swift`), though after a Hindi or Marathi
  word they may not change letters as well. The bench scores the net alone: with that rule,
  validation words wrongly changed rise by 0.1 to 0.3 points at typical noise.
  Training on such words is the next thing to try. Only the tap net ships; the phone's swipes are
  read by `SwipeNet` instead.
- **Not here: the swipe network.** `Typing/SwipeNet.swift` and its `swipe.net` were trained outside
  this repository, on FUTO's swipes. This bench's swipes are synthetic and read by shape alone.
- **Baseline rerankers** (`rerank-baseline.ts`), for the other models. A pruned trigram (triples seen twice in train) and a
  97-parameter MLP rescore the decoder's own candidates. The trigram's interpolation weight and
  the MLP's weights and thresholds are fitted on validation sentences. A swiped contraction starts
  from the LM cost the swiper gave it, which weighs its first word after the word before. A
  tapped word changes only when its best reading beats the literal by the decoder's margin, a
  rule that alone keeps some words the decoder changed, so taps also report that rule with no
  trigram (μ 0); the trigram's own effect is the difference. They run only here, in Bun, where
  the report times their inference per decision.
- **Deterministic.** The decoder breaks cost ties in dictionary order, which Swift randomises
  per process; the bench fixes the hash seed and fails if its two passes decide differently.
- **Next words.** How often the next word is among the three the model would suggest before any
  touch, for each model.

## Sources

| Source | Licence | Used for |
| --- | --- | --- |
| Bundled `en.typingmodel` | Google Books Ngram v3, CC BY 3.0; SCOWL (`Typing/NOTICE.md`) | Baseline; checked byte-equal to Hex's `en.hextm` at f38e9fc. Hex's builder also adds its own `en-extra-words.tsv` and raises each contraction's count to its expansion pair's ("do not") |
| [OpenAssistant oasst1](https://huggingface.co/datasets/OpenAssistant/oasst1) 2023-04-12 | Apache-2.0 | English user turns: train, validation, test by conversation |
| [Dakshina v1.0](https://github.com/google-research-datasets/dakshina) | CC BY-SA 4.0 | Romanized Hindi and Marathi sentences, lexicons and native-script Wikipedia |
| [IndicCorp v2](https://huggingface.co/datasets/ai4bharat/IndicCorpV2) | CC0 | Marathi web and news text: six 60 MiB stretches of its 14.6 GB file |
| `fixtures/` | This repository's licence | Authored eval messages |

`data.ts` pins each download, and each file taken from Dakshina's tar, by SHA-256 and refuses a
file that differs. `build.json` lists each built artifact's sources and licences. The bench
refuses to score unless the bundled model is still Hex's, and the built models and trigram came
from it and from the same sentences, words and variants it reads. A model built from Dakshina is
ShareAlike: the shipped one is CC BY-SA 4.0, as `Typing/NOTICE.md` says.

## Limits

- Neither tap dictionary is `UITextChecker`'s, so false corrections on a phone may differ
  from both runs here.
- OpenAssistant turns are prompts to an assistant, and Dakshina's sentences are romanized
  Wikipedia, not chat. The authored sets are small (50 messages each).
- The baseline MLP is refitted for each noise level, which a phone can't know; the multilingual
  reranker is one net for both.
- Marathi has no authored chat set, and no set mixes Marathi with English.
- Latency and memory are measured on the machine running the bench, not on an iPhone.
- Accuracy is over the words the bench can touch: taps skip words with a character off the
  letters page (English's apostrophes, about 1% of words), and swipes also skip words of one
  key ("i", "a"; about 6% of English). The report counts the words it scored.
- OpenAssistant turns are sampled singly, and intervals resample sentences, so turns of one
  conversation (500 test turns come from 275) are treated as independent; that may narrow
  the English intervals.
