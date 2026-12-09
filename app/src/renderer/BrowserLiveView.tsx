import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, WheelEvent } from 'react';
import type { BrowserFrame, BrowserInput } from '../types/ipc';

/**
 * The agent browser's page, streamed from its headless Chrome. Watching: a click takes over. Driving: the user's
 * mouse and keys go to the page, mapped from this image to page pixels. Each drawn frame is acked; an unmounted
 * view acks nothing, which pauses the stream.
 */
export function BrowserLiveView({ driving, className = '' }: { driving: boolean; className?: string }) {
  const [frame, setFrame] = useState<BrowserFrame | null>(null);
  const image = useRef<HTMLImageElement | null>(null);
  const surface = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const unsubscribe = window.electronAPI.subscribe('browser:frame', setFrame);
    window.electronAPI.send('browser:ack');
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (driving) surface.current?.focus();
  }, [driving]);

  const send = (input: BrowserInput) => window.electronAPI.send('browser:input', input);

  /** Client point to page point; null outside the drawn page. */
  const pagePoint = (event: MouseEvent | WheelEvent) => {
    const rect = image.current?.getBoundingClientRect();
    if (!rect || !frame || rect.width === 0) return null;
    const x = (event.clientX - rect.left) * frame.width / rect.width;
    const y = (event.clientY - rect.top) * frame.height / rect.height;
    return x < 0 || y < 0 || x > frame.width || y > frame.height ? null : { x: Math.round(x), y: Math.round(y) };
  };

  const mouse = (eventType: 'mousePressed' | 'mouseReleased' | 'mouseMoved') => (event: MouseEvent) => {
    if (!driving) return;
    event.preventDefault();
    const point = pagePoint(event);
    if (!point) return;
    const button = eventType === 'mouseMoved'
      ? (event.buttons & 1 ? 'left' : event.buttons & 2 ? 'right' : event.buttons & 4 ? 'middle' : 'none')
      : (['left', 'middle', 'right'] as const)[event.button] ?? 'none';
    send({
      type: 'input_mouse', eventType, ...point, button, buttons: event.buttons,
      clickCount: eventType === 'mousePressed' ? Math.max(1, event.detail) : 0, modifiers: modifiers(event),
    });
  };

  const key = (eventType: 'keyDown' | 'keyUp') => (event: KeyboardEvent) => {
    if (!driving) return;
    event.preventDefault();
    // Headless Chrome has no clipboard of its own: main reads ours on this keystroke and types it in.
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
      if (eventType === 'keyDown') window.electronAPI.send('browser:paste');
      return;
    }
    send(keyMessage(event, eventType));
  };

  return (
    <div
      ref={surface}
      tabIndex={driving ? 0 : -1}
      role={driving ? 'application' : 'button'}
      aria-label={driving ? 'Agent browser page. You are in control.' : 'Agent browser page. Click to take over.'}
      title={driving ? undefined : 'Take over the agent browser'}
      onClick={driving ? undefined : () => window.electronAPI.send('browser:take-over')}
      onKeyDown={key('keyDown')}
      onKeyUp={key('keyUp')}
      onContextMenu={event => event.preventDefault()}
      className={`flex items-center justify-center overflow-hidden rounded-md bg-muted/40 outline-none ${driving ? 'cursor-default' : 'cursor-pointer'} ${className}`}
    >
      {frame ? (
        <img
          ref={image}
          alt=""
          draggable={false}
          src={`data:image/jpeg;base64,${frame.data}`}
          onLoad={() => window.electronAPI.send('browser:ack', frame.seq)}
          onMouseDown={mouse('mousePressed')}
          onMouseUp={mouse('mouseReleased')}
          onMouseMove={mouse('mouseMoved')}
          onWheel={event => {
            if (!driving) return;
            const point = pagePoint(event);
            if (point) send({ type: 'input_mouse', eventType: 'mouseWheel', ...point, button: 'none', clickCount: 0, deltaX: event.deltaX, deltaY: event.deltaY, modifiers: modifiers(event) });
          }}
          className="max-h-full max-w-full select-none"
        />
      ) : (
        <p className="text-xs text-muted-foreground">Opening the agent browser…</p>
      )}
    </div>
  );
}

function modifiers(event: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
  return (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
}

// Key mapping follows agent-browser 0.45.0's own dashboard client, so its stream server sees what it expects.
const SPECIAL_KEYS: Partial<Record<string, { text?: string; keyCode: number }>> = {
  Enter: { text: '\r', keyCode: 13 }, Tab: { text: '\t', keyCode: 9 }, Backspace: { text: '\b', keyCode: 8 },
  Escape: { keyCode: 27 }, ArrowLeft: { keyCode: 37 }, ArrowUp: { keyCode: 38 }, ArrowRight: { keyCode: 39 },
  ArrowDown: { keyCode: 40 }, Delete: { keyCode: 46 }, Home: { keyCode: 36 }, End: { keyCode: 35 },
  PageUp: { keyCode: 33 }, PageDown: { keyCode: 34 },
};
const CODE_KEYS: Partial<Record<string, number>> = {
  Space: 32, Minus: 189, Equal: 187, BracketLeft: 219, BracketRight: 221, Backslash: 220, Semicolon: 186, Quote: 222,
  Backquote: 192, Comma: 188, Period: 190, Slash: 191, ShiftLeft: 16, ShiftRight: 16, ControlLeft: 17,
  ControlRight: 17, AltLeft: 18, AltRight: 18, MetaLeft: 91, MetaRight: 92, Insert: 45,
};

function keyCode({ code, key }: KeyboardEvent) {
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return 48 + Number(code[5]);
  if (/^Numpad[0-9]$/.test(code)) return 96 + Number(code[6]);
  if (/^F([1-9]|1[0-2])$/.test(code)) return 111 + Number(code.slice(1));
  return CODE_KEYS[code] ?? SPECIAL_KEYS[key]?.keyCode ?? 0;
}

function keyMessage(event: KeyboardEvent, eventType: 'keyDown' | 'keyUp'): BrowserInput {
  // A shortcut (Ctrl+A, Alt+F) carries no text, so the page sees the command rather than a typed letter.
  const shortcut = event.ctrlKey || event.metaKey || (event.altKey && !event.getModifierState('AltGraph'));
  const text = eventType === 'keyDown' && !shortcut
    ? SPECIAL_KEYS[event.key]?.text ?? ([...event.key].length === 1 ? event.key : undefined)
    : undefined;
  return {
    type: 'input_keyboard',
    eventType: eventType === 'keyDown' && text === undefined ? 'rawKeyDown' : eventType,
    key: event.key, code: event.code, ...(text !== undefined ? { text } : {}),
    windowsVirtualKeyCode: keyCode(event), modifiers: modifiers(event),
  };
}
