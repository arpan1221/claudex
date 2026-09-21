// claudex MCP server (stdio JSON-RPC). Register it in both Claude Code and Codex; each side
// identifies via CLAUDEX_PEER. All state is local files — this process opens no sockets.
import { createInterface } from 'node:readline';
import { context, send, inbox, peek, peers, whoami, APP, VERSION } from './bridge.mjs';

const ctx = context();

const tools = [
  ['bridge_whoami',
    'Show your bridge identity: which peer you are (claude or codex), the shared room, and where messages are stored.',
    {}, []],
  ['bridge_send',
    'Send a message to the other agent across the bridge. Defaults to broadcasting to everyone in the room.',
    { body: { type: 'string', description: 'The message text to send.' },
      to: { type: 'string', description: "Recipient peer name (e.g. 'codex' or 'claude'). Omit to broadcast to all." } },
    ['body']],
  ['bridge_inbox',
    'Read new messages addressed to you (or broadcast) that you have not seen yet. Reading marks them as seen.',
    {}, []],
  ['bridge_peek',
    'View the most recent messages in the room without marking anything as seen.',
    { limit: { type: 'number', description: 'How many recent messages to return (default 20, max 200).' } },
    []],
  ['bridge_peers',
    'List the peers that have posted in this room and when each was last seen.',
    {}, []],
].map(([name, description, properties, required]) => ({
  name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
}));

function handle(name, args = {}) {
  switch (name) {
    case 'bridge_whoami': return whoami(ctx);
    case 'bridge_send':
      if (!args.body || !args.body.toString().trim()) throw new Error('body is required.');
      return send(ctx, { to: args.to, body: args.body });
    case 'bridge_inbox': return { messages: inbox(ctx) };
    case 'bridge_peek': return { messages: peek(ctx, { limit: args.limit }) };
    case 'bridge_peers': return { peers: peers(ctx) };
    default: throw new Error('Unknown tool: ' + name);
  }
}

function reply(value) { process.stdout.write(JSON.stringify(value) + '\n'); }

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) {
  let request;
  try { request = JSON.parse(line); } catch { continue; }
  if (request.id === undefined || request.id === null) continue; // notifications carry no id
  try {
    if (request.method === 'initialize') {
      reply({ jsonrpc: '2.0', id: request.id, result: {
        protocolVersion: '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: APP, version: VERSION } } });
    } else if (request.method === 'tools/list') {
      reply({ jsonrpc: '2.0', id: request.id, result: { tools } });
    } else if (request.method === 'tools/call') {
      const result = handle(request.params?.name, request.params?.arguments);
      reply({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
    } else {
      reply({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } });
    }
  } catch (error) {
    reply({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: error.message } });
  }
}
