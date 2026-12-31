import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { electronMock, installElectronMock, resetElectronMock } from '../../test/electron-mock';

installElectronMock();
mock.module('electron-store', () => ({ default: class {
  values: Record<string, unknown>;
  constructor({ defaults }: { defaults: Record<string, unknown> }) { this.values = { ...defaults }; }
  get(key: string) { return this.values[key]; }
  set(key: string, value: unknown) { this.values[key] = value; }
} }));
const { ElectronClipboardAdapter } = await import('../production-adapters');

// Windows copies the raw clipboard instead; see native/clipboard.test.ts.
describe('clipboard preservation through Electron', () => {
  const { platform } = process;
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    resetElectronMock();
  });
  afterAll(() => {
    Object.defineProperty(process, 'platform', { value: platform });
  });

  it('restores rich text and its plain representation in one clipboard replacement', () => {
    electronMock.clipboard.availableFormats.mockReturnValue(['text/plain', 'text/html', 'text/rtf']);
    electronMock.clipboard.readText.mockReturnValue('hello');
    electronMock.clipboard.readHTML.mockReturnValue('<b>hello</b>');
    electronMock.clipboard.readRTF.mockReturnValue('{\\rtf1 hello}');
    const adapter = new ElectronClipboardAdapter();
    const snapshot = adapter.captureSnapshot();

    adapter.restoreSnapshot(snapshot, 1);

    expect(electronMock.clipboard.write).toHaveBeenCalledTimes(1);
    expect(electronMock.clipboard.write).toHaveBeenCalledWith({
      text: 'hello', html: '<b>hello</b>', rtf: '{\\rtf1 hello}',
      image: undefined, bookmark: undefined,
    });
    expect(electronMock.clipboard.writeText).not.toHaveBeenCalled();
    expect(electronMock.clipboard.writeHTML).not.toHaveBeenCalled();
    expect(electronMock.clipboard.writeRTF).not.toHaveBeenCalled();
  });

  it('keeps the clipboard image as read, so an image paste never encodes or decodes it on the main thread', () => {
    const image = {
      isEmpty: () => false,
      getSize: () => ({ width: 1920, height: 1080 }),
      toPNG: () => { throw new Error('encoded on the main thread'); },
    };
    electronMock.clipboard.availableFormats.mockReturnValue(['image/png']);
    electronMock.clipboard.readImage.mockReturnValue(image);
    const adapter = new ElectronClipboardAdapter();
    const snapshot = adapter.captureSnapshot();

    adapter.restoreSnapshot(snapshot, 1);
    adapter.restoreSnapshot(snapshot, 1);

    expect(electronMock.nativeImage.createFromBuffer).not.toHaveBeenCalled();
    expect(electronMock.clipboard.write).toHaveBeenCalledTimes(2);
    for (const [data] of electronMock.clipboard.write.mock.calls) {
      expect((data as { image?: unknown }).image).toBe(image);
    }
  });

  it('restores text and an image together in one clipboard replacement', () => {
    const image = {
      isEmpty: () => false,
      getSize: () => ({ width: 64, height: 64 }),
      toPNG: () => Buffer.alloc(100),
    };
    electronMock.clipboard.availableFormats.mockReturnValue(['text/plain', 'image/png']);
    electronMock.clipboard.readText.mockReturnValue('caption');
    electronMock.clipboard.readImage.mockReturnValue(image);
    const adapter = new ElectronClipboardAdapter();

    adapter.restoreSnapshot(adapter.captureSnapshot(), 1);

    expect(electronMock.clipboard.write).toHaveBeenCalledTimes(1);
    expect(electronMock.clipboard.write).toHaveBeenCalledWith({
      text: 'caption', html: undefined, rtf: undefined, image, bookmark: undefined,
    });
  });

  it('never blocks a paste over the size of a clipboard image', () => {
    const image = { isEmpty: () => false, getSize: () => ({ width: 7680, height: 2160 }), toPNG: () => Buffer.alloc(2000) };
    electronMock.clipboard.availableFormats.mockReturnValue(['image/png']);
    electronMock.clipboard.readImage.mockReturnValue(image);

    const snapshot = new ElectronClipboardAdapter(1000).captureSnapshot();

    expect(snapshot.image).toBe(image as never);
    expect(snapshot.skippedFormats).toEqual([]);
  });
});
