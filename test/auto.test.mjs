import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { context, send, inbox, pending, unannounced, markAnnounced } from '../scripts/bridge.mjs';
import { respondOnce, buildPrompt, agyArgs, WATCHER } from '../scripts/respond.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'claudex-auto-'));
const withHome = async (fn) => { const home = tmp(); try { await fn(home); } finally { rmSync(home, { recursive: true, force: true }); } };

test('pending lists unread messages without consuming them; presence is excluded', () => withHome((home) => {
  const claude = context({ home, peer: 'claude', room: 'r' });
  const agy = context({ home, peer: 'antigravity', room: 'r' });
  send(agy, { to: 'claude', body: 'question' });
  send(agy, { body: 'joined', kind: 'presence' });
  assert.deepEqual(pending(claude).map((m) => m.body), ['question']);
  assert.deepEqual(pending(claude).map((m) => m.body), ['question'], 'still unread after pending()');
  assert.equal(inbox(claude).length, 2, 'inbox still delivers both, presence included');
  assert.deepEqual(pending(claude), [], 'nothing pending once read');
}));

test('pending ignores my own messages and messages for other peers', () => withHome((home) => {
  const claude = context({ home, peer: 'claude', room: 'r' });
  const codex = context({ home, peer: 'codex', room: 'r' });
  send(claude, { body: 'mine' });
  send(codex, { to: 'antigravity', body: 'not for claude' });
  assert.deepEqual(pending(claude), []);
}));

test('announce-once: a watcher sees a message once, others are independent, reading is untouched', () => withHome((home) => {
  const claude = context({ home, peer: 'claude', room: 'r' });
  const agy = context({ home, peer: 'antigravity', room: 'r' });
  const { id } = send(agy, { to: 'claude', body: 'ping' });
  assert.equal(unannounced(claude, 'stop').length, 1);
  markAnnounced(claude, 'stop', [id]);
  assert.deepEqual(unannounced(claude, 'stop'), [], 'announced once');
  assert.equal(unannounced(claude, 'wake').length, 1, 'another watcher is independent');
  assert.equal(pending(claude).length, 1, 'announcing never marks it read');
}));

test('respondOnce hands a batch to the runner exactly once', () => withHome(async (home) => {
  const agy = context({ home, peer: 'antigravity', room: 'r' });
  const claude = context({ home, peer: 'claude', room: 'r' });
  send(claude, { to: 'antigravity', body: 'one' });
  send(claude, { to: 'antigravity', body: 'two' });
  const calls = [];
  const runner = async (prompt, msgs) => { calls.push({ prompt, n: msgs.length }); };
  assert.equal(await respondOnce(agy, runner), 2);
  assert.equal(await respondOnce(agy, runner), 0, 'no second turn for the same messages');
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /2 new message\(s\).*from: claude/);
  assert.doesNotMatch(calls[0].prompt, /one|two/, 'bodies are read via bridge_inbox, never pasted into the prompt');
  send(claude, { to: 'antigravity', body: 'three' });
  assert.equal(await respondOnce(agy, runner), 1, 'a new message triggers a new turn');
}));

test('respondOnce marks before running, so a throwing runner cannot loop', () => withHome(async (home) => {
  const agy = context({ home, peer: 'antigravity', room: 'r' });
  send(context({ home, peer: 'claude', room: 'r' }), { to: 'antigravity', body: 'x' });
  await assert.rejects(respondOnce(agy, async () => { throw new Error('boom'); }));
  assert.deepEqual(unannounced(agy, WATCHER), []);
}));

test('agyArgs runs one headless turn allowed only the claudex tools', () => {
  const a = agyArgs('hi');
  assert.deepEqual(a.slice(0, 2), ['-p', 'hi']);
  assert.deepEqual(JSON.parse(a[a.indexOf('--settings') + 1]), { permissions: { allow: ['mcp(claudex/*)'] } });
  assert.ok(!a.includes('--dangerously-skip-permissions'));
});

test('buildPrompt names every sender once', () => {
  assert.match(buildPrompt([{ from: 'claude' }, { from: 'codex' }, { from: 'claude' }]), /from: claude, codex\./);
});

// ── Claude-side hooks (autoinbox.mjs) ────────────────────────────────────────
import { gate, wake, takeNew, GROUP } from '../scripts/autoinbox.mjs';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const AUTO = fileURLToPath(new URL('../scripts/autoinbox.mjs', import.meta.url));

