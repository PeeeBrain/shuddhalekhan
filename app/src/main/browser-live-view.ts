import WebSocket from 'ws';
import type { BrowserFrame, BrowserInput } from '../types/ipc';

/**
 * Relays the agent browser's own stream (agent-browser's CDP screencast on a localhost port) to the runtime shell,
 * and the user's input back while they drive. Ack pacing: agent-browser sends the next frame only after the shown
 * one is acknowledged, so a hidden live view (nothing acking) costs nothing.
 */
export class BrowserLiveView {
  private socket: WebSocket | null = null;
  private lastFrame: BrowserFrame | null = null;

  constructor(private readonly onFrame: (frame: BrowserFrame) => void) {}

  connect(port: number): void {
    this.close();
    // ponytail: one attempt; the stream is up by the time the sidecar reports it, retry if that proves flaky.
    const socket = new WebSocket(`ws://127.0.0.1:${port}/?pacing=ack&maxFps=10`);
    this.socket = socket;
    socket.on('message', data => {
      let message: { type?: unknown; seq?: unknown; data?: unknown; metadata?: { deviceWidth?: unknown; deviceHeight?: unknown } };
      try { message = JSON.parse(String(data)); } catch { return; }
      if (message.type !== 'frame' || typeof message.seq !== 'number' || typeof message.data !== 'string') return;
      const width = Number(message.metadata?.deviceWidth);
      const height = Number(message.metadata?.deviceHeight);
      if (!(width > 0 && height > 0)) return;
      this.lastFrame = { seq: message.seq, data: message.data, width, height };
      this.onFrame(this.lastFrame);
    });
    socket.on('error', error => console.error('Agent browser live view failed:', error.message));
    socket.on('close', () => { if (this.socket === socket) this.socket = null; });
  }

  /** A frame the live view drew, or (no seq) a live view that just appeared and needs the current page. */
  ack(seq?: number): void {
    if (seq === undefined) {
      if (this.lastFrame) this.onFrame(this.lastFrame);
      return;
    }
    this.send({ type: 'ack', seq });
  }

  input(message: BrowserInput): void {
    this.send(message);
  }

  close(): void {
    this.socket?.close();
    this.socket = null;
    this.lastFrame = null;
  }

  private send(message: object): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }
}
