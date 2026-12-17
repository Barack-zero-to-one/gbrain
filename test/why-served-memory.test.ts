/**
 * `gbrain why`: what the owner's own agent was served, and whether each item is still true.
 *
 * The served-memory ledger records, for every successful memory read the owner's stdio agent makes, the fact ids and
 * pages it returned (never their text). `whyReport` reads that ledger back against the brain's current state.
 *
 * Keyless repo-less PGLite brain, no model calls (tripwire). Synthetic names only.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { resetPgliteState } from './helpers/reset-pglite.ts';
import { __resetBackupNoticeForTests, dispatchToolCall } from '../src/mcp/dispatch.ts';
import { __resetBackupRefreshForTests } from '../src/core/backup/coverage.ts';
import { __resetFactsDrainNoticesForTests } from '../src/core/facts/drain.ts';
import { __setServedLedgerPathForTests, servedItems, servedLedgerIdle } from '../src/core/served/ledger.ts';
import { whyReport } from '../src/core/served/report.ts';
import { renderWhy } from '../src/core/served/render.ts';
import { installTripwire, type Tripwire } from './helpers/ai-tripwire.ts';
import { withEnv } from './helpers/with-env.ts';

let engine: PGLiteEngine;
let tripwire: Tripwire;
let home = '';
let ledger = '';

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'gbrain-why-'));
  tripwire = installTripwire();
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
}, 120_000);

afterAll(async () => {
  __setServedLedgerPathForTests(null);
  tripwire.dispose();
  await engine.disconnect();
  if (home) rmSync(home, { recursive: true, force: true });
});

const resetNoticeState = () => {
  __resetBackupNoticeForTests();
  __resetBackupRefreshForTests();
  __resetFactsDrainNoticesForTests();
};

let n = 0;
beforeEach(async () => {
  await resetPgliteState(engine);
  resetNoticeState();
  ledger = join(home, `served-${++n}.jsonl`);
  __setServedLedgerPathForTests(ledger);
});
afterEach(resetNoticeState);

type CallOpts = { transport?: 'stdio' | 'http'; sessionId?: string; stdioMember?: string };
async function call(op: string, params: Record<string, unknown>, opts: CallOpts = {}) {
  const out = await withEnv({ GBRAIN_HOME: home, GBRAIN_BACKUP_CHECK: '0' }, () =>
    dispatchToolCall(engine, op, params, {
      remote: true, transport: opts.transport ?? 'stdio', sourceId: 'default',
      ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
      ...(opts.stdioMember ? { stdioMember: opts.stdioMember } : {}),
    } as never));
  await servedLedgerIdle();
  return { isError: out.isError === true, json: JSON.parse(out.content[0]!.text) as any };
}

const remember = async (fact: string, extra: Record<string, unknown> = {}) => {
  const r = await call('remember', { fact, entity: 'companies/acme-example', provenance: 'test seed', ...extra });
  expect(r.isError).toBe(false);
  return String(r.json.id);
};
const ledgerLines = () => existsSync(ledger) ? readFileSync(ledger, 'utf-8').split('\n').filter(Boolean) : [];

describe('the owner agent sees what it was served and whether it still holds', () => {
  test('a recalled fact replaced afterwards is reported superseded, with the fact that replaced it', async () => {
    const stripe = await remember('Acme Example pays its suppliers with Stripe.');
    const recalled = await call('recall', { entity: 'companies/acme-example' }, { sessionId: 'session-a' });
    expect(recalled.json.facts.map((f: any) => String(f.fact_id))).toContain(stripe);
    const adyen = await remember('Acme Example moved its supplier payments to Adyen.', { replaces: stripe });

    const report = await whyReport(engine, { sessionId: 'session-a' });
    const item = report.items.find(i => i.kind === 'fact' && i.id === stripe)!;
    expect(item.status).toBe('superseded');
    expect(item.text).toBe('Acme Example pays its suppliers with Stripe.');
    expect(item.replaced_by).toEqual({ id: adyen, text: 'Acme Example moved its supplier payments to Adyen.' });
    expect(report.stale).toBe(1);
    expect(renderWhy(report)).toContain('no longer true');
    expect(renderWhy(report)).toContain('Adyen');
  });

  test('a fact still valid is current, and a forgotten one is reported forgotten', async () => {
    const kept = await remember('Acme Example is based in Lyon.');
    const dropped = await remember('Acme Example has a sales office in Porto.');
    await call('recall', { entity: 'companies/acme-example' }, { sessionId: 'session-b' });
    const forgot = await call('forget', { fact_id: dropped, reason: 'the office closed' });
    expect(forgot.isError).toBe(false);

    const report = await whyReport(engine, { sessionId: 'session-b' });
    const status = Object.fromEntries(report.items.filter(i => i.kind === 'fact').map(i => [i.id, i.status]));
    expect(status[kept]).toBe('current');
    expect(status[dropped]).toBe('forgotten');
    expect(report.stale).toBe(1);
  });

  test('a fact that no longer exists at all is reported missing, not current', async () => {
    const gone = await remember('Acme Example sponsors a robotics club.');
    await call('recall', { entity: 'companies/acme-example' }, { sessionId: 'session-c' });
    await engine.executeRaw('DELETE FROM facts WHERE id = $1', [Number(gone)]);
    const report = await whyReport(engine, { sessionId: 'session-c' });
    expect(report.items.find(i => i.id === gone)?.status).toBe('missing');
  });

  test('nothing served gives an empty report and a plain message', async () => {
    const report = await whyReport(engine, {});
    expect(report.items).toEqual([]);
    expect(renderWhy(report)).toContain('No memory was served');
  });
});

describe('the ledger keeps ids, never text, and only for the owner agent', () => {
  test('a line names the verb, session and fact ids, and holds no fact text or secret', async () => {
    const id = await remember('Acme Example API key is sk-test-SECRETSECRETSECRET1234.');
    await call('recall', { entity: 'companies/acme-example' }, { sessionId: 'session-p' });
    const lines = ledgerLines();
    expect(lines.length).toBe(1);
    const row = JSON.parse(lines[0]!);
    expect(row).toMatchObject({ verb: 'recall', session_id: 'session-p', source_id: 'default' });
    expect(row.facts).toContain(id);
    const raw = readFileSync(ledger, 'utf-8');
    expect(raw).not.toContain('SECRET');
    expect(raw).not.toContain('API key');
    if (process.platform !== 'win32') expect(statSync(ledger).mode & 0o777).toBe(0o600);
  });

  test('a write, an http read, a member read and a failed read record nothing', async () => {
    await remember('Acme Example ships on Fridays.');
    await call('recall', { entity: 'companies/acme-example' }, { transport: 'http' });
    await call('recall', { entity: 'companies/acme-example' }, { stdioMember: 'bob-example' });
    const bad = await call('recall', { budget_tokens: 'lots' });
    expect(bad.isError).toBe(true);
    expect(ledgerLines()).toEqual([]);
  });

  test('a session filter keeps one session, and a since window drops older lines', async () => {
    const id = await remember('Acme Example hires in spring.');
    await call('recall', { entity: 'companies/acme-example' }, { sessionId: 'one' });
    await call('recall', { entity: 'companies/acme-example' }, { sessionId: 'two' });
    const old = JSON.stringify({ ts: '2020-01-01T00:00:00.000Z', verb: 'recall', session_id: 'one', source_id: 'default', facts: ['999999'], pages: [] });
    writeFileSync(ledger, `${old}\n{not json\n${readFileSync(ledger, 'utf-8')}`);

    const one = await whyReport(engine, { sessionId: 'one' });
    expect(one.calls).toBe(2);
    expect(one.items.map(i => i.id).sort()).toEqual([id, '999999'].sort());
    const recent = await whyReport(engine, { sinceMs: Date.now() - 60 * 60 * 1000 });
    expect(recent.calls).toBe(2);
    expect(recent.items.map(i => i.id)).toEqual([id]);
  });

  test('a ledger that cannot be written leaves the agent answer unchanged', async () => {
    await remember('Acme Example uses a four-day week.');
    const before = await call('recall', { entity: 'companies/acme-example' });
    const blocked = join(home, `blocked-${n}`);
    mkdirSync(blocked);
    if (process.platform !== 'win32') chmodSync(blocked, 0o500);
    __setServedLedgerPathForTests(blocked); // a directory: every append fails
    const after = await call('recall', { entity: 'companies/acme-example' });
    expect(after.isError).toBe(false);
    expect(after.json.facts.map((f: any) => f.fact_id)).toEqual(before.json.facts.map((f: any) => f.fact_id));
  });
});

describe('servedItems reads ids from every memory verb result', () => {
  test('recall facts and search hits, entity cards, context_pack and delta facts', () => {
    expect(servedItems('recall', { facts: [{ fact_id: '7', fact: 'x' }], results: [{ slug: 'notes/a', source_id: 'wiki', chunk: 'y' }] }))
      .toEqual({ facts: ['7'], pages: [{ source_id: 'wiki', slug: 'notes/a' }] });
    expect(servedItems('entity', { card: { entity: { slug: 'people/alice-example', source_id: 'default' }, recent_facts: [{ id: '3', fact: 'z' }] } }))
      .toEqual({ facts: ['3'], pages: [{ source_id: 'default', slug: 'people/alice-example' }] });
    expect(servedItems('context_pack', { cards: [{ entity: { slug: 'people/bob-example', source_id: 'default' } }], facts: [{ fact_id: '4' }], entity_facts: [{ fact_id: '4' }, { fact_id: '5' }] }))
      .toEqual({ facts: ['4', '5'], pages: [{ source_id: 'default', slug: 'people/bob-example' }] });
    expect(servedItems('delta', { facts: [{ fact_id: '9' }] })).toEqual({ facts: ['9'], pages: [] });
    expect(servedItems('remember', { id: '1' })).toBeNull();
    expect(servedItems('recall', { facts: [], results: [] })).toBeNull();
  });
});


describe('served_memory: the agent asks gbrain why itself', () => {
  test('the agent reads its own session: the replaced fact comes back superseded with its world replacement', async () => {
    const stripe = await remember('Acme Example pays its suppliers with Stripe.');
    await call('recall', { entity: 'companies/acme-example' }, { sessionId: 's1' });
    await remember('Acme Example moved its supplier payments to Adyen.', { replaces: stripe, visibility: 'world' });
    const r = await call('served_memory', {}, { sessionId: 's1' });
    expect(r.isError).toBe(false);
    expect(r.json.schema_version).toBe(1);
    const item = r.json.items.find((i: any) => i.id === stripe);
    expect(item).toMatchObject({ status: 'superseded', replaced_by: { text: 'Acme Example moved its supplier payments to Adyen.' } });
  });

  test('a private replacement shows only its id to the agent', async () => {
    const old = await remember('Acme Example banks with First Example Bank.');
    await call('recall', { entity: 'companies/acme-example' }, { sessionId: 's2' });
    const priv = await remember('Acme Example is negotiating with Second Example Bank.', { replaces: old });
    await engine.executeRaw(`UPDATE facts SET visibility = 'private' WHERE id = $1`, [Number(priv)]);
    const r = await call('served_memory', {}, { sessionId: 's2' });
    const item = r.json.items.find((i: any) => i.id === old);
    expect(item.status).toBe('superseded');
    expect(item.replaced_by).toEqual({ id: priv });
    expect(JSON.stringify(r.json)).not.toContain('Second Example Bank');
  });

  test('a member and an http caller are refused', async () => {
    await remember('Acme Example has twelve staff.');
    await call('recall', { entity: 'companies/acme-example' }, { sessionId: 's3' });
    const member = await call('served_memory', {}, { sessionId: 's3', stdioMember: 'bob-example' });
    expect(member.isError).toBe(true);
    const http = await call('served_memory', {}, { transport: 'http', sessionId: 's3' });
    expect(http.isError).toBe(true);
  });
});