test('gate blocks once per new message, then lets Claude stop', () => withHome((home) => {
  const claude = context({ home, peer: 'claude', room: 'r' });
  assert.equal(gate(claude), null, 'nothing waiting: stop allowed');
  send(context({ home, peer: 'cli', room: 'r' }), { to: 'claude', body: 'status?' });
  const out = gate(claude);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /1 new message\(s\) from cli/);
  assert.doesNotMatch(out.reason, /status\?/, 'body is not pasted into the reason');
  assert.equal(gate(claude), null, 'same message never blocks twice (no stop loop)');
  assert.equal(pending(claude).length, 1, 'still unread: Claude reads it with bridge_inbox');
}));

test('gate and wake share claims: one message fires exactly one of them', () => withHome(async (home) => {
  const claude = context({ home, peer: 'claude', room: 'r' });
  send(context({ home, peer: 'codex', room: 'r' }), { to: 'claude', body: 'x' });
  assert.ok(gate(claude));
  const text = await wake(claude, { seconds: 0.2, everyMs: 20 });
  assert.equal(text, null, 'wake does not re-announce what the gate took');
  assert.deepEqual(takeNew(claude), []);
}));

test('wake returns as soon as a message arrives, and a newer waiter supersedes an older one', () => withHome(async (home) => {
  const claude = context({ home, peer: 'claude', room: 'r' });
  const agy = context({ home, peer: 'antigravity', room: 'r' });
  let polls = 0;
  const sleep = async () => { if (++polls === 2) send(agy, { to: 'claude', body: 'hi' }); };
  const text = await wake(claude, { seconds: 5, sleep });
  assert.match(text, /from antigravity/);
  const older = wake(claude, { seconds: 5, everyMs: 20 });
  await new Promise((r) => setTimeout(r, 50));
  const newer = wake(claude, { seconds: 0.3, everyMs: 20 });
  assert.equal(await older, null, 'older waiter quits once replaced');
  assert.equal(await newer, null, 'newer waiter times out quietly with no mail');
}));

test('script: gate prints block JSON; CLAUDEX_AUTO=0 disables it', () => withHome((home) => {
  send(context({ home, peer: 'cli', room: 'default' }), { to: 'claude', body: 'ping' });
  const env = { ...process.env, CLAUDEX_HOME: home, CLAUDEX_PEER: 'claude', CLAUDEX_ROOM: 'default' };
  const off = spawnSync(process.execPath, [AUTO, 'gate'], { input: '{}', env: { ...env, CLAUDEX_AUTO: '0' } });
  assert.equal(off.status, 0);
  assert.equal(off.stdout.toString(), '');
  const on = spawnSync(process.execPath, [AUTO, 'gate'], { input: '{"hook_event_name":"Stop","stop_hook_active":false}', env });
  assert.equal(on.status, 0);
  assert.equal(JSON.parse(on.stdout.toString()).decision, 'block');
  const again = spawnSync(process.execPath, [AUTO, 'gate'], { input: '{"stop_hook_active":true}', env });
  assert.equal(again.stdout.toString(), '', 'second Stop is allowed');
}));

test('script: wake exits 2 with the notice on stderr when mail arrives', () => withHome(async (home) => {
  const env = { ...process.env, CLAUDEX_HOME: home, CLAUDEX_PEER: 'claude', CLAUDEX_ROOM: 'default', CLAUDEX_WAKE_SECONDS: '20' };
  const child = spawn(process.execPath, [AUTO, 'wake'], { env });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  const done = new Promise((r) => child.on('exit', r));
  setTimeout(() => send(context({ home, peer: 'antigravity', room: 'default' }), { to: 'claude', body: 'wake up' }), 300);
  assert.equal(await done, 2);
  assert.match(err, /1 new message\(s\) from antigravity/);
  void GROUP;
}));

test('race: two watchers that both saw a message before claiming it — only one wins', () => withHome((home) => {
  const claude = context({ home, peer: 'claude', room: 'r' });
  send(context({ home, peer: 'codex', room: 'r' }), { to: 'claude', body: 'x' });
  const seenByGate = unannounced(claude, GROUP).map((m) => m.id);
  const seenByWake = unannounced(claude, GROUP).map((m) => m.id);
  assert.deepEqual(seenByGate, seenByWake, 'both saw the same unclaimed message');
  const wonByGate = markAnnounced(claude, GROUP, seenByGate);
  const wonByWake = markAnnounced(claude, GROUP, seenByWake);
  assert.equal(wonByGate.length + wonByWake.length, 1, 'exactly one watcher acts on it');
}));
