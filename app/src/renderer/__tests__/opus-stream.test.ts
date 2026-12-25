import { afterEach, describe, expect, it, vi } from 'bun:test';
import { createOpusStream } from '../opus-stream';

const saved = { AudioEncoder: globalThis.AudioEncoder, AudioData: globalThis.AudioData };

/** An encoder that emits one packet per batch; `flush` decides how stopping ends. */
function installEncoder(flush: () => Promise<void>) {
  class FakeEncoder {
    state = 'unconfigured';
    constructor(private readonly init: AudioEncoderInit) {}
    configure() { this.state = 'configured'; }
    encode() {
      const packet = { byteLength: 1, copyTo: (target: Uint8Array) => target.fill(7) } as unknown as EncodedAudioChunk;
      this.init.output(packet, { decoderConfig: { codec: 'opus', sampleRate: 16_000, numberOfChannels: 1, description: new Uint8Array(19) } });
    }
    flush() { return flush(); }
    close() { this.state = 'closed'; }
  }
  Object.assign(globalThis, { AudioEncoder: FakeEncoder, AudioData: class { close() {} } });
}

afterEach(() => {
  vi.useRealTimers();
  Object.assign(globalThis, saved);
});

describe('Opus encoding at stop', () => {
  it('an encoder that hangs does not hold the recording; it goes up as WAV', async () => {
    vi.useFakeTimers();
    installEncoder(() => new Promise(() => {}));
    const stream = createOpusStream()!;
    stream.push(new Uint8Array(640));

    const finishing = stream.finish();
    vi.runAllTimers();
    await finishing;

    expect(stream.drain()).toBeNull();
  });

  it('an encoder that stalls mid-recording stops being fed, so a long recording cannot pile up audio', () => {
    let queued = 0;
    class StalledEncoder {
      state = 'unconfigured';
      encodeQueueSize = 0;
      configure() { this.state = 'configured'; }
      encode() { queued = ++this.encodeQueueSize; }
      close() { this.state = 'closed'; queued = 0; }
    }
    Object.assign(globalThis, { AudioEncoder: StalledEncoder, AudioData: class { close() {} } });
    const stream = createOpusStream()!;
    // One minute of 20 ms batches.
    for (let i = 0; i < 3000; i += 1) stream.push(new Uint8Array(640));

    expect(queued).toBe(0);
    expect(stream.drain()).toBeNull();
  });

  it('hands over every packet when the encoder finishes', async () => {
    installEncoder(async () => {});
    const stream = createOpusStream()!;
    stream.push(new Uint8Array(640));
    await stream.finish();

    // The batch and the flush pad: two packets of one byte, each behind a 6-byte header.
    expect(stream.drain()?.frames.byteLength).toBe(14);
  });
});
