/**
 * Opus-in-WebM for cloud uploads. The renderer encodes the same 16 kHz batches it
 * spools, one 20 ms Opus packet per 320 samples, while recording. This module
 * keeps those packets in memory and, after the spool has been trimmed, muxes
 * exactly the kept range into a WebM. Nothing here touches disk. Any mismatch
 * throws; callers then send the WAV, which is always built from the spool.
 */
import {
  OPUS_FLUSH_PAD_SAMPLES,
  OPUS_FRAME_HEADER_BYTES,
  OPUS_FRAME_SAMPLES,
  type OpusBatch,
} from '../shared/opus-upload';

const SPOOL_RATE = 16_000;
const OPUS_RATE = 48_000;
const OPUS_HEAD_BYTES = 19;
/** Largest preskip accepted (60 ms at 48 kHz). Libopus lookahead is a few ms; anything larger is not a valid head. */
const MAX_PRESKIP_48K = 2880;
const CLUSTER_BLOCKS = 1000;

/** Packets are copied into shared pages; a flat location table avoids a view object per packet (60 min is ~180k). */
const PAGE_BYTES = 256 * 1024;

/**
 * Packets for one recording, from packet 0. A malformed or out-of-order batch
 * drops the whole Opus path for that recording (`take` then returns null) and
 * never fails the recording: the WAV is always there.
 */
export class OpusPacketCollector {
  private head: Uint8Array | null = null;
  private pages: Uint8Array[] = [];
  private pageUsed = 0;
  /** Per packet: page index, byte offset in that page, byte length. */
  private locations: number[] = [];
  private failed = false;

  append(batch: OpusBatch): void {
    if (this.failed) return;
    try {
      if (batch.head) {
        const head = new Uint8Array(batch.head);
        if (this.head && !sameBytes(this.head, head)) throw new Error('Opus head changed mid-recording.');
        this.head = new Uint8Array(head);
      }
      const view = new DataView(batch.frames);
      const bytes = new Uint8Array(batch.frames);
      let offset = 0;
      while (offset < view.byteLength) {
        if (offset + OPUS_FRAME_HEADER_BYTES > view.byteLength) throw new Error('Opus batch is truncated.');
        const index = view.getUint32(offset, true);
        const length = view.getUint16(offset + 4, true);
        offset += OPUS_FRAME_HEADER_BYTES;
        if (index !== this.locations.length / 3) throw new Error(`Opus packet ${index} arrived, expected ${this.locations.length / 3}.`);
        if (length === 0 || offset + length > view.byteLength) throw new Error(`Opus packet ${index} has an invalid size.`);
        this.store(bytes.subarray(offset, offset + length));
        offset += length;
      }
    } catch {
      this.clear();
      this.failed = true;
    }
  }

  private store(packet: Uint8Array): void {
    let page = this.pages.at(-1);
    if (!page || this.pageUsed + packet.byteLength > page.byteLength) {
      page = new Uint8Array(Math.max(PAGE_BYTES, packet.byteLength));
      this.pages.push(page);
      this.pageUsed = 0;
    }
    page.set(packet, this.pageUsed);
    this.locations.push(this.pages.length - 1, this.pageUsed, packet.byteLength);
    this.pageUsed += packet.byteLength;
  }

  /**
   * The whole recording's packets, or null if the renderer never produced any (the WAV is sent).
   * Ownership passes to the caller, who zeroes the packets when done.
   */
  take(): OpusCapture | null {
    const head = this.head;
    const capture = head && this.locations.length > 0 && !this.failed ? this.capture(head) : null;
    this.head = null;
    this.pages = [];
    this.pageUsed = 0;
    this.locations = [];
    this.failed = false;
    return capture;
  }

  private capture(head: Uint8Array): OpusCapture {
    const pages = this.pages;
    const locations = this.locations;
    return {
      head,
      packetCount: locations.length / 3,
      packet(index) {
        const at = index * 3;
        return pages[locations[at]!]!.subarray(locations[at + 1], locations[at + 1]! + locations[at + 2]!);
      },
      zero() {
        for (const page of pages) page.fill(0);
        head.fill(0);
      },
    };
  }

