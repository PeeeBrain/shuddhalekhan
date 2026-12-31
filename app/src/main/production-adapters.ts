import { clipboard } from 'electron';
import { resolvePasteStrategy } from './paste-strategy';
import { getConfig } from './config';
import { captureWindowsClipboard, restoreWindowsClipboard, writeTransientClipboardText } from './native/clipboard';
import type {
  ClipboardIO,
  ClipboardSnapshot,
  TransientWrite,
} from './clipboard-transaction-manager';

const PLAIN_TEXT_FORMAT = 'text/plain';
const HTML_FORMAT = 'text/html';
const RTF_FORMATS = new Set(['text/rtf', 'Rich Text Format']);
const PNG_FORMAT = 'image/png';
const BOOKMARK_FORMATS = new Set([
  'text/uri-list',
  'URL Bookmark',
  'UniformResourceLocatorW',
]);
const BOOKMARK_SKIP_LABEL = 'URL Bookmark';

const SUPPORTED_FORMATS = new Set([
  PLAIN_TEXT_FORMAT,
  HTML_FORMAT,
  ...RTF_FORMATS,
  PNG_FORMAT,
  ...BOOKMARK_FORMATS,
]);

function stringByteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function hasAnyFormat(formats: string[], candidates: Set<string>): boolean {
  return formats.some((format) => candidates.has(format));
}

export class ElectronClipboardAdapter implements ClipboardIO {
  constructor(private maxSize = 50 * 1024 * 1024) {}

  public captureSnapshot(): ClipboardSnapshot {
    // Electron cannot read copied files or a lone "PNG" format on Windows, and it re-encodes image alpha.
    if (process.platform === 'win32') return captureWindowsClipboard();
    const formats = clipboard.availableFormats();
    const skippedFormats = new Set<string>();
    for (const format of formats) {
      if (!SUPPORTED_FORMATS.has(format)) {
        skippedFormats.add(format);
      }
    }

    const snapshot: ClipboardSnapshot = { wasEmpty: true, skippedFormats: [] };
    let usedSize = 0;

    if (formats.includes(PLAIN_TEXT_FORMAT)) {
      const text = clipboard.readText();
      if (text) {
        const size = stringByteLength(text);
        if (size <= this.maxSize) {
          snapshot.wasEmpty = false;
          snapshot.text = text;
          usedSize += size;
        } else {
          skippedFormats.add(PLAIN_TEXT_FORMAT);
        }
      }
    }

    if (formats.includes(HTML_FORMAT)) {
      const html = clipboard.readHTML();
      if (html) {
        const size = stringByteLength(html);
        if (usedSize + size <= this.maxSize) {
          snapshot.wasEmpty = false;
          snapshot.html = html;
          usedSize += size;
        } else {
          skippedFormats.add(HTML_FORMAT);
        }
      }
    }

    if (hasAnyFormat(formats, RTF_FORMATS)) {
      const rtf = clipboard.readRTF();
      if (rtf) {
        const size = stringByteLength(rtf);
        if (usedSize + size <= this.maxSize) {
          snapshot.wasEmpty = false;
          snapshot.rtf = rtf;
          usedSize += size;
        } else {
          skippedFormats.add('text/rtf');
        }
      }
    }

    if (hasAnyFormat(formats, BOOKMARK_FORMATS)) {
      const bookmark = clipboard.readBookmark();
      if (bookmark && (bookmark.title || bookmark.url)) {
        const size = stringByteLength(bookmark.title) + stringByteLength(bookmark.url);
        if (usedSize + size <= this.maxSize
          && (snapshot.text === undefined || snapshot.text === bookmark.url)) {
          snapshot.wasEmpty = false;
          snapshot.bookmark = bookmark;
        } else {
          skippedFormats.add(BOOKMARK_SKIP_LABEL);
        }
      }
    }

    if (formats.includes(PNG_FORMAT)) {
      const image = clipboard.readImage();
      if (image && !image.isEmpty()) {
        // Kept as read and handed back on restore: encoding a photo-like 4K image as PNG stalls main for over a second
        // before the paste. readImage has already loaded the pixels, so the size cap has nothing left to save here.
        snapshot.wasEmpty = false;
        snapshot.image = image;
      }
    }

    snapshot.skippedFormats = [...skippedFormats];
    return snapshot;
  }

  public restoreSnapshot(snapshot: ClipboardSnapshot, expectedSequence: number): void {
    if (snapshot.windowsFormats) {
      restoreWindowsClipboard(snapshot.windowsFormats, expectedSequence);
    } else if (snapshot.wasEmpty) {
      clipboard.clear();
    } else {
      // Each write replaces the clipboard; restore all representations together.
      clipboard.write({
        text: snapshot.text ?? snapshot.bookmark?.url,
        html: snapshot.html,
        rtf: snapshot.rtf,
        image: snapshot.image,
        bookmark: snapshot.bookmark?.title,
      });
    }
  }

  public writeText(text: string): void {
    clipboard.writeText(text);
  }

  public writeTransientText(text: string, expectedSequence: number): TransientWrite {
    // Electron cannot add Windows' history and cloud exclusion formats or check the sequence under
    // the clipboard lock; other desktops have neither, so the manager's earlier check stands.
    if (process.platform === 'win32') return writeTransientClipboardText(text, expectedSequence);
    clipboard.writeText(text);
    return 'staged';
  }
}

export function resolveConfiguredPasteStrategy(executablePath: string | null) {
  return resolvePasteStrategy(executablePath, getConfig().pasteStrategy);
}
