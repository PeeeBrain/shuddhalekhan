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

## Personal spellings

`bun personal.ts [dev|test] [spelled|posts] [arm...]` measures `PersonalSpellings`, which counts how
one person spells and feeds the counts to autocorrect: Learn My Spellings, on by default. The numbers
are simulated people, not yours; Typing Intelligence shows how often you go back to fix a word. Run
`bench.ts` once first; it builds the Linux shims.

It types real Marathi and Hindi social posts as 36 simulated people (12 Marathi, 12 Hindi, 12 both, 400
messages each), with synthetic taps. `spelled` gives each person consistent spellings of their own; `posts`
leaves the posts as written. People repair 80% of the wrong words they get (`PERSONAL_NOTICED` changes it).
Settings were chosen on 12 dev people; the other 24, on other posts, were scored once with them:

| Held-out people | Taps | Wrong words, off | Wrong words, on | Saved per 100 (95%) |
| --- | --- | ---: | ---: | --- |
| `spelled` | typical | 2.66% | 2.20% | 0.46 (0.41 to 0.51) |
| `spelled` | sloppy | 16.54% | 13.70% | 2.84 (2.66 to 3.02) |
| `posts` | typical | 2.75% | 2.35% | 0.39 (0.34 to 0.45) |
| `posts` | sloppy | 16.73% | 14.42% | 2.31 (2.16 to 2.46) |

"Off" already includes the keyboard's keep-a-word-twice learning. Learning only from explicit corrections
(`kept=0`) saves 0.11 and 1.47 on `spelled`.

### Against Apple's keyboard

`apple/run.sh` types held-out posts on Apple's own keyboard (iOS 26.5, Xcode 26.6's iPhone 17 simulator),
and `swift/apple/Replay.swift` gives ours the same taps. Nobody repairs mistakes, each keyboard starts fresh,
and a word is right when it is spelled as the post's author did. Wrong words of about 2,350 a row:

| Posts | Taps | No autocorrect | Apple | Ours today | Ours, personal | Apple minus ours today (95%) |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Hindi | typical | 5.33% | 13.93% | 2.22% | 2.09% | 11.72 (10.10 to 13.45) |
| Hindi | sloppy | 38.77% | 19.73% | 16.40% | 15.13% | 3.32 (1.74 to 4.94) |
| Marathi | typical | 5.99% | 44.35% | 2.45% | 2.32% | 41.90 (39.72 to 44.11) |
| Marathi | sloppy | 43.76% | 51.69% | 16.54% | 14.64% | 35.15 (32.78 to 37.52) |
| Mixed | typical | 7.27% | 25.11% | 3.17% | 2.48% | 21.94 (19.01 to 25.39) |
| Mixed | sloppy | 41.70% | 31.01% | 18.39% | 17.07% | 12.62 (9.61 to 16.11) |

- Apple had English and Hindi on for the Hindi posts, and Marathi too for the rest. With only English and
  Marathi it did worse on the Marathi posts: 49.70% typical, 58.44% sloppy. The simulator had a word list for
  Hindi in English letters and none was found for Marathi.
- Apple loses by changing right words (13.64% of them on typical Hindi, ours 0.77%). It fixes more Hindi slips
  than ours: 80.80% to 72.00% typical, 72.42% to 59.67% sloppy.
- Control: with Apple's autocorrect off, 5.20% of 789 typical Hindi words were wrong, against 5.96% of the same
  words for our "no autocorrect". The rates agree; which words were wrong often differs.
- Limits: this is a simulator, not an iPhone. The taps are synthetic, with the noise our network was trained on,
  which probably favours ours, and are kept on letter keys. Our English word list stands in for `UITextChecker`.

`apple/run.sh` needs a Mac; the `bench/apple-keyboard-probe` branch's workflow runs it on GitHub's. To compare,
put `apple/taps.ts`' `<kind>.<noise>.tsv` and each arm's `.flags` (Apple's come from the run; ours from
`swift/apple/build.sh`'s `replay`, then `apple/score.ts`) in one folder and run `bun apple/compare.ts <folder>`.
A run names its flags by its keyboards: copy the ones to compare to `<kind>.<noise>.apple.flags`.
Runs return only which words were right, and the text encrypted to `apple/results.crt`. The key to the current
certificate is lost: replace the certificate to read text.

The posts are L3Cube's [MeLID](https://github.com/l3cube-pune/MarathiNLP) and
[HingLID](https://github.com/l3cube-pune/code-mixed-nlp), CC BY-NC-SA 4.0: downloaded to the cache to
score with, never committed or trained on.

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
