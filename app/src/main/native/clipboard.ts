import koffi from 'koffi';
import { buildPasteStrategyEvents } from '../paste-strategy';
import type { PasteStrategy } from '../../types/ipc';
import { openX11ClipboardMonitor } from './x11-clipboard';
import { simulateX11Paste } from './x11-paste';
import { classifyDesktopSession } from '../dictation-delivery-policy';
import type { PasteDispatchResult } from '../paste-strategy';
import type { ClipboardSnapshot, TransientWrite, WindowsClipboardFormat } from '../clipboard-transaction-manager';

const INPUT_KEYBOARD = 1;

const INPUT_SIZE = 40; // sizeof(INPUT) on 64-bit Windows

const CF_DIB = 8;
const CF_UNICODETEXT = 13;
const CF_HDROP = 15;
const CF_DIBV5 = 17;
const GMEM_MOVEABLE = 0x0002;
const HWND_MESSAGE = -3;
const OPEN_CLIPBOARD_ATTEMPTS = 5;
// Registered formats Windows reads to keep an entry out of Win+V history and cloud sync.
// https://learn.microsoft.com/windows/win32/dataxchg/clipboard-formats#cloud-clipboard-and-clipboard-history-formats
const EXCLUSION_FORMATS = ['CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard'];
const DWORD_ZERO = Buffer.alloc(4);
// What a Dictation puts back. Not every format: apps such as Excel render each one on demand, which would stall the paste.
const PRESERVED_FORMATS = [CF_UNICODETEXT, CF_HDROP, CF_DIB, CF_DIBV5];
const PRESERVED_FORMAT_NAMES = [
  'HTML Format',
  'Rich Text Format',
  'PNG',
  'FileNameW',
  'UniformResourceLocatorW',
  'text/x-moz-url',
  'Chromium Web Custom MIME Data Format',
];
// Put back too, but no content of their own: whether files were cut or copied, and what keeps a password out of history.
const DROP_EFFECT_FORMAT = 'Preferred DropEffect';
const PRIVACY_FORMATS = ['ExcludeClipboardContentFromMonitorProcessing', ...EXCLUSION_FORMATS];

let win32Api: ReturnType<typeof loadWin32Api> | null = null;
let clipboardOwner: unknown = null;
let x11Monitor: ReturnType<typeof openX11ClipboardMonitor> | null = null;
let x11Sequence = 0;
let x11Observed = 0;

/** Loaded on first use so importing this module never touches user32.dll off Windows. */
function loadWin32Api() {
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  return {
    SendInput: user32.func('uint32_t __stdcall SendInput(uint32_t cInputs, uint8_t * pInputs, int32_t cbSize)'),
    GetLastError: kernel32.func('uint32_t __stdcall GetLastError()'),
    GetClipboardSequenceNumber: user32.func('uint32_t __stdcall GetClipboardSequenceNumber()'),
    CreateWindowExW: user32.func('void * __stdcall CreateWindowExW(uint32_t dwExStyle, str16 lpClassName, str16 lpWindowName, uint32_t dwStyle, int x, int y, int nWidth, int nHeight, intptr_t hWndParent, void *hMenu, void *hInstance, void *lpParam)'),
    OpenClipboard: user32.func('int32_t __stdcall OpenClipboard(void *hWndNewOwner)'),
    EmptyClipboard: user32.func('int32_t __stdcall EmptyClipboard()'),
    EnumClipboardFormats: user32.func('uint32_t __stdcall EnumClipboardFormats(uint32_t format)'),
    GetClipboardData: user32.func('void * __stdcall GetClipboardData(uint32_t uFormat)'),
    SetClipboardData: user32.func('void * __stdcall SetClipboardData(uint32_t uFormat, void *hMem)'),
    CloseClipboard: user32.func('int32_t __stdcall CloseClipboard()'),
    RegisterClipboardFormatW: user32.func('uint32_t __stdcall RegisterClipboardFormatW(str16 lpszFormat)'),
    GlobalAlloc: kernel32.func('void * __stdcall GlobalAlloc(uint32_t uFlags, uintptr_t dwBytes)'),
    GlobalLock: kernel32.func('void * __stdcall GlobalLock(void *hMem)'),
    GlobalUnlock: kernel32.func('int32_t __stdcall GlobalUnlock(void *hMem)'),
    GlobalFree: kernel32.func('void * __stdcall GlobalFree(void *hMem)'),
    GlobalSize: kernel32.func('uintptr_t __stdcall GlobalSize(void *hMem)'),
    RtlMoveMemory: kernel32.func('void __stdcall RtlMoveMemory(void *Destination, const void *Source, uintptr_t Length)'),
    Sleep: kernel32.func('void __stdcall Sleep(uint32_t dwMilliseconds)'),
  };
}

