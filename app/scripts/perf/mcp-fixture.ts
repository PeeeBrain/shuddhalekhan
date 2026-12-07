// A connector shaped like the real ones users add: 30 tools with descriptions and argument schemas, one of which
// (lookup_order) returns a few KB of JSON. agent.ts serves it over stdio (this file run directly) and over HTTP.
import { createInterface } from 'node:readline';

const ENTITIES = ['issue', 'pull_request', 'order', 'invoice', 'customer', 'ticket', 'event', 'document', 'message', 'file'];
const VERBS = ['search', 'get', 'update'];

export const FIXTURE_TOOLS = VERBS.flatMap((verb) => ENTITIES.map((entity) => ({
  name: entity === 'order' && verb === 'get' ? 'lookup_order' : `${verb}_${entity}`,
  description: `${verb[0].toUpperCase()}${verb.slice(1)} ${entity.replace('_', ' ')} records in the connected workspace. `
    + 'Returns matching records with their identifiers, owners, status and timestamps. Use filters to narrow results.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: `The ${entity} identifier.` },
      query: { type: 'string', description: 'Free-text search across titles and bodies.' },
      status: { type: 'string', enum: ['open', 'closed', 'pending', 'archived'], description: 'Only records in this state.' },
      limit: { type: 'number', description: 'Maximum number of records to return.', minimum: 1, maximum: 100 },
    },
    required: verb === 'search' ? ['query'] : ['id'],
  },
})));

const ORDER = JSON.stringify({
  id: '42', status: 'shipped', customer: { name: 'Asha Kulkarni', email: 'asha@example.com' },
  items: Array.from({ length: 12 }, (_, i) => ({ sku: `SKU-${1000 + i}`, name: `Item ${i + 1}`, quantity: 1 + (i % 3), price: 499 + i * 10 })),
  history: Array.from({ length: 8 }, (_, i) => ({ at: `2026-11-${10 + i}T09:00:00Z`, status: ['placed', 'packed', 'shipped'][i % 3] })),
});

/** One MCP JSON-RPC request in, its response out (null for notifications). */
export function handleMcp(message: { id?: number | string; method?: string; params?: { name?: string } }) {
  if (message.id === undefined) return null;
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: message.id, result });
  switch (message.method) {
    case 'initialize':
      return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'perf-fixture', version: '1.0.0' } });
    case 'tools/list':
      return reply({ tools: FIXTURE_TOOLS });
    case 'tools/call':
      return reply({ content: [{ type: 'text', text: message.params?.name === 'lookup_order' ? ORDER : '[]' }] });
    default:
      return { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } };
  }
}

if (import.meta.main) {
  createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
    if (!line.trim()) return;
    const response = handleMcp(JSON.parse(line));
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  });
}
