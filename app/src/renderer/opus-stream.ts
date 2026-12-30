// Encodes a recording's 16 kHz batches as Opus while they are captured, so a cloud
// upload is ready at stop instead of being encoded after it. It is fed the same
// batches as main's spool, so packet k covers spool samples [k * 320, (k + 1) * 320).
// Any encoder fault stops it silently: no packets reach main, which sends the WAV.
import { OPUS_FLUSH_PAD_SAMPLES, OPUS_FRAME_HEADER_BYTES, type OpusBatch } from '../shared/opus-upload';

const STREAM_SAMPLE_RATE = 16_000;
// Speech at this rate is intelligible and keeps a minute of recording near 180 KB.
const OPUS_BITRATE = 24_000;
const FRAME_MICROSECONDS = 20_000;
// A flush takes a few milliseconds. An encoder that hangs must not hold the finished recording: the WAV goes up instead.
const FLUSH_TIMEOUT_MS = 250;
// About 5 s of 20 ms batches, as the capture worklet allows. An encoder further behind than this would only hold audio in memory.
const MAX_QUEUED_BATCHES = 250;

export interface OpusStream {
  /** Encodes one spool batch; call it with the same bytes that are spooled, in order. */
  push(pcm: Uint8Array<ArrayBuffer>): void;
  /** Encodes the flush pad and waits for every packet. Never rejects. */
  finish(): Promise<void>;
  /** Packets produced since the last drain, plus the head once it is known; null if none. */
  drain(): OpusBatch | null;
  close(): void;
}

/** Null where WebCodecs is missing or the encoder cannot be configured: the recording then uploads WAV. */
export function createOpusStream(): OpusStream | null {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return null;

  let failed = false;
  let head: ArrayBuffer | null = null;
  let headSent = false;
  let nextIndex = 0;
  let fedSamples = 0;
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;

  const encoder = new AudioEncoder({
    output: (chunk, metadata) => {
      const description = metadata?.decoderConfig?.description;
      if (!head && description) {
        head = ArrayBuffer.isView(description)
          ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength).slice().buffer
          : new Uint8Array(description).slice().buffer;
      }
      const packet = new Uint8Array(chunk.byteLength);
      chunk.copyTo(packet);
      const header = new DataView(new ArrayBuffer(OPUS_FRAME_HEADER_BYTES));
      header.setUint32(0, nextIndex++, true);
      header.setUint16(4, packet.byteLength, true);
      pending.push(new Uint8Array(header.buffer), packet);
      pendingBytes += OPUS_FRAME_HEADER_BYTES + packet.byteLength;
    },
    error: () => {
      failed = true;
    },
  });

  try {
    encoder.configure({
      codec: 'opus',
      sampleRate: STREAM_SAMPLE_RATE,
      numberOfChannels: 1,
      bitrate: OPUS_BITRATE,
      opus: { frameDuration: FRAME_MICROSECONDS },
    });
  } catch {
    encoder.close();
    return null;
  }

  const encodeSamples = (samples: Uint8Array<ArrayBuffer>, count: number) => {
    const data = new AudioData({
      format: 's16',
      sampleRate: STREAM_SAMPLE_RATE,
      numberOfFrames: count,
      numberOfChannels: 1,
      timestamp: Math.round(fedSamples * 1e6 / STREAM_SAMPLE_RATE),
      data: samples,
    });
    fedSamples += count;
    try {
      encoder.encode(data);
    } finally {
      data.close();
    }
  };

  return {
    push(pcm) {
      if (failed || encoder.state !== 'configured') return;
      if (encoder.encodeQueueSize >= MAX_QUEUED_BATCHES) {
        failed = true;
        // Closing drops the queued audio; the rest of the recording uploads as WAV.
        encoder.close();
        return;
      }
      try {
        encodeSamples(pcm, pcm.byteLength / 2);
      } catch {
        failed = true;
      }
    },
    async finish() {
      if (failed || encoder.state !== 'configured') return;
      try {
        // Pad to whole packets and past the decoder's preskip, so the last spoken sample is decoded.
        encodeSamples(new Uint8Array(OPUS_FLUSH_PAD_SAMPLES * 2), OPUS_FLUSH_PAD_SAMPLES);
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          encoder.flush(),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Opus flush timed out.')), FLUSH_TIMEOUT_MS); }),
        ]).finally(() => clearTimeout(timer));
      } catch {
        failed = true;
      }
    },
    drain() {
      if (failed) return null;
      const withHead = head && !headSent;
      if (pending.length === 0 && !withHead) return null;
      const frames = new Uint8Array(pendingBytes);
      let offset = 0;
      for (const part of pending) {
        frames.set(part, offset);
        offset += part.byteLength;
      }
      pending = [];
      pendingBytes = 0;
      if (withHead) headSent = true;
      return { head: withHead ? head : null, frames: frames.buffer };
    },
    close() {
      pending = [];
      pendingBytes = 0;
      if (encoder.state !== 'closed') encoder.close();
    },
  };
}
