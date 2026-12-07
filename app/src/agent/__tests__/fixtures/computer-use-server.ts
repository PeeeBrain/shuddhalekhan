import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { COMPUTER_USE_TOOLS } from '../../../shared/computer-use';

type RpcMessage = { id?: number; method: string; params: { name: string; protocolVersion: string; arguments?: Record<string, unknown> } };
const executable = process.argv[1];
const home = process.env.AGENT_DESKTOP_HOME;
const input = createInterface({ input: process.stdin });
let snapshot = 0;
let waiting: ReturnType<typeof setInterval> | undefined;

input.on('line', line => {
  const { id, method, params }: RpcMessage = JSON.parse(line);
  function send(result: unknown) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  }
  function output(data: unknown) {
    send({ content: [{ type: 'text', text: JSON.stringify({ command: params.name, data, ok: true }) }] });
  }
  if (method === 'initialize') {
    send({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } });
  } else if (method === 'tools/list') {
    const tools = executable.endsWith('-drift') ? COMPUTER_USE_TOOLS.slice(1) : COMPUTER_USE_TOOLS;
    send({ tools: tools.map(({ name }) => ({ name, inputSchema: { type: 'object' } })) });
  } else if (method === 'tools/call') {
    appendFileSync(executable + '.calls', params.name + '\n');
    if (params.name === 'desktop_snapshot' && (params.arguments?.max_depth !== 12 || params.arguments.compact !== true)) {
      send({ content: [{ type: 'text', text: JSON.stringify({ command: params.name, error: { code: 'UNEXPECTED_DEPTH' }, ok: false }) }] });
    } else if (params.name === 'desktop_snapshot') {
      const id = `snap${++snapshot}`;
      output({ snapshot_id: id, tree: { ref_id: `@${id}:e1`, role: 'window', name: 'Fixture', native_id: { kind: 'ax_identifier', value: 'MainWindow' }, children: [
        { ref_id: `@${id}:e10`, role: 'menu', name: 'File', states: ['hidden'], children: [{ role: 'menuitem', name: 'Rename', states: ['hidden'] }] },
        { role: 'menu', name: 'Edit', states: ['offscreen'], children: [{ role: 'menuitem', name: 'Undo', states: ['offscreen'] }] },
        { role: 'cell', name: 'far-down.txt', states: ['hidden'] },
        { ref_id: `@${id}:e2`, role: 'textfield', value: `See @${id}:e10 here`, placeholder: 'First name', native_id: { kind: 'automation_id', value: 'FirstName' } },
        { ref_id: `@${id}:e3`, role: 'document', value: '\u0001'.repeat(70_000) },
        { ref_id: `@${id}:e4`, role: 'textfield', description: 'd'.repeat(70_000) },
        { ref_id: `@${id}:e5`, role: 'button', name: 'OK' },
        { ref_id: `@${id}:e9`, role: 'checkbox', name: 'Remember me', states: ['offscreen'] },
        { ref_id: `@${id}:e11`, role: 'button', name: 'Below', states: ['hidden', 'offscreen'] },
        ...[1, 2, 3].map(row => ({ ref_id: `@${id}:e${5 + row}`, role: 'row', name: `row ${row}`, value: 'r'.repeat(20_000) })),
      ] } });
    } else if (params.name === 'desktop_list_windows') {
      send({ content: [{ type: 'text', text: 'agent-desktop panicked' }] });
    } else if (params.name === 'desktop_wait') {
      if (executable.endsWith('-crash')) process.exit(1);
      if (executable.endsWith('-late')) return void input.once('close', () => output({ window: 'late text' }));
      waiting = setInterval(() => undefined, 60_000);
    } else {
      output({ home, pid: process.pid, secretInherited: 'NATIVE_FIXTURE_KEY' in process.env });
    }
  } else if (method === 'notifications/cancelled') {
    appendFileSync(executable + '.calls', 'cancelled\n');
    clearInterval(waiting);
  }
});
