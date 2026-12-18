/**
 * Memory promises at the Stop boundary: when the assistant's turn says "I'll
 * remember" and the same turn made no brain write, the Stop hook answers
 * Claude Code with decision "block" and a reason that tells the agent to
 * capture the note now under a dated inbox slug. Deterministic, zero LLM,
 * gated by the same memory.auto_writeback consent as the writeback lane, and
 * never blocks twice in a row (stop_hook_active).
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { runHook } from '../src/commands/hook.ts';
import { readHeartbeatTail } from '../src/core/context/hook-heartbeat.ts';

const ENV_KEYS = ['GBRAIN_HOME', 'GBRAIN_SOURCE', 'GBRAIN_HOOKS', 'GBRAIN_STOP_PUSH', 'DATABASE_URL', 'GBRAIN_DATABASE_URL'] as const;

let tmp: string;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'gb-promise-'));
  saved = {};
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  process.env.GBRAIN_HOME = tmp;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(tmp, { recursive: true, force: true });
});

const home = () => join(tmp, '.gbrain');
const corpus = () => join(home(), 'transcripts', 'corpus', 'sourced');

function writeConfig(writeback?: string): void {
  mkdirSync(home(), { recursive: true });
  writeFileSync(join(home(), 'config.json'), JSON.stringify({
    engine: 'pglite',
    database_path: join(tmp, 'pglite-data'),
    ...(writeback ? { memory: { auto_writeback: writeback } } : {}),
  }));
}

type Entry = Record<string, unknown>;
const user = (text: string): Entry => ({ type: 'user', message: { role: 'user', content: text } });
const say = (text: string): Entry => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const call = (id: string, name: string, input: unknown = {}): Entry =>
  ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id: string, isError = false): Entry =>
  ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: isError }] } });

function writeSession(entries: Entry[]): { path: string; root: string } {
  const root = join(tmp, 'projects-root');
  mkdirSync(join(root, 'app'), { recursive: true });
  const p = join(root, 'app', 'session.jsonl');
  writeFileSync(p, entries.map((e, i) => JSON.stringify({
    parentUuid: i === 0 ? null : `e-${i - 1}`, isSidechain: false, ...e,
    uuid: `e-${i}`, sessionId: 's-pr', timestamp: `2026-12-18T10:00:${String(i).padStart(2, '0')}.000Z`,
  })).join('\n') + '\n');
  return { path: p, root };
}

async function stop(t: { path: string; root: string }, extra: Record<string, unknown> = {}): Promise<{ code: number; out: string }> {
  let out = '';
  const code = await runHook(['stop'], {
    write: (s: string) => { out += s; },
    transcriptRoot: t.root,
    stdin: JSON.stringify({ session_id: 's-pr', transcript_path: t.path, ...extra }),
  });
  return { code, out };
}

async function promiseBeats() {
  return (await readHeartbeatTail(30)).filter((e) => e.event === 'promise-check');
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const ASK = 'Remember that acme-example customers also pay by bank card.';

describe('hook stop — memory promises', () => {
  test('a promise with no write blocks the stop and names the dated slug and capture', async () => {
    writeConfig('salient');
    const { code, out } = await stop(writeSession([user(ASK), say("Got it, I'll remember that.")]));
    expect(code).toBe(0);
    const decision = JSON.parse(out.trim());
    expect(decision.decision).toBe('block');
    expect(decision.reason).toContain(`inbox/${today()}-remember-that-acme-example-customers-also-pay-by`);
    expect(decision.reason).toContain('capture');
    const hb = await promiseBeats();
    expect(hb.at(-1)?.reason).toBe('promise_blocked');
    // Codes only: the heartbeat never carries the user's words.
    expect(JSON.stringify(hb)).not.toContain('acme-example');
  });

  test('a promise kept by an MCP capture in the same turn prints nothing', async () => {
    writeConfig('salient');
    const { code, out } = await stop(writeSession([
      user(ASK),
      call('c1', 'mcp__gbrain__capture', { content: ASK }),
      result('c1'),
      say("Saved. I'll remember that."),
    ]));
    expect(code).toBe(0);
    expect(out).toBe('');
    expect((await promiseBeats()).at(-1)?.reason).toBe('promise_kept');
  });

  test('a capture that failed does not keep the promise', async () => {
    writeConfig('salient');
    const { out } = await stop(writeSession([
      user(ASK),
      call('c1', 'mcp__gbrain__capture', { content: ASK }),
      result('c1', true),
      say("I'll remember that."),
    ]));
    expect(JSON.parse(out.trim()).decision).toBe('block');
  });

  test('stop_hook_active: never blocks twice, records promise_unkept', async () => {
    writeConfig('salient');
    const { code, out } = await stop(writeSession([user(ASK), say("I'll remember that.")]), { stop_hook_active: true });
    expect(code).toBe(0);
    expect(out).toBe('');
    expect((await promiseBeats()).at(-1)?.reason).toBe('promise_unkept');
  });

  test('no promise: prints nothing, records no_promise', async () => {
    writeConfig('salient');
    const { out } = await stop(writeSession([user(ASK), say('Done — noted.')]));
    expect(out).toBe('');
    expect((await promiseBeats()).at(-1)?.reason).toBe('no_promise');
  });

  test('writeback consent off: no check at all, nothing printed, no promise-check heartbeat', async () => {
    writeConfig();
    const { code, out } = await stop(writeSession([user(ASK), say("I'll remember that.")]));
    expect(code).toBe(0);
    expect(out).toBe('');
    expect((await promiseBeats()).length).toBe(0);
  });

  test('an unreadable transcript path fails open: exit 0, nothing printed', async () => {
    writeConfig('salient');
    const root = join(tmp, 'projects-root');
    mkdirSync(root, { recursive: true });
    const { code, out } = await stop({ path: join(root, 'missing.jsonl'), root });
    expect(code).toBe(0);
    expect(out).toBe('');
  });

  test('the writeback lane still banks the user turn when the promise blocks', async () => {
    writeConfig('salient');
    await stop(writeSession([user(ASK), say("I'll remember that.")]));
    expect(existsSync(corpus())).toBe(true);
    expect(readdirSync(corpus()).some((f) => f.includes('.wb-'))).toBe(true);
  });
});
