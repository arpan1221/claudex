#!/usr/bin/env node
// claudex CLI — watch the bridge, post to it, and print the config each tool needs.
// Runs as the peer "cli" by default (override with CLAUDEX_PEER).
import { context, send, inbox, peek, peers, whoami } from '../scripts/bridge.mjs';
import { respondOnce, commandRunner, agyArgs } from '../scripts/respond.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [cmd, ...rest] = process.argv.slice(2);
const ctx = context({ peer: process.env.CLAUDEX_PEER || 'cli' });

const out = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2));
const line = (m) => `[${m.at}] ${m.from} → ${m.to}${m.kind !== 'message' ? ` (${m.kind})` : ''}: ${m.body}`;

switch (cmd) {
  case 'whoami':
    out(whoami(ctx));
    break;
  case 'peers':
    for (const p of peers(ctx)) out(`${p.you ? '* ' : '  '}${p.peer}  (last seen ${p.lastSeen})`);
    break;
  case 'peek':
    for (const m of peek(ctx, { limit: Number(rest[0]) || 20 })) out(line(m));
    break;
  case 'read': {
    const msgs = inbox(ctx);
    if (!msgs.length) out('(no new messages)');
    for (const m of msgs) out(line(m));
    break;
  }
  case 'send': {
    const body = rest.join(' ').trim();
    if (!body) { out('usage: claudex send <message>'); process.exit(1); }
    out(`sent ${send(ctx, { body }).id}`);
    break;
  }
  case 'watch': {
    const seen = new Set(peek(ctx, { limit: 200 }).map((m) => m.id)); // seed: don't dump history
    out(`watching room "${ctx.room}" as "${ctx.peer}" (Ctrl-C to stop)…`);
    setInterval(() => {
      for (const m of peek(ctx, { limit: 200 })) if (!seen.has(m.id)) { seen.add(m.id); out(line(m)); }
    }, 1000);
    break;
  }
  case 'respond': {
    // claudex respond --peer antigravity --agy
    // claudex respond --peer codex -- codex exec "{prompt}"
    const dash = rest.indexOf('--');
    const opts = dash === -1 ? rest : rest.slice(0, dash);
    const cmdv = dash === -1 ? [] : rest.slice(dash + 1);
    const flag = (name) => { const i = opts.indexOf(name); return i === -1 ? null : (opts[i + 1] ?? ''); };
    const peer = flag('--peer');
    const every = Math.max(1, Number(flag('--every')) || 3) * 1000;
    if (!peer || (!opts.includes('--agy') && !cmdv.length)) {
      out('usage: claudex respond --peer <name> (--agy | -- <command> [args… with {prompt}]) [--every <seconds>]');
      process.exit(1);
    }
    const me = context({ peer });
    const runner = opts.includes('--agy')
      ? commandRunner(flag('--agy-bin') || 'agy', agyArgs('{prompt}'))
      : commandRunner(cmdv[0], cmdv.slice(1));
    out(`responding for "${me.peer}" in room "${me.room}" every ${every / 1000}s (Ctrl-C to stop)…`);
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try { const n = await respondOnce(me, runner); if (n) out(`[respond] handled ${n} message(s)`); }
      catch (e) { out(`[respond] error: ${e.message}`); }
      finally { busy = false; }
    };
    tick();
    setInterval(tick, every);
    break;
  }
  case 'init': {
    const mcp = join(root, 'scripts', 'mcp.mjs');
    out('# Claude Code — load the plugin from the repo root:');
    out(`claude --plugin-dir ${root}`);
    out('');
    out('# Codex — add this to ~/.codex/config.toml:');
    out('[mcp_servers.claudex]');
    out('command = "node"');
    out(`args = ["${mcp}"]`);
    out('env = { CLAUDEX_PEER = "codex" }');
    break;
  }
  default:
    out('claudex — a local bridge between Claude Code and Codex');
    out('usage: claudex <whoami | peers | peek [n] | read | send <msg> | watch | respond … | init>');
}
