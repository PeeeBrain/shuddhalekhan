import { useEffect, useState } from 'react';
import type { BrowserFrame } from '../types/ipc';

/**
 * The agent browser's page, streamed from its headless Chrome, to watch. A click takes over: Chrome reopens in a
 * visible window, where the user's keyboard, paste and IME work natively. Each drawn frame is acked; an unmounted
 * view acks nothing, which pauses the stream.
 */
export function BrowserLiveView({ className = '' }: { className?: string }) {
  const [frame, setFrame] = useState<BrowserFrame | null>(null);

  useEffect(() => {
    const unsubscribe = window.electronAPI.subscribe('browser:frame', setFrame);
    window.electronAPI.send('browser:ack');
    return unsubscribe;
  }, []);

  return (
    <button
      type="button"
      aria-label="Agent browser page. Click to take over in a Chrome window."
      title="Take over the agent browser"
      onClick={() => window.electronAPI.send('browser:take-over')}
      className={`flex cursor-pointer items-center justify-center overflow-hidden rounded-md bg-muted/40 outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}
    >
      {frame ? (
        // Keyed per frame: an identical frame must still load and ack, or the paced stream stops.
        <img
          key={frame.seq}
          alt=""
          draggable={false}
          src={`data:image/jpeg;base64,${frame.data}`}
          onLoad={() => window.electronAPI.send('browser:ack', frame.seq)}
          className="max-h-full max-w-full select-none"
        />
      ) : (
        <span className="text-xs text-muted-foreground">Opening the agent browser…</span>
      )}
    </button>
  );
}
