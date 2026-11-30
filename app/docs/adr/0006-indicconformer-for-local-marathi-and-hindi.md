# 0006: IndicConformer for local Marathi and Hindi

## Decision

Desktop Managed Local transcribes Marathi and Hindi with AI4Bharat's IndicConformer (MIT weights), one model per language. Each uses its CTC branch as an INT8 ONNX file run by the Sherpa-ONNX NeMo CTC recognizer the app already ships. The romanizer in `@shuddhalekhan/shared/romanize` turns their Devanagari into Roman text. There is no LLM in the path.

## Why

- Parakeet and Granite recognize English only, so romanizing their output cannot help Hindi or Marathi speakers.
- IndicConformer is the strongest open recognizer for these languages that is small enough to download (198 MB each). On 20 FLEURS dev clips per language, its character error rate is 3.3% for Marathi and 5.0% for Hindi, at about 0.2 s per 10 s of speech on a laptop CPU.
- AI4Bharat publishes only `.nemo` checkpoints, and re-exporting needs its NeMo fork. We pin community exports by commit and SHA-256: `yashwantraoraut/indic-conformer-marathi-onnx` and the `hi/` model of `parismitaglobalsolutions/indicconformer-sherpa-onnx`. Both share one token list.
- The CTC branch needs no decoder code of ours. The RNNT branch is more accurate but has no Sherpa-loadable export.

## Consequences

- CPU only. Add a GPU build if users find it slow.
- English punctuation is neither installed nor run for these models.
- Each model fixes its recording language, so a Hindi or Marathi choice saved for another provider never changes the spelling.
