/**
 * Opus framing shared by the renderer encoder (renderer/opus-stream.ts) and main
 * (main/webm-opus.ts). The renderer encodes the same 16 kHz batches it spools, so
 * packet k covers spool samples [k * 320, (k + 1) * 320).
 */
/** 16 kHz samples per Opus packet (20 ms). */
export const OPUS_FRAME_SAMPLES = 320;
/** Silence encoded after the last sample, so the final preskip samples reach the decoder. */
export const OPUS_FLUSH_PAD_SAMPLES = 320;
/** Per packet in a batch's `frames`: u32 LE packet index, u16 LE byte length, then the packet. */
export const OPUS_FRAME_HEADER_BYTES = 6;

/**
 * One renderer-to-main hand-off. `head` is the 19-byte OpusHead, sent once it is known.
 * `frames` carries packets in order; main rejects any gap.
 */
export interface OpusBatch {
  head: ArrayBuffer | null;
  frames: ArrayBuffer;
}
