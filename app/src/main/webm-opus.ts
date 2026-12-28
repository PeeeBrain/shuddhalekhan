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

  /**
   * The packets so far, for a live reader that streams them while recording. Null once the
   * collector has given up on this recording. `head` is null until the renderer has sent it.
   */
  peek(): OpusView | null {
    if (this.failed) return null;
    return {
      head: this.head,
      packetCount: this.locations.length / 3,
      packet: (index) => this.packetAt(index),
    };
  }

  private packetAt(index: number): Uint8Array {
    const at = index * 3;
    return this.pages[this.locations[at]!]!.subarray(this.locations[at + 1], this.locations[at + 1]! + this.locations[at + 2]!);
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

/** The packets so far while recording: `head` is null until it arrives. Packets stay valid until the collector takes or clears them. */
export interface OpusView {
  head: Uint8Array | null;
  packetCount: number;
  packet(index: number): Uint8Array;
}

/** Where a trimmed recording starts and ends in the packet stream, and what the WebM must state about it. */
interface OpusTrimPlan {
  codecPrivate: Uint8Array;
  preskip48: number;
  firstPacket: number;
  lastPacket: number;
  endPadding48: number;
  duration48: number;
}

/** The WebM track's CodecPrivate (the OpusHead with its preskip in 48 kHz samples) and that preskip. */
interface OpusTrack {
  codecPrivate: Uint8Array;
  preskip48: number;
}

function opusTrack(head: Uint8Array): OpusTrack {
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
  return { codecPrivate, preskip48 };
}

/**
 * Validates an OpusHead and the packet count, then works out the trim for
 * `[startSample, startSample + sampleCount)` of a spool of `totalSamples`. Shared by the complete
 * WebM and the live one, so both state the same preskip and trim.
 */
function planOpusTrim(head: Uint8Array, packetCount: number, totalSamples: number, startSample: number, sampleCount: number): OpusTrimPlan {
  const { codecPrivate, preskip48 } = opusTrack(head);
  // Chromium's flush adds one packet beyond the padded frame count when the last frame has no room for
  // its lookahead, so the count is bounded rather than exact. Coverage is checked below; gaps are caught by the collector.
  const padded = totalSamples + OPUS_FLUSH_PAD_SAMPLES;
  if (packetCount < Math.ceil(padded / OPUS_FRAME_SAMPLES) || packetCount > Math.ceil(padded / OPUS_FRAME_SAMPLES) + 1) {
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
  // A one-packet stream (about 13 ms of speech or less) decodes with its preskip misplaced in ffmpeg: send WAV.
  if (lastPacket - firstPacket + 1 < 2) throw new Error('Opus stream is shorter than two packets.');
  return {
    codecPrivate,
    preskip48,
    firstPacket,
    lastPacket,
    endPadding48: (lastPacket + 1) * 3 * OPUS_FRAME_SAMPLES - preskip48 - endSample * 3,
    duration48: (endSample - firstPacket * OPUS_FRAME_SAMPLES) * 3,
  };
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
  const plan = planOpusTrim(capture.head, capture.packetCount, totalSamples, startSample, sampleCount);
  const clusters: Uint8Array[] = [];
  let cluster: Uint8Array[] = [];
  let clusterStart = 0;
  const count = plan.lastPacket - plan.firstPacket + 1;
  for (let index = 0; index < count; index += 1) {
    const packet = capture.packet(plan.firstPacket + index);
    // The final block carries the end trim; a BlockGroup is the only place DiscardPadding can sit.
    cluster.push(index === count - 1
      ? finalBlock(index - clusterStart, packet, plan.endPadding48)
      : simpleBlock(index - clusterStart, packet));
    if ((index + 1) % CLUSTER_BLOCKS === 0 || index === count - 1) {
      clusters.push(element([0x1f, 0x43, 0xb6, 0x75], concat([
        element([0xe7], unsigned(clusterStart * FRAME_MS)),
        ...cluster,
      ])));
      cluster = [];
      clusterStart = index + 1;
    }
  }
  const duration = plan.duration48 * 1000 / OPUS_RATE;
  return concat([
    ebmlHeader(),
    element([0x18, 0x53, 0x80, 0x67], concat([infoElement(duration), trackElement(plan.codecPrivate, plan.preskip48), ...clusters])),
  ]);
}

/**
 * The same WebM as buildOpusWebm, written while the recording is still going: the Segment and each
 * Cluster have unknown sizes (as browsers' MediaRecorder writes them), so nothing has to be known
 * ahead. The header needs only the OpusHead; packets come in order from packet 0, the last one
 * carries the end trim, and nothing is written after it.
 */
export class LiveOpusWebm {
  /** EBML header, Segment, Info and Tracks: the start of the file. */
  readonly header: Uint8Array;
  private readonly head: Uint8Array;

  constructor(head: Uint8Array) {
    const track = opusTrack(head);
    this.head = Uint8Array.from(head);
    this.header = concat([
      ebmlHeader(),
      UNKNOWN_SIZE_SEGMENT,
      infoElement(null),
      trackElement(track.codecPrivate, track.preskip48),
    ]);
  }

  /** Packet `index` of the stream, packet 0 first. A cluster opens every CLUSTER_BLOCKS packets. */
  block(index: number, packet: Uint8Array): Uint8Array {
    const opensCluster = index % CLUSTER_BLOCKS === 0;
    const relative = index % CLUSTER_BLOCKS;
    return concat([
      opensCluster ? UNKNOWN_SIZE_CLUSTER : EMPTY,
      opensCluster ? element([0xe7], unsigned(index * FRAME_MS)) : EMPTY,
      simpleBlock(relative, packet),
    ]);
  }

  /**
   * Blocks for packets [from, to) as one buffer, so a batch is one request-body chunk: a chunk per
   * 20 ms packet costs a TLS record and a chunk header each, about 1.8x the bytes for a 15 s clip.
   */
  blocks(view: OpusView, from: number, to: number): Uint8Array {
    const parts: Uint8Array[] = [];
    for (let index = from; index < to; index += 1) parts.push(this.block(index, view.packet(index)));
    return concat(parts);
  }

  /**
   * Everything from packet `sent` to the end of the file, once the recording has ended. The last
   * packet's block carries the end trim, so it is written here and never before. `sent` is how many
   * packets block() has already written; a trim that would have to change one of those throws.
   */
  tail(capture: OpusCapture, totalSamples: number, sent: number): Uint8Array {
    const plan = planOpusTrim(this.head, capture.packetCount, totalSamples, 0, totalSamples);
    if (sent > plan.lastPacket) throw new Error('Live packets run past the end of the recording.');
    const parts: Uint8Array[] = [];
    for (let index = sent; index < plan.lastPacket; index += 1) {
      parts.push(this.block(index, capture.packet(index)));
    }
    const last = plan.lastPacket;
    const opensCluster = last % CLUSTER_BLOCKS === 0;
    parts.push(
      opensCluster ? UNKNOWN_SIZE_CLUSTER : EMPTY,
      opensCluster ? element([0xe7], unsigned(last * FRAME_MS)) : EMPTY,
      finalBlock(last % CLUSTER_BLOCKS, capture.packet(last), plan.endPadding48),
    );
    return concat(parts);
  }
}

const FRAME_MS = OPUS_FRAME_SAMPLES * 1000 / SPOOL_RATE;
const EMPTY = new Uint8Array(0);
/** An element whose size is unknown: a live writer's Segment and Clusters. */
const UNKNOWN_SIZE = Uint8Array.of(0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff);
const UNKNOWN_SIZE_SEGMENT = concat([Uint8Array.of(0x18, 0x53, 0x80, 0x67), UNKNOWN_SIZE]);
const UNKNOWN_SIZE_CLUSTER = concat([Uint8Array.of(0x1f, 0x43, 0xb6, 0x75), UNKNOWN_SIZE]);

function ebmlHeader(): Uint8Array {
  return element([0x1a, 0x45, 0xdf, 0xa3], concat([
    element([0x42, 0x86], unsigned(1)),
    element([0x42, 0xf7], unsigned(1)),
    element([0x42, 0xf2], unsigned(4)),
    element([0x42, 0xf3], unsigned(8)),
    element([0x42, 0x82], ascii('webm')),
    element([0x42, 0x87], unsigned(2)),
    element([0x42, 0x85], unsigned(2)),
  ]));
}

/** Segment Info; `durationMs` is null when the writer does not know the length yet. */
function infoElement(durationMs: number | null): Uint8Array {
  return element([0x15, 0x49, 0xa9, 0x66], concat([
    element([0x2a, 0xd7, 0xb1], unsigned(1_000_000)),
    ...(durationMs === null ? [] : [element([0x44, 0x89], float64(durationMs))]),
    element([0x4d, 0x80], ascii('shuddhalekhan')),
    element([0x57, 0x41], ascii('shuddhalekhan')),
  ]));
}

function trackElement(codecPrivate: Uint8Array, preskip48: number): Uint8Array {
  return element([0x16, 0x54, 0xae, 0x6b], element([0xae], concat([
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
}

/** A SimpleBlock; `relativeFrames` counts packets from its cluster's first. */
function simpleBlock(relativeFrames: number, packet: Uint8Array): Uint8Array {
  return element([0xa3], concat([Uint8Array.of(...blockTrack(relativeFrames), 0x80), packet]));
}

/** A BlockGroup holding the block and its DiscardPadding (the end trim, in nanoseconds). */
function finalBlock(relativeFrames: number, packet: Uint8Array, endPadding48: number): Uint8Array {
  return element([0xa0], concat([
    element([0xa1], concat([Uint8Array.of(...blockTrack(relativeFrames), 0x00), packet])),
    element([0x75, 0xa2], signedBytes(Math.round(endPadding48 * 1e9 / OPUS_RATE))),
  ]));
}

/** Track number 1 and the block's timecode, in milliseconds from its cluster (TimecodeScale is 1 ms). */
function blockTrack(relativeFrames: number): number[] {
  const relative = relativeFrames * FRAME_MS;
  return [0x81, (relative >> 8) & 0xff, relative & 0xff];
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
