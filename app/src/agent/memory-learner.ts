import type { AgentRunContext } from '../shared/agent-context';
import type { AppConfig } from '../types/ipc';
import type { ElectronToSidecarMessage, SidecarEvent } from './protocol';
import { learnAgentMemory } from './memory';
import { AgentMemoryCommitter } from './memory-committer';
import { logSidecar } from './protocol';

/** Memory as commands read it, moved on only by what learning saves. A change in Settings starts another one. */
interface MemoryLine { memory: NonNullable<AgentRunContext['memory']> }

/**
 * Learns from commands after their answers are shown, one at a time. Each learning reads the memory the one before it
 * saved, so a quick reply corrects a fact instead of adding a conflicting one. A learning keeps to the memory its
 * command read: once the user edits or clears memory, main refuses every save still queued from before that.
 */
export class AgentMemoryLearner {
  private line: MemoryLine | null = null;
  /** The line of the save main is answering. */
  private saving: MemoryLine | null = null;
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

  /** Call with the memory each command starts from. */
  use(memory: MemoryLine['memory']): void {
    if (this.line?.memory.revision !== memory.revision) this.line = { memory };
  }

  learn({ agentRunId, transcript, config, storedApiKey, onNote }: {
    agentRunId: string; transcript: string; config: AppConfig; storedApiKey?: string; onNote: (note: string) => void;
  }): void {
    const learning = { agentRunId, controller: new AbortController() };
    const { signal } = learning.controller;
    const { line } = this;
    this.learnings.add(learning);
    this.settled = this.settled.then(async () => {
      if (signal.aborted || !line) return;
      const note = await learnAgentMemory({
        agentRunId, transcript, config, memory: line.memory, storedApiKey, signal,
        callbacks: {
          commitMemory: (revision, updates) => {
            this.saving = line;
            return this.committer.request(agentRunId, revision, updates, signal);
          },
          onAudit: (eventType, payload) => this.audit(agentRunId, eventType, payload),
          onMemoryStatus: status => this.send({ type: 'memory:status', agentRunId, status }),
        },
      });
      if (note && !signal.aborted) onNote(note);
    }).catch((error: unknown) => logSidecar('memory learning failed', error))
      .finally(() => { this.learnings.delete(learning); });
  }

  accept(message: Extract<ElectronToSidecarMessage, { type: 'memory:commit-result' }>): void {
    if (message.memory && this.saving) this.saving.memory = message.memory;
    this.committer.accept(message);
  }

  /** Ends learning, except from the conversation being continued. One that has not begun never asks the model. */
  stop(exceptRunId?: string): void {
    for (const learning of this.learnings) if (learning.agentRunId !== exceptRunId) learning.controller.abort();
  }
}