type Win32Api = ReturnType<typeof loadWin32Api>;

function win32Failure(api: Win32Api, call: string): Error {
  return new Error(`${call} failed (Win32 error ${Number(api.GetLastError())})`);
}

function registerFormat(api: Win32Api, name: string): number {
  const format = Number(api.RegisterClipboardFormatW(name));
  if (!format) throw win32Failure(api, 'RegisterClipboardFormatW');
  return format;
}

/** Runs `task` while this app holds the clipboard. Throws without calling it when another app keeps the clipboard locked. */
function withOpenClipboard<T>(api: Win32Api, task: () => T): T {
  // SetClipboardData needs a real owner: EmptyClipboard after OpenClipboard(NULL) leaves none.
  // A message-only window on the main thread is pumped by Electron's message loop.
  clipboardOwner ??= api.CreateWindowExW(0, 'STATIC', null, 0, 0, 0, 0, 0, HWND_MESSAGE, null, null, null);
  if (!clipboardOwner) throw win32Failure(api, 'CreateWindowExW');

  // Same bounded retry Chromium uses when another app briefly holds the clipboard.
  for (let attempt = 1; !api.OpenClipboard(clipboardOwner); attempt++) {
    if (attempt === OPEN_CLIPBOARD_ATTEMPTS) throw win32Failure(api, 'OpenClipboard');
    api.Sleep(5);
  }
  try {
    return task();
  }
  finally {
    api.CloseClipboard();
  }
}

/** Copies one format out of the open clipboard; null when its owner cannot provide it. */
function getClipboardBytes(api: Win32Api, format: number): Buffer | null {
  // The clipboard keeps ownership of the block, so it is never freed here.
  const memory = api.GetClipboardData(format);
  const size = memory ? Number(api.GlobalSize(memory)) : 0;
  const bytes = Buffer.allocUnsafe(size);
  const source = size ? api.GlobalLock(memory) : null;
  if (!source) return null;
  api.RtlMoveMemory(bytes, source, size);
  api.GlobalUnlock(memory);
  return bytes;
}

/** Copies bytes into a movable global block, the only kind the clipboard accepts. */
function allocateBlock(api: Win32Api, bytes: Buffer): unknown {
  const memory = api.GlobalAlloc(GMEM_MOVEABLE, bytes.length);
  if (!memory) throw win32Failure(api, 'GlobalAlloc');
  const target = api.GlobalLock(memory);
  if (!target) {
    const error = win32Failure(api, 'GlobalLock');
    api.GlobalFree(memory);
    throw error;
  }
  api.RtlMoveMemory(target, bytes, bytes.length);
  api.GlobalUnlock(memory);
  return memory;
}

/** Hands a block to the open clipboard. */
function setClipboardBlock(api: Win32Api, format: number, memory: unknown): void {
  // On success the system owns the block; on failure it is still ours to free.
  if (!api.SetClipboardData(format, memory)) {
    const error = win32Failure(api, 'SetClipboardData');
    api.GlobalFree(memory);
    throw error;
  }
}

/**
 * Stages paste text that Windows keeps out of clipboard history (Win+V) and cloud sync, only while
 * the clipboard still has `expectedSequence`. Deliberate copies go through Electron's ordinary write.
 * Throws only before touching the clipboard. Errors and logs never include the text.
 */
export function writeTransientClipboardText(text: string, expectedSequence: number): TransientWrite {
  const api = win32();
  const formats = EXCLUSION_FORMATS.map((name) => registerFormat(api, name));
  return withOpenClipboard(api, () => {
    // Checked under the lock, so a copy made after the snapshot is never overwritten.
    if (Number(api.GetClipboardSequenceNumber()) !== expectedSequence) return 'changed';
    if (!api.EmptyClipboard()) throw win32Failure(api, 'EmptyClipboard');
    try {
      // Exclusions go first so a failed write can never publish unmarked text to history.
      for (const format of formats) setClipboardBlock(api, format, allocateBlock(api, DWORD_ZERO));
      setClipboardBlock(api, CF_UNICODETEXT, allocateBlock(api, Buffer.from(`${text}\0`, 'utf16le')));
    }
    catch (error) {
      console.warn('Transient clipboard write failed after emptying the clipboard:', error);
      return 'cleared';
    }
    return 'staged';
  });
}

/**
 * Copies the Windows clipboard byte for byte, in its own order, to hand back to `restoreWindowsClipboard`.
 * `skippedFormats` is non-empty when there is content but none of it can be put back.
 */
