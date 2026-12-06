// claudex — a local, file-backed mailbox shared by a Claude Code session and a Codex session.
// No server and no network: every participant reads and writes the same directory on local
// disk, so two independently launched MCP processes can exchange durable messages.
import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, rmSync, openSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const APP = 'claudex';
export const VERSION = '0.2.0';
const DAY = 24 * 60 * 60 * 1000;

function stateHome() {
  if (process.env.CLAUDEX_HOME) return process.env.CLAUDEX_HOME;
  const base = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  return join(base, APP);
}

function clean(value, fallback, max) {
  const s = (value ?? '').toString().trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  return s.slice(0, max) || fallback;
}

// Resolve identity from explicit overrides (tests, CLI) or environment (MCP clients).
// Default room is the single shared channel; set CLAUDEX_ROOM to isolate a project.
export function context(overrides = {}) {
  const home = overrides.home || stateHome();
  const peer = clean(overrides.peer ?? process.env.CLAUDEX_PEER, 'peer', 32);
  const room = clean(overrides.room ?? process.env.CLAUDEX_ROOM, 'default', 64);
  const ttlMs = overrides.ttlMs ?? (Number(process.env.CLAUDEX_TTL_MS) || 7 * DAY);
  const dir = join(home, 'rooms', room);
  return { home, peer, room, ttlMs, dir };
}

function ensure(ctx) { mkdirSync(ctx.dir, { recursive: true }); return ctx.dir; }

function messageFiles(dir) {
  try { return readdirSync(dir).filter(n => n.startsWith('msg-') && n.endsWith('.json')); }
  catch { return []; }
}

function readJson(path, fallback) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

function writeAtomic(path, data) {
  const tmp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path); // atomic on the same filesystem
}

function prune(ctx) {
  const cutoff = Date.now() - ctx.ttlMs;
  for (const name of messageFiles(ctx.dir)) {
    const full = join(ctx.dir, name);
    const msg = readJson(full, null);
    if (!msg || (typeof msg.ts === 'number' && msg.ts < cutoff)) {
      try { rmSync(full); } catch {}
    }
  }
}

function allMessages(ctx) {
  return messageFiles(ctx.dir)
    .map(n => readJson(join(ctx.dir, n), null))
    .filter(m => m && typeof m.ts === 'number')
    .sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
}

function view(m) {
  return { id: m.id, from: m.from, to: m.to, kind: m.kind, at: m.iso, body: m.body };
}

// Post a message. `to: 'all'` (the default) broadcasts to everyone but the sender.
export function send(ctx, { to = 'all', body = '', kind = 'message' } = {}) {
  ensure(ctx);
  prune(ctx);
  const id = randomUUID();
  const ts = Date.now();
  const msg = {
    id, ts, iso: new Date(ts).toISOString(),
    room: ctx.room, from: ctx.peer,
    to: clean(to, 'all', 32),
    kind: clean(kind, 'message', 16),
    body: (body ?? '').toString().slice(0, 16000),
  };
  writeAtomic(join(ctx.dir, `msg-${ts}-${id}.json`), JSON.stringify(msg));
  return { id, ts, to: msg.to };
}

// Return unseen messages addressed to me (or broadcast), then advance my read cursor.
// Each peer owns its own `read-<peer>.json` cursor, so no two processes write the same file.
export function inbox(ctx) {
  ensure(ctx);
  prune(ctx);
  const cursorPath = join(ctx.dir, `read-${ctx.peer}.json`);
  const consumed = new Set(readJson(cursorPath, []) || []);
  const messages = allMessages(ctx);
  const mine = messages.filter(m =>
    m.from !== ctx.peer && (m.to === ctx.peer || m.to === 'all') && !consumed.has(m.id));
  // Keep only ids that still exist (bounds cursor growth), then add what we just delivered.
  const present = new Set(messages.map(m => m.id));
  const next = [...consumed].filter(id => present.has(id));
  for (const m of mine) next.push(m.id);
  writeAtomic(cursorPath, JSON.stringify(next));
  return mine.map(view);
}

// Unread messages for me (same filter as inbox) WITHOUT advancing the read cursor.
// `kinds` limits it to real messages by default: presence notes never need an answer.
export function pending(ctx, { kinds = ['message'] } = {}) {
  ensure(ctx);
  const consumed = new Set(readJson(join(ctx.dir, `read-${ctx.peer}.json`), []) || []);
  return allMessages(ctx)
    .filter(m => m.from !== ctx.peer && (m.to === ctx.peer || m.to === 'all') && !consumed.has(m.id)
      && (!kinds || kinds.includes(m.kind)))
    .map(view);
}

// "Announce once" bookkeeping for automation (hooks, responders). A watcher CLAIMS a pending
// message id by creating `claims-<peer>-<who>/<id>` with an exclusive create, which is atomic,
// so when several watchers race (a Stop gate and a background wake waiter, two responders) exactly
// one of them acts on each message. Claims are separate from the read cursor: claiming never marks
// a message read; the agent still reads it through bridge_inbox. `who` names the watcher group.
function claimDir(ctx, who) { return join(ctx.dir, `claims-${ctx.peer}-${clean(who, 'auto', 32)}`); }

// Pending messages nobody in this watcher group has claimed yet.
export function unannounced(ctx, who) {
  let done;
  try { done = new Set(readdirSync(claimDir(ctx, who))); } catch { done = new Set(); }
  return pending(ctx).filter(m => !done.has(m.id));
}

// Try to claim one id; true only for the single caller that created the claim.
export function claim(ctx, who, id) {
  const dir = claimDir(ctx, who);
  mkdirSync(dir, { recursive: true });
  try { closeSync(openSync(join(dir, clean(id, 'x', 64)), 'wx')); return true; }
  catch { return false; }
}

// Claim every id; return the ones THIS caller won. Drops claims for messages that no longer exist.
export function markAnnounced(ctx, who, ids) {
  ensure(ctx);
  const won = ids.filter(id => claim(ctx, who, id));
  const present = new Set(allMessages(ctx).map(m => m.id));
  try { for (const f of readdirSync(claimDir(ctx, who))) if (!present.has(f)) rmSync(join(claimDir(ctx, who), f), { force: true }); } catch {}
  return won;
}

// Recent messages, oldest-last, without touching any read cursor.
export function peek(ctx, { limit = 20 } = {}) {
  ensure(ctx);
  const n = Math.max(1, Math.min(200, Number(limit) || 20));
  return allMessages(ctx).slice(-n).map(view);
}

// Distinct senders seen in the room and when each last posted.
export function peers(ctx) {
  const seen = new Map();
  for (const m of allMessages(ctx)) {
    if (!seen.has(m.from) || seen.get(m.from) < m.ts) seen.set(m.from, m.ts);
  }
  return [...seen.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([peer, ts]) => ({ peer, lastSeen: new Date(ts).toISOString(), you: peer === ctx.peer }));
}

export function whoami(ctx) {
  return { peer: ctx.peer, room: ctx.room, home: ctx.home, dir: ctx.dir };
}
