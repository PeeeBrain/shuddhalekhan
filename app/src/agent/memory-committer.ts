import { randomUUID } from 'node:crypto';
import type { AgentMemoryCommitResult, AgentMemoryUpdate } from '../shared/agent-context';
import type { ElectronToSidecarMessage, SidecarEvent } from './protocol';

export class AgentMemoryCommitter {
  private readonly pending = new Map<string, { agentRunId: string; revision: string; finish: (result: AgentMemoryCommitResult) => void }>();
  /**
   * Each save moves the memory revision. A learning that began before a save still names the revision it started from,
   * so its proposal is sent against the newest revision this sidecar has saved.
   */
  private readonly successors = new Map<string, string>();

  constructor(private readonly send: (event: SidecarEvent) => void) {}

  request(agentRunId: string, revision: string, updates: AgentMemoryUpdate[], signal: AbortSignal): Promise<AgentMemoryCommitResult> {
    if (signal.aborted) return Promise.resolve({ saved: false, message: 'The agent run was interrupted.' });
    const named = this.newest(revision);
    return new Promise(resolve => {
      const requestId = randomUUID();
      const finish = (result: AgentMemoryCommitResult) => {
        if (!this.pending.delete(requestId)) return;
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        resolve(result);
      };
      const abort = () => finish({ saved: false, message: 'The agent run was interrupted.' });
      const timeout = setTimeout(() => finish({ saved: false, message: 'Memory save was not acknowledged.' }), 3000);
      this.pending.set(requestId, { agentRunId, revision: named, finish });
      signal.addEventListener('abort', abort, { once: true });
      try { this.send({ type: 'memory:propose', agentRunId, requestId, revision: named, updates }); }
      catch { finish({ saved: false, message: 'Memory save could not be requested.' }); }
    });
  }

  accept(message: Extract<ElectronToSidecarMessage, { type: 'memory:commit-result' }>): void {
    const pending = this.pending.get(message.requestId);
    if (pending?.agentRunId !== message.agentRunId) return;
    if (message.revision !== undefined && message.revision !== pending.revision) this.successors.set(pending.revision, message.revision);
    pending.finish(message.result);
  }

  /** Bounded by the map's size, so a revision that comes back after an edit cannot loop; a stale name then fails safely in main. */
  private newest(revision: string): string {
    let current = revision;
    for (let steps = this.successors.size; steps > 0 && this.successors.has(current); steps--) current = this.successors.get(current)!;
    return current;
  }
}