export function captureWindowsClipboard(): ClipboardSnapshot {
  const api = win32();
  const preserved = new Set([...PRESERVED_FORMATS, ...PRESERVED_FORMAT_NAMES.map((name) => registerFormat(api, name))]);
  const privacyMarkers = new Set(PRIVACY_FORMATS.map((name) => registerFormat(api, name)));
  const dropEffect = registerFormat(api, DROP_EFFECT_FORMAT);
  return withOpenClipboard(api, () => {
    const windowsFormats: WindowsClipboardFormat[] = [];
    const skippedFormats: string[] = [];
    let hasContent = false;
    for (let format = Number(api.EnumClipboardFormats(0)); format; format = Number(api.EnumClipboardFormats(format))) {
      const isPrivacyMarker = privacyMarkers.has(format);
      const isHint = isPrivacyMarker || format === dropEffect;
      let bytes = isHint || preserved.has(format) ? getClipboardBytes(api, format) : null;
      // Apps may publish a marker without data; zero means "exclude" in each of them.
      if (isPrivacyMarker) bytes ??= DWORD_ZERO;
      if (bytes) windowsFormats.push({ format, bytes });
      if (isHint) continue;
      if (bytes) hasContent = true;
      else skippedFormats.push(`#${format}`);
    }
    // Losing an app's extra formats is fine while something it copied survives.
    return { wasEmpty: !hasContent, windowsFormats, skippedFormats: hasContent ? [] : skippedFormats };
  });
}

/**
 * Replaces the clipboard with captured formats, unless a copy made since `expectedSequence` owns it.
 * Throws, leaving the clipboard untouched, when another app holds it or memory runs out.
 */
export function restoreWindowsClipboard(formats: WindowsClipboardFormat[], expectedSequence: number): void {
  const api = win32();
  withOpenClipboard(api, () => {
    if (Number(api.GetClipboardSequenceNumber()) !== expectedSequence) return;
    // Blocks this app still owns; each leaves the list as it is handed over.
    const blocks: { format: number; memory: unknown }[] = [];
    try {
      // Every block is ready before the clipboard is emptied, so running out of memory cannot lose its content.
      for (const { format, bytes } of formats) blocks.push({ format, memory: allocateBlock(api, bytes) });
      if (!api.EmptyClipboard()) throw win32Failure(api, 'EmptyClipboard');
      for (let block = blocks.shift(); block; block = blocks.shift()) setClipboardBlock(api, block.format, block.memory);
    }
    finally {
      for (const { memory } of blocks) api.GlobalFree(memory);
    }
  });
}

function win32() {
  win32Api ??= loadWin32Api();
  return win32Api;
}

function buildKeyboardInput(vk: number, flags: number): Buffer {
  const buf = Buffer.alloc(INPUT_SIZE);
  buf.writeUInt32LE(INPUT_KEYBOARD, 0);
  buf.writeUInt16LE(vk, 8);
  buf.writeUInt16LE(0, 10); // wScan
  buf.writeUInt32LE(flags, 12);
  buf.writeUInt32LE(0, 16); // time
  buf.writeBigUInt64LE(BigInt(0), 24); // dwExtraInfo
  return buf;
}

export function getClipboardSequenceNumber(): number {
  if (process.platform !== 'win32') {
    if (classifyDesktopSession(process.platform, process.env) !== 'x11') {
      throw new Error('Clipboard ownership tracking is unavailable on this desktop.');
    }
    if (!x11Monitor) {
      x11Monitor = openX11ClipboardMonitor();
      x11Observed = 0;
      x11Sequence += 1;
      process.once('exit', () => x11Monitor?.close());
    }
    try {
      const observed = x11Monitor.sequence();
      x11Sequence += observed - x11Observed;
      x11Observed = observed;
      return x11Sequence;
    }
    catch (error) {
      x11Monitor.close();
      x11Monitor = null;
      throw error;
    }
  }
  // GetClipboardSequenceNumber returns a uint32_t value. Windows documents it as
  // "monotonically increasing", but it can wrap around after ~4 billion writes.
  // Callers compare snapshots with simple equality, so a wrap to the same value
  // would silently look like "no conflict". This is acceptable in practice for a
  // desktop dictation app, but callers should not rely on strict ordering across
  // wrap-around.
  return Number(win32().GetClipboardSequenceNumber());
}

export function simulatePaste(strategy: PasteStrategy = 'ctrl-v'): PasteDispatchResult {
  const events = buildPasteStrategyEvents(strategy);
  if (process.platform !== 'win32') {
    if (classifyDesktopSession(process.platform, process.env) === 'x11') {
      return simulateX11Paste(strategy);
    }
    return { acceptedEvents: 0 };
  }
  const { SendInput, GetLastError } = win32();
  const inputs = Buffer.concat(events.map((event) => buildKeyboardInput(event.vk, event.up ? 2 : 0)));

  const acceptedEvents = Number(SendInput(events.length, inputs, INPUT_SIZE));
  if (acceptedEvents < events.length) {
    const errorCode = Number(GetLastError());
    return { acceptedEvents, errorCode };
  }
  return { acceptedEvents };
}
