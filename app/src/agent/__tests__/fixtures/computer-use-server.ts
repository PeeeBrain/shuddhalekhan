import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { cuaTools } from '../../../shared/computer-use';

type RpcMessage = { id?: number; method: string; params: { name: string; protocolVersion: string; arguments?: Record<string, unknown> } };
const executable = process.argv[1];
const home = process.env.CUA_DRIVER_RS_HOME;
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
    const allowed = JSON.parse(readFileSync(process.env.CUA_DRIVER_MANAGED_POLICY_FILE!, 'utf8')).allow.tools;
    const tools = Object.values(cuaTools).filter(name => allowed.includes(name)).map(name => ({ name }));
    if (executable.endsWith('-drift')) tools.pop();
    send({ tools: tools.map(({ name }) => ({ name, inputSchema: { type: 'object' } })) });
  } else if (method === 'tools/call') {
    appendFileSync(executable + '.calls', params.name + '\n');
    if (params.name === 'launch_app') {
      const allowed = JSON.parse(readFileSync(process.env.CUA_DRIVER_MANAGED_POLICY_FILE!, 'utf8')).allow.tools;
      if (!allowed.includes(params.name)) return send({ isError: true, content: [] });
      output(params.arguments);
    } else if (params.name === 'clipboard_read') {
      send({ content: [{ type: 'text', text: 'Clipboard read succeeded.' }],
        structuredContent: { text: params.arguments?.include_text ? 'Copied text' : null } });
    } else if (params.name === 'get_window_state') {
      if (params.arguments?.include_screenshot !== false || params.arguments.tree_format !== 'elements') return output({});
      const snapshot_id = 's' + String(++snapshot).padStart(8, '0');
      const elements = Array.from({ length: 10 }, (_, index) => ({
        role: 'button', label: 'Open', value: 'a'.repeat(18000), element_token: snapshot_id + ':' + index,
      }));
      send({ content: [{ type: 'text', text: 'unstable text' }], structuredContent: { snapshot_id, elements: [
        { role: 'button', label: 'Save' },
        { role: 'text', label: 'private', is_password: true, element_token: snapshot_id + ':88' },
        { role: 'text', label: 'private', in_web_content: true, element_token: snapshot_id + ':89' },
        ...elements,
      ] } });
    } else if (params.name === 'click') {
      output(params.arguments);
    } else if (params.name === 'list_windows') {
      if (executable.endsWith('-many')) return send({ content: [], structuredContent: { windows: [
        { app_name: 'editor', pid: 4, window_id: 1, title: 'x'.repeat(70000) },
        { app_name: 'kwrite', pid: 5, window_id: 2 },
      ] } });
      if (executable.endsWith('cua-driver')) return send({ content: [], structuredContent: { windows: [] } });
      if (executable.endsWith('-crash')) process.exit(1);
      if (executable.endsWith('-late')) return void input.once('close', () => output({ window: 'late text' }));
      waiting = setInterval(() => undefined, 60_000);
    } else {
      output({ home, privateMode: process.env.DO_NOT_TRACK === '1' && process.env.CUA_HOME === home
        && process.env.CUA_DRIVER_RS_TELEMETRY_ENABLED === 'false' && process.env.CUA_TELEMETRY_ENABLED === 'false'
        && process.env.CUA_DRIVER_RS_UPDATE_CHECK === 'false' && process.env.CUA_DRIVER_DISABLE_RUN_SCRIPT === '1', pid: process.pid, secretInherited: 'NATIVE_FIXTURE_KEY' in process.env });
    }
  } else if (method === 'notifications/cancelled') {
    appendFileSync(executable + '.calls', 'cancelled\n');
    clearInterval(waiting);
  }
});
