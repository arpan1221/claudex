import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { context, send, inbox, peek, peers } from '../scripts/bridge.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'claudex-test-'));
const withHome = (fn) => { const home = tmp(); try { fn(home); } finally { rmSync(home, { recursive: true, force: true }); } };

test('a message from claude is delivered to codex exactly once', () => withHome((home) => {
  const claude = context({ home, peer: 'claude', room: 'r' });
  const codex = context({ home, peer: 'codex', room: 'r' });
  send(claude, { body: 'hello codex' });
  const first = inbox(codex);
  assert.equal(first.length, 1);
  assert.equal(first[0].from, 'claude');
  assert.equal(first[0].body, 'hello codex');
  assert.deepEqual(inbox(codex), []); // reading marked it seen
}));

test('you never receive your own broadcast', () => withHome((home) => {
  const claude = context({ home, peer: 'claude', room: 'r' });
  send(claude, { body: 'note to self' });
  assert.deepEqual(inbox(claude), []);
}));

test('a directed message reaches only its recipient', () => withHome((home) => {
  const claude = context({ home, peer: 'claude', room: 'r' });
  const codex = context({ home, peer: 'codex', room: 'r' });
  const other = context({ home, peer: 'gemini', room: 'r' });
  send(claude, { to: 'codex', body: 'for codex only' });
  assert.deepEqual(inbox(other), []);
  const got = inbox(codex);
  assert.equal(got.length, 1);
  assert.equal(got[0].body, 'for codex only');
}));

test('rooms are isolated', () => withHome((home) => {
  const alpha = context({ home, peer: 'claude', room: 'alpha' });
  const beta = context({ home, peer: 'codex', room: 'beta' });
  send(alpha, { body: 'in alpha' });
  assert.deepEqual(inbox(beta), []);
}));

test('peek does not mark messages seen', () => withHome((home) => {
  const claude = context({ home, peer: 'claude', room: 'r' });
  const codex = context({ home, peer: 'codex', room: 'r' });
  send(claude, { body: 'peekable' });
  assert.equal(peek(codex).length, 1);
  assert.equal(inbox(codex).length, 1); // still unread after peek
}));

test('peers lists distinct senders including yourself', () => withHome((home) => {
  const claude = context({ home, peer: 'claude', room: 'r' });
  const codex = context({ home, peer: 'codex', room: 'r' });
  send(claude, { body: 'a' });
  send(codex, { body: 'b' });
  const names = peers(claude).map((p) => p.peer).sort();
  assert.deepEqual(names, ['claude', 'codex']);
  assert.equal(peers(claude).find((p) => p.peer === 'claude').you, true);
}));
