import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSkillTools, LOAD_SKILL_TOOL, READ_SKILL_RESOURCE_TOOL } from '../skills';

describe('skill tools', () => {
  it('logs each call for History, but never a skill name the model made up', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-'));
    try {
      mkdirSync(join(directory, 'crm'));
      writeFileSync(join(directory, 'crm', 'SKILL.md'), '---\nname: crm\ndescription: crm workflow\n---\n\nDo the crm thing.\n');
      const audits: Array<[string, Record<string, unknown> | undefined]> = [];
      const { tools } = createSkillTools(directory, [], new AbortController().signal, (type, payload) => audits.push([type, payload]));
      const call = (name: string, input: unknown, toolCallId: string) =>
        tools[name]!.execute!(input, { toolCallId, messages: [], abortSignal: new AbortController().signal, context: {} });

      await call(LOAD_SKILL_TOOL, { name: 'Account number 4417 from the page' }, 'made-up');
      await call(LOAD_SKILL_TOOL, { name: 'crm' }, 'load');
      await call(READ_SKILL_RESOURCE_TOOL, { name: 'crm', path: 'missing.md' }, 'read');

      expect(audits).toEqual([
        ['skill_loaded', { modelToolName: LOAD_SKILL_TOOL, toolCallId: 'made-up', isError: true, error: { message: 'This skill is unavailable or disabled.' } }],
        ['skill_loaded', { name: 'crm', modelToolName: LOAD_SKILL_TOOL, toolCallId: 'load' }],
        ['skill_resource_read', expect.objectContaining({ name: 'crm', path: 'missing.md', toolCallId: 'read', isError: true })],
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
