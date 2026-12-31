import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { installElectronMock } from '../../../test/electron-mock';

const vi = { fn: mock };
let sendInputResult = 4;
let lastErrorCode = 0;

const funcs = new Map<string, ReturnType<typeof vi.fn>>();
const impls = new Map<string, (...args: never[]) => unknown>();

mock.module('koffi', () => ({
  default: {
    load: vi.fn(() => ({
    func: vi.fn((signature: string) => {
      const name = signature.split('(')[0].trim().split(' ').pop() ?? signature;
      const fn = vi.fn((...args: unknown[]) => {
          const impl = impls.get(name);
          if (impl) {
            return impl(...(args as never[]));
          }
          if (name === 'SendInput') {
            return sendInputResult;
          }
          if (name === 'GetLastError') {
            return lastErrorCode;
          }
          return 0;
        });
        funcs.set(name, fn);
        return fn;
      }),
    })),
    struct: vi.fn(() => ({})),
    proto: vi.fn(() => ({})),
    pointer: vi.fn(() => ({})),
    register: vi.fn(),
    unregister: vi.fn(),
    decode: vi.fn(),
  },
}));

installElectronMock();
mock.module('../../config', () => ({ getConfig: () => ({}) }));
const { ElectronClipboardAdapter } = await import('../../production-adapters');

import type {
  simulatePaste as SimulatePaste,
  writeTransientClipboardText as WriteTransientClipboardText,
} from '../../native/clipboard';

// The registered marker formats Windows reads; ids are arbitrary in the mock.
const HISTORY_FORMAT = 0xc001;
const CLOUD_FORMAT = 0xc002;
const CF_UNICODETEXT = 13;
const DWORD_ZERO = Buffer.alloc(4);

describe.skipIf(process.platform !== 'win32')('native transient clipboard write', () => {
  let writeTransientClipboardText: typeof WriteTransientClipboardText;
  let published: [number, Buffer][];
  let rejectFormat: number | null;
  let sequence: number;
  let openResults: number[];

  beforeEach(async () => {
    funcs.clear();
    impls.clear();
    lastErrorCode = 0;
    published = [];
    rejectFormat = null;
    sequence = 7;
    openResults = [];
    let open = false;
    const copied = new Map<object, Buffer>();
    const whileOpen = <T>(call: () => T) => {
      if (!open) throw new Error('clipboard used outside OpenClipboard/CloseClipboard');
      return call();
    };
    impls.set('RegisterClipboardFormatW', (name: string) =>
      ({ CanIncludeInClipboardHistory: HISTORY_FORMAT, CanUploadToCloudClipboard: CLOUD_FORMAT })[name] ?? 0);
    impls.set('CreateWindowExW', () => ({ owner: true }));
    impls.set('GetClipboardSequenceNumber', () => sequence);
    impls.set('OpenClipboard', () => {
      open = (openResults.shift() ?? 1) === 1;
      return Number(open);
    });
    impls.set('EmptyClipboard', () => whileOpen(() => 1));
    impls.set('CloseClipboard', () => whileOpen(() => {
      open = false;
      return 1;
    }));
    impls.set('GlobalAlloc', () => ({}));
    impls.set('GlobalLock', (memory: object) => memory);
    impls.set('RtlMoveMemory', (target: object, bytes: Buffer, length: number) => {
      copied.set(target, Buffer.from(bytes.subarray(0, length)));
    });
    impls.set('SetClipboardData', (format: number, memory: object) => whileOpen(() => {
      if (format === rejectFormat) return null;
      published.push([format, copied.get(memory) ?? Buffer.alloc(0)]);
      return memory;
    }));
    const mod = await import(`../../native/clipboard?test=${Date.now()}-${Math.random()}`);
    writeTransientClipboardText = mod.writeTransientClipboardText;
  });

  it('publishes the text with history and cloud exclusions in one owned clipboard transaction', () => {
    expect(writeTransientClipboardText('private words', 7)).toBe('staged');

    expect(published).toEqual([
      [HISTORY_FORMAT, DWORD_ZERO],
      [CLOUD_FORMAT, DWORD_ZERO],
      [CF_UNICODETEXT, Buffer.from('private words\0', 'utf16le')],
    ]);
    expect(funcs.get('OpenClipboard')).toHaveBeenCalledWith({ owner: true });
    expect(funcs.get('CloseClipboard')).toHaveBeenCalledTimes(1);
    expect(funcs.get('GlobalFree')).not.toHaveBeenCalled();
  });

  it('leaves a copy made while waiting for the clipboard untouched', () => {
    const open = impls.get('OpenClipboard');
    impls.set('OpenClipboard', (...args: never[]) => {
      sequence = 8;
      return open?.(...args);
    });

    expect(writeTransientClipboardText('private words', 7)).toBe('changed');

    expect(funcs.get('EmptyClipboard')).not.toHaveBeenCalled();
    expect(funcs.get('CloseClipboard')).toHaveBeenCalledTimes(1);
  });

  it('never publishes unmarked text when an exclusion cannot be set', () => {
    rejectFormat = CLOUD_FORMAT;

    expect(writeTransientClipboardText('private words', 7)).toBe('cleared');

    expect(published.map(([format]) => format)).not.toContain(CF_UNICODETEXT);
    expect(funcs.get('GlobalFree')).toHaveBeenCalledTimes(1);
    expect(funcs.get('CloseClipboard')).toHaveBeenCalledTimes(1);
  });

});

