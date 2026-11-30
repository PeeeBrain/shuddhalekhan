# 0006: IndicConformer for local Marathi

## Decision

Desktop Managed Local transcribes Marathi with AI4Bharat's IndicConformer (MIT), using its CTC branch as an INT8 ONNX file run by the Sherpa-ONNX NeMo CTC recognizer the app already ships. The romanizer in `@shuddhalekhan/shared/romanize` turns its Devanagari into Roman text. There is no LLM in the path.

## Why

- Parakeet and Granite recognize English only, so romanizing their output cannot help Hindi or Marathi speakers.
- IndicConformer is the strongest open Marathi recognizer small enough to download: 197 MB, character error rate 3.3% on 20 FLEURS Marathi dev clips, about 0.2 s per 10 s of speech on a laptop CPU.
- AI4Bharat publishes only the `.nemo` checkpoint. We pin a community ONNX export (`yashwantraoraut/indic-conformer-marathi-onnx`) by commit and SHA-256; its weights match the official checkpoint. Re-exporting needs AI4Bharat's NeMo fork.
- The CTC branch needs no decoder code of ours. The RNNT branch is more accurate but has no Sherpa-loadable export.

## Consequences

- CPU only. Add a GPU build if users find it slow.
- English punctuation is not installed or run for it.
- Hindi has no Sherpa-loadable single-language export yet. The 903 MB multilingual export is too large to ship, so Hindi stays with the remote providers until one exists.
- iOS still uses Parakeet; running IndicConformer there needs a Sherpa-ONNX native module and does not fit the keyboard extension's memory.
