import type { AgentRunContext } from '../shared/agent-context';
import type { AppConfig } from '../types/ipc';
import type { ElectronToSidecarMessage, SidecarEvent } from './protocol';
import { learnAgentMemory } from './memory';
import { AgentMemoryCommitter } from './memory-committer';
import { logSidecar } from './protocol';

/**
 * Learns from commands after their answers are shown, one at a time. Each learning reads the memory the one before it
 * saved, so a quick reply corrects a fact instead of adding a conflicting one.
 */
export class AgentMemoryLearner {
  /** The newest memory main sent: with a command, or after a save. An edit in Settings is caught by main, which refuses the save. */
  memory: AgentRunContext['memory'] = null;
  /** Resolves once every learning queued so far has ended. */
  settled: Promise<void> = Promise.resolve();
  private readonly learnings = new Set<{ agentRunId: string; controller: AbortController }>();
  private readonly committer: AgentMemoryCommitter;

  constructor(
    private readonly send: (event: SidecarEvent) => void,
    private readonly audit: (agentRunId: string, eventType: string, payload?: Record<string, unknown>) => void,
  ) {
    this.committer = new AgentMemoryCommitter(send);
  }

  learn({ agentRunId, transcript, config, storedApiKey, onNote }: {
    agentRunId: string; transcript: string; config: AppConfig; storedApiKey?: string; onNote: (note: string) => void;
  }): void {
    const learning = { agentRunId, controller: new AbortController() };
    const { signal } = learning.controller;
    this.learnings.add(learning);
    this.settled = this.settled.then(async () => {
      if (signal.aborted || !this.memory) return;
      const note = await learnAgentMemory({
        agentRunId, transcript, config, memory: this.memory, storedApiKey, signal,
        callbacks: {
          commitMemory: (revision, updates) => this.committer.request(agentRunId, revision, updates, signal),
          onAudit: (eventType, payload) => this.audit(agentRunId, eventType, payload),
          onMemoryStatus: status => this.send({ type: 'memory:status', agentRunId, status }),
        },
      });
      if (note && !signal.aborted) onNote(note);
    }).catch((error: unknown) => logSidecar('memory learning failed', error))
      .finally(() => { this.learnings.delete(learning); });
  }

  accept(message: Extract<ElectronToSidecarMessage, { type: 'memory:commit-result' }>): void {
    if (message.memory) this.memory = message.memory;
    this.committer.accept(message);
  }

  /** Ends learning, except from the conversation being continued. One that has not begun never asks the model. */
  stop(exceptRunId?: string): void {
    for (const learning of this.learnings) if (learning.agentRunId !== exceptRunId) learning.controller.abort();
  }
}