describe.skipIf(process.platform !== 'win32')('Windows clipboard preservation', () => {
  const CF_HDROP = 15;
  const CF_DIBV5 = 17;
  const registered = ['ExcludeClipboardContentFromMonitorProcessing', 'PNG', 'Preferred DropEffect', 'FileGroupDescriptorW', 'FileContents'];
  const id = (name: string) => 0xc100 + registered.indexOf(name);
  let clipboard: Map<number, Buffer>;
  let sequence: number;

  beforeEach(() => {
    funcs.clear();
    impls.clear();
    sequence = 1;
    let open = false;
    // Memory blocks are their own handles: a fresh one from GlobalAlloc, or the clipboard's from GetClipboardData.
    type Block = { bytes: Buffer };
    const others = new Map<string, number>();
    impls.set('RegisterClipboardFormatW', (name: string) => {
      if (registered.includes(name)) return id(name);
      if (!others.has(name)) others.set(name, 0xc200 + others.size);
      return others.get(name);
    });
    impls.set('CreateWindowExW', () => ({ owner: true }));
    impls.set('GetClipboardSequenceNumber', () => sequence);
    impls.set('OpenClipboard', () => Number(open = true));
    impls.set('CloseClipboard', () => Number(!(open = false)));
    impls.set('EmptyClipboard', () => {
      clipboard.clear();
      sequence += 1;
      return Number(open);
    });
    impls.set('EnumClipboardFormats', (previous: number) => {
      const formats = [...clipboard.keys()];
      return open ? formats[previous === 0 ? 0 : formats.indexOf(previous) + 1] ?? 0 : 0;
    });
    impls.set('GetClipboardData', (format: number): Block | null => {
      const bytes = clipboard.get(format);
      return open && bytes ? { bytes } : null;
    });
    impls.set('GlobalAlloc', (_flags: number, size: number): Block => ({ bytes: Buffer.alloc(size) }));
    impls.set('GlobalSize', (block: Block) => block.bytes.length);
    impls.set('GlobalLock', (block: Block) => block.bytes);
    impls.set('RtlMoveMemory', (target: Buffer, source: Buffer, length: number) => { source.copy(target, 0, 0, length); });
    impls.set('SetClipboardData', (format: number, block: Block) => {
      if (!open) return null;
      clipboard.set(format, block.bytes);
      return block;
    });
  });

  // The path list and drop effect are opaque bytes here; what matters is that they come back unchanged.
  for (const [copied, formats] of [
    ['files cut in Explorer', [[CF_HDROP, 'C:\\a.txt'], [id('Preferred DropEffect'), 'move']]],
    ['an image an app copied only as PNG', [[id('PNG'), 'png bytes']]],
    ['an image with transparency', [[CF_DIBV5, 'premultiplied bgra']]],
  ] as [string, [number, string][]][]) {
    it(`puts back ${copied} byte for byte after a Dictation paste`, () => {
      const original = formats.map(([format, content]): [number, Buffer] => [format, Buffer.from(content)]);
      clipboard = new Map(original);
      const adapter = new ElectronClipboardAdapter();

      const snapshot = adapter.captureSnapshot();
      expect(snapshot.skippedFormats).toEqual([]);
      expect(adapter.writeTransientText('transcript', sequence)).toBe('staged');
      expect(clipboard.has(CF_UNICODETEXT)).toBe(true);
      adapter.restoreSnapshot(snapshot, sequence);

      expect([...clipboard]).toEqual(original);
    });
  }

  it('keeps a copied password out of clipboard history when its app marked it without any data', () => {
    const marker = id('ExcludeClipboardContentFromMonitorProcessing');
    clipboard = new Map([[marker, Buffer.alloc(0)], [CF_UNICODETEXT, Buffer.from('secret')]]);
    const adapter = new ElectronClipboardAdapter();
    const snapshot = adapter.captureSnapshot();
    adapter.writeTransientText('transcript', sequence);

    adapter.restoreSnapshot(snapshot, sequence);

    expect([...clipboard.keys()]).toEqual([marker, CF_UNICODETEXT]);
  });

  it('leaves a copy made while the restore waits for the clipboard alone', () => {
    clipboard = new Map([[CF_HDROP, Buffer.from('old file')]]);
    const adapter = new ElectronClipboardAdapter();
    const snapshot = adapter.captureSnapshot();
    adapter.writeTransientText('transcript', sequence);
    const staged = sequence;
    const open = impls.get('OpenClipboard');
    impls.set('OpenClipboard', () => {
      clipboard = new Map([[CF_HDROP, Buffer.from('new file')]]);
      sequence += 1;
      return open?.();
    });

    adapter.restoreSnapshot(snapshot, staged);

    expect(clipboard.get(CF_HDROP)?.toString()).toBe('new file');
  });

  it('reports files it cannot put back, such as a mail attachment, instead of treating the clipboard as empty', () => {
    clipboard = new Map([[id('FileGroupDescriptorW'), Buffer.from('names')], [id('FileContents'), Buffer.from('stream')],
      [id('Preferred DropEffect'), Buffer.from('copy')]]);

    expect(new ElectronClipboardAdapter().captureSnapshot().skippedFormats).not.toEqual([]);
  });
});

// SendInput dispatch; native X11 dispatch has an isolated-server integration test.
describe.skipIf(process.platform !== 'win32')('native clipboard paste dispatch', () => {
  let simulatePaste: typeof SimulatePaste;

  beforeEach(async () => {
    sendInputResult = 4;
    lastErrorCode = 0;
    funcs.clear();
    impls.clear();
    const mod = await import(`../../native/clipboard?test=${Date.now()}-${Math.random()}`);
    simulatePaste = mod.simulatePaste;
  });

  it('encodes ctrl-v as Win32 INPUT records with key releases', () => {
    simulatePaste();
    const expected = Buffer.alloc(160);
    for (const [index, vk, flags] of [[0, 0x11, 0], [1, 0x56, 0], [2, 0x56, 2], [3, 0x11, 2]]) {
      expected.writeUInt32LE(1, index * 40);
      expected.writeUInt16LE(vk, index * 40 + 8);
      expected.writeUInt32LE(flags, index * 40 + 12);
    }
    expect(funcs.get('SendInput')).toHaveBeenCalledWith(4, expected, 40);
  });

});
