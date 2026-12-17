/**
 * `gbrain why` over hook-injected memory: the serve's IPC delivery points record the session-start pack and the
 * per-prompt turn context into the served-memory ledger (ids only), for the owner's serve only.
 *
 * One PGLite brain for the file and no per-test wipe: hot memory is what these packs serve, and each test uses its own
 * session ids and facts. Keyless, no model calls (tripwire). Synthetic names only.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { dispatchToolCall } from '../src/mcp/dispatch.ts';
import { __setServedLedgerPathForTests, recordServedDelivery, servedLedgerIdle } from '../src/core/served/ledger.ts';
import { whyReport } from '../src/core/served/report.ts';
import { makeContextPackIpcHandler } from '../src/mcp/context-pack-handler.ts';
import { assembleTurnContext } from '../src/core/context/turn-context.ts';
import { installTripwire, type Tripwire } from './helpers/ai-tripwire.ts';
import { withEnv } from './helpers/with-env.ts';

let engine: PGLiteEngine;
let tripwire: Tripwire;
let home = '';
let ledger = '';

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'gbrain-why-hook-'));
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

let n = 0;
beforeEach(() => {
  ledger = join(home, `served-${++n}.jsonl`);
  __setServedLedgerPathForTests(ledger);
});

async function call(op: string, params: Record<string, unknown>) {
  const out = await withEnv({ GBRAIN_HOME: home, GBRAIN_BACKUP_CHECK: '0' }, () =>
    dispatchToolCall(engine, op, params, { remote: true, transport: 'stdio', sourceId: 'default' } as never));
  await servedLedgerIdle();
  return { isError: out.isError === true, json: JSON.parse(out.content[0]!.text) as any };
}
const remember = async (fact: string, extra: Record<string, unknown> = {}) => {
  const r = await call('remember', { fact, entity: 'companies/acme-example', provenance: 'test seed', ...extra });
  expect(r.isError).toBe(false);
  return String(r.json.id);
};
const ledgerLines = () => existsSync(ledger) ? readFileSync(ledger, 'utf-8').split('\n').filter(Boolean) : [];
describe('memory the hooks inject (session start, every prompt) is recorded on delivery', () => {
  const pack = (sessionId: string) => withEnv({ GBRAIN_HOME: home, GBRAIN_BACKUP_CHECK: '0' }, () =>
    makeContextPackIpcHandler(engine, 'default', { firstSessionLane: 'owner' })({
      kind: 'context_pack', protocol: 2, secret: 'unused', sessionId, entities: ['companies/acme-example'], trigger: 'session-start:startup',
    }));

  test('a session-start pack fact replaced afterwards is reported superseded, served by session_start', async () => {
    const stripe = await remember('Acme Example pays its suppliers with Stripe.');
    const result = await pack('sess-hook');
    expect(result).not.toBeNull();
    recordServedDelivery('session_start', result!, 'sess-hook', 'owner');
    await servedLedgerIdle();
    await remember('Acme Example moved its supplier payments to Adyen.', { replaces: stripe });

    const report = await whyReport(engine, { sessionId: 'sess-hook' });
    const item = report.items.find(i => i.kind === 'fact' && i.id === stripe)!;
    expect(item.status).toBe('superseded');
    expect(item.verbs).toEqual(['session_start']);
  });

  test('a prompt turn exposes the ids of the facts it kept, and they reach the ledger as prompt', async () => {
    const id = await remember('Acme Example closes its books on the fifth.');
    const turn = await withEnv({ GBRAIN_HOME: home, GBRAIN_BACKUP_CHECK: '0' }, () => assembleTurnContext(engine, {
      sourceId: 'default', sessionId: 'sess-turn', window: [{ role: 'user', text: 'When does Acme Example close its books?' }] as never,
    }));
    expect(turn.factIds?.length).toBe(turn.factsCount);
    expect(turn.factIds).toContain(Number(id));
    recordServedDelivery('prompt', turn, 'sess-turn', 'owner');
    await servedLedgerIdle();
    const rows = ledgerLines().map(l => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ verb: 'prompt', session_id: 'sess-turn' });
    expect(rows[0].facts).toContain(id);
    if (existsSync(ledger)) expect(readFileSync(ledger, 'utf-8')).not.toContain('fifth');
  });

  test('a member or http serve records nothing, and neither does an empty delivery', async () => {
    await remember('Acme Example sponsors a chess club.');
    const result = await pack('sess-lanes');
    recordServedDelivery('session_start', result!, 'sess-lanes', 'member');
    recordServedDelivery('session_start', result!, 'sess-lanes', 'http');
    recordServedDelivery('session_start', result!, 'sess-lanes', undefined);
    recordServedDelivery('prompt', { text: '', pointers: [], factsCount: 0 }, 'sess-lanes', 'owner');
    await servedLedgerIdle();
    expect(ledgerLines()).toEqual([]);
  });

  test('both serve delivery points call the recorder', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'src', 'mcp', 'resolve-ipc-binding.ts'), 'utf-8');
    expect(src).toMatch(/onTurnContextDelivered:[\s\S]*?recordServedDelivery\('prompt', result, req\.sessionId, opts\.firstSessionLane\)/);
    expect(src).toMatch(/onContextPackDelivered:[\s\S]*?recordServedDelivery\('session_start', result, req\.sessionId, opts\.firstSessionLane\)/);
  });
});