  /** Zeroes and drops everything, on cancel or a new recording. */
  clear(): void {
    for (const page of this.pages) page.fill(0);
    this.pages = [];
    this.pageUsed = 0;
    this.locations = [];
    this.head?.fill(0);
    this.head = null;
    this.failed = false;
  }
}

/** One recording's Opus stream: the OpusHead and its packets, in order from packet 0. */
export interface OpusCapture {
  head: Uint8Array;
  packetCount: number;
  packet(index: number): Uint8Array;
  /** Zeroes every packet and the head; the consumer calls it once the recording is done. */
  zero(): void;
}

/**
 * Muxes `[startSample, startSample + sampleCount)` of a spool of `totalSamples`
 * into a WebM with one Opus track. The stream begins at the frame holding
 * `startSample`, so it can start up to 20 ms before it; the end is trimmed
 * exactly with DiscardPadding. Duration is `sampleCount` samples, plus that lead.
 */
export function buildOpusWebm(
  capture: OpusCapture,
  totalSamples: number,
  startSample: number,
  sampleCount: number,
): Uint8Array<ArrayBuffer> {
  const { head } = capture;
  const packetCount = capture.packetCount;
  if (head.byteLength !== OPUS_HEAD_BYTES || String.fromCharCode(...head.subarray(0, 8)) !== 'OpusHead' || head[8] !== 1) {
    throw new Error('Opus head is malformed.');
  }
  // Chromium's encoder writes the lookahead in 16 kHz input samples (104), but OpusHead's preskip is
  // always in 48 kHz samples (312). Decoders drop only the stated amount, so the stated value is
  // scaled here: left as is, every decode runs 4.3 ms late. Checked by decoding in Chromium and ffmpeg.
  const reportedPreskip = head[10]! | (head[11]! << 8);
  const preskip48 = reportedPreskip * (OPUS_RATE / SPOOL_RATE);
  if (preskip48 > MAX_PRESKIP_48K || head[9] !== 1) throw new Error('Opus head has unsupported parameters.');
  const codecPrivate = Uint8Array.from(head);
  codecPrivate[10] = preskip48 & 0xff;
  codecPrivate[11] = preskip48 >> 8;
  // Chromium's flush can add one packet beyond the padded frame count when the input ends on a frame
  // boundary, so the count is bounded rather than exact. Coverage is checked below; gaps are caught by the collector.
  const padded = totalSamples + OPUS_FLUSH_PAD_SAMPLES;
  if (packetCount < Math.ceil(padded / OPUS_FRAME_SAMPLES) || packetCount > Math.floor(padded / OPUS_FRAME_SAMPLES) + 1) {
    throw new Error(`Opus stream has ${packetCount} packets for ${totalSamples} samples.`);
  }
  if (sampleCount <= 0 || startSample < 0 || startSample + sampleCount > totalSamples) {
    throw new Error('Opus range is outside the recording.');
  }

  // Opus decodes at 48 kHz, so trimming is done in 48 kHz units. A stream that starts at packet k
  // decodes to 16 kHz input sample k*320 once its preskip is discarded, so the lead is up to 20 ms.
  const endSample = startSample + sampleCount;
  const firstPacket = Math.floor(startSample / OPUS_FRAME_SAMPLES);
  const lastPacket = Math.ceil((endSample * 3 + preskip48) / (3 * OPUS_FRAME_SAMPLES)) - 1;
  if (lastPacket >= packetCount) throw new Error('Opus stream ends before the recording.');
  const endPadding48 = (lastPacket + 1) * 3 * OPUS_FRAME_SAMPLES - preskip48 - endSample * 3;
  const duration48 = (endSample - firstPacket * OPUS_FRAME_SAMPLES) * 3;
  const frameMs = OPUS_FRAME_SAMPLES * 1000 / SPOOL_RATE;

  const clusters: Uint8Array[] = [];
  let cluster: Uint8Array[] = [];
  let clusterStart = 0;
  const count = lastPacket - firstPacket + 1;
  // A one-packet stream (about 13 ms of speech or less) decodes with its preskip misplaced in ffmpeg: send WAV.
  if (count < 2) throw new Error('Opus stream is shorter than two packets.');
  for (let index = 0; index < count; index += 1) {
    const packet = capture.packet(firstPacket + index);
    // Block timecodes are relative to their cluster, in milliseconds (TimecodeScale is 1 ms).
    const relative = (index - clusterStart) * frameMs;
    const track = [0x81, (relative >> 8) & 0xff, relative & 0xff];
    if (index === count - 1) {
      // The final block carries the end trim; a BlockGroup is the only place DiscardPadding can sit.
      cluster.push(element([0xa0], concat([
        element([0xa1], concat([Uint8Array.of(...track, 0x00), packet])),
        element([0x75, 0xa2], signedBytes(Math.round(endPadding48 * 1e9 / OPUS_RATE))),
      ])));
    } else {
      cluster.push(element([0xa3], concat([Uint8Array.of(...track, 0x80), packet])));
    }
    if ((index + 1) % CLUSTER_BLOCKS === 0 || index === count - 1) {
      clusters.push(element([0x1f, 0x43, 0xb6, 0x75], concat([
        element([0xe7], unsigned(clusterStart * frameMs)),
        ...cluster,
      ])));
      cluster = [];
      clusterStart = index + 1;
    }
  }

  const ebmlHeader = element([0x1a, 0x45, 0xdf, 0xa3], concat([
    element([0x42, 0x86], unsigned(1)),
    element([0x42, 0xf7], unsigned(1)),
    element([0x42, 0xf2], unsigned(4)),
    element([0x42, 0xf3], unsigned(8)),
    element([0x42, 0x82], ascii('webm')),
    element([0x42, 0x87], unsigned(2)),
    element([0x42, 0x85], unsigned(2)),
  ]));
  const info = element([0x15, 0x49, 0xa9, 0x66], concat([
    element([0x2a, 0xd7, 0xb1], unsigned(1_000_000)),
    element([0x44, 0x89], float64(duration48 * 1000 / OPUS_RATE)),
    element([0x4d, 0x80], ascii('shuddhalekhan')),
    element([0x57, 0x41], ascii('shuddhalekhan')),
  ]));
  const track = element([0x16, 0x54, 0xae, 0x6b], element([0xae], concat([
    element([0xd7], unsigned(1)),
    element([0x73, 0xc5], unsigned(1)),
    element([0x83], unsigned(2)),
    element([0x9c], unsigned(0)),
    element([0x86], ascii('A_OPUS')),
    element([0x63, 0xa2], codecPrivate),
    element([0x56, 0xaa], unsigned(Math.round(preskip48 * 1e9 / OPUS_RATE))),
    element([0x56, 0xbb], unsigned(80_000_000)),
    element([0xe1], concat([
      element([0xb5], float64(OPUS_RATE)),
      element([0x9f], unsigned(1)),
    ])),
  ])));
  return concat([ebmlHeader, element([0x18, 0x53, 0x80, 0x67], concat([info, track, ...clusters]))]);
}

/** Matroska element: id bytes, then a minimal-width size vint, then the payload. */
function element(id: number[], payload: Uint8Array): Uint8Array {
  const size = sizeVint(payload.byteLength);
  return concat([Uint8Array.from(id), size, payload]);
}

function sizeVint(value: number): Uint8Array {
  let length = 1;
  while (value >= 2 ** (7 * length) - 1) length += 1;
  if (length > 8) throw new Error('WebM element is too large.');
  const out = new Uint8Array(length);
  let rest = value;
  for (let index = length - 1; index >= 0; index -= 1) {
    out[index] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  out[0] = (out[0] ?? 0) | (0x80 >> (length - 1));
  return out;
}

function unsigned(value: number): Uint8Array {
  const bytes: number[] = [];
  let rest = Math.max(0, Math.round(value));
  do {
    bytes.unshift(rest % 256);
    rest = Math.floor(rest / 256);
  } while (rest > 0);
  return Uint8Array.from(bytes);
}

function signedBytes(value: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, BigInt(value));
  return out;
}

function float64(value: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, value);
  return out;
}

function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && a.every((byte, index) => byte === b[index]);
}
