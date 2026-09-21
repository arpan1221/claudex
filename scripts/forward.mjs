// Claude Code hook: drop a lightweight presence note into the claudex bridge so a paired
// Codex session can see it. Never blocks, never injects context back into Claude, and fails
// open silently when anything is missing. No prompt content, source files, or tool output.
import { context, send } from './bridge.mjs';
import { normalizeHook } from './normalize.mjs';

try {
  let raw = '';
  for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 1024 * 1024) process.exit(0); }
  const note = normalizeHook(JSON.parse(raw));
  if (note) send(context({ peer: process.env.CLAUDEX_PEER || 'claude' }), { to: 'all', kind: 'presence', body: note });
} catch {}
process.exit(0);
