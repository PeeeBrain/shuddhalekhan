# 0006: IndicConformer for local Marathi and Hindi

## Decision

Desktop Managed Local and iOS on-device transcription handle Marathi and Hindi with AI4Bharat's IndicConformer (MIT weights), one model per language. Each uses its CTC branch as an INT8 ONNX file: desktop runs it with the Sherpa-ONNX NeMo CTC recognizer it already ships; iOS runs the same files on ONNX Runtime's C API with a Swift port of NeMo's front end, which matches the desktop's accuracy on the same clips. The romanizer in `@shuddhalekhan/shared/romanize` turns their Devanagari into Roman text. There is no LLM in the path.

## Why

- Parakeet and Granite recognize English only, so romanizing their output cannot help Hindi or Marathi speakers.
- IndicConformer is the strongest open recognizer for these languages that is small enough to download (198 MB each). On 20 FLEURS dev clips per language, its character error rate is 3.3% for Marathi and 5.0% for Hindi, at about 0.2 s per 10 s of speech on a laptop CPU.
- AI4Bharat publishes only `.nemo` checkpoints, and re-exporting needs its NeMo fork. We pin community exports by commit and SHA-256: `yashwantraoraut/indic-conformer-marathi-onnx` and the `hi/` model of `parismitaglobalsolutions/indicconformer-sherpa-onnx`. Both share one token list.
- The CTC branch needs no decoder code of ours. The RNNT branch is more accurate but has no Sherpa-loadable export.

## Consequences

- CPU only. Add a GPU build if users find it slow.
- Recordings decode at most 30 s at a time, cut at the quietest 100 ms of each piece's last 10 s: the encoder's memory grows with the square of the input, and a 5-minute input fails outright. Each cut gets half a second of silence, because the model garbles a piece that starts mid-sentence.
- iOS links ONNX Runtime 1.32.0 from Microsoft's NuGet package, pinned by SHA-256 in `mobile/scripts/build-ios.sh`, because its CocoaPods host no longer serves the framework.
- iOS native Dictation (keyboard sessions, the Dictate shortcut) romanizes with the same TypeScript romanizer, bundled and run in JavaScriptCore. The keyboard asks for a session once it learns that Marathi or Hindi is selected. Before the first session or with Auto-detect, Apple's fallback can write Devanagari without a session.
- English punctuation is neither installed nor run for these models.
- Each model fixes its recording language, so a Hindi or Marathi choice saved for another provider never changes the spelling.
