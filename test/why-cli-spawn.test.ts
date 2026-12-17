/**
 * `gbrain why` through the real CLI: a fact the agent was served (a ledger line, as the stdio server writes it) and then
 * replaced with `gbrain remember --replaces` is reported superseded, with its replacement; bad flags exit 2.
 *
 * Isolated HOME / GBRAIN_HOME, PGLite, no embeddings, no network. Synthetic names only.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './helpers/cli-spawn.ts';

let home = '';
const env = { GBRAIN_SKIP_STARTUP_HOOKS: '1', GBRAIN_SOURCE: undefined };
const cli = (args: string[]) => runCli(args, { home, env, timeoutMs: 120_000 });

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'gbrain-why-cli-'));
  const init = await cli(['init', '--pglite', '--no-embedding', '--json']);
  expect(init.exitCode).toBe(0);
}, 180_000);

afterAll(() => { if (home) rmSync(home, { recursive: true, force: true }); });

const remember = async (fact: string, extra: string[] = []) => {
  const r = await cli(['remember', fact, '--entity', 'companies/acme-example', '--provenance', 'test seed', '--content-origin', 'user_said', ...extra, '--json']);
  expect(r.exitCode).toBe(0);
  return JSON.parse(r.stdout) as { id: string; status: string };
};

describe('gbrain why', () => {
  test('nothing served yet: an empty report, exit 0', async () => {
    const r = await cli(['why', '--json']);
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ schema_version: 1, calls: 0, items: [], stale: 0 });
  }, 120_000);

  test('a served fact replaced afterwards is reported superseded, with its replacement', async () => {
    const stripe = await remember('Acme Example pays its suppliers with Stripe.');
    const ledgerDir = join(home, '.gbrain', 'integrations', 'memory-verbs');
    mkdirSync(ledgerDir, { recursive: true });
    writeFileSync(join(ledgerDir, 'served.jsonl'), JSON.stringify({ ts: new Date().toISOString(), verb: 'recall', session_id: 'demo', source_id: 'default', facts: [stripe.id], pages: [] }) + '\n');
    const adyen = await remember('Acme Example moved its supplier payments to Adyen.', ['--replaces', stripe.id]);
    expect(adyen.status).toBe('superseded');

    const json = await cli(['why', '--session', 'demo', '--json']);
    expect(json.exitCode).toBe(0);
    const report = JSON.parse(json.stdout);
    expect(report.stale).toBe(1);
    expect(report.items[0]).toMatchObject({ kind: 'fact', id: stripe.id, status: 'superseded', replaced_by: { id: adyen.id, text: 'Acme Example moved its supplier payments to Adyen.' } });

    const text = await cli(['why', '--session', 'demo']);
    expect(text.stdout).toContain('1 of the 1 item your agent was given is no longer true');
    expect(text.stdout).toContain('[SUPERSEDED] fact');
    expect(text.stdout).toContain('now: fact');
  }, 240_000);

  test('an unreadable --since fails with the invalid_params envelope', async () => {
    const r = await cli(['why', '--since', 'yesterday-ish', '--json']);
    expect(r.exitCode).not.toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.code).toBe('invalid_params');
    expect(out.suggestion).toContain('gbrain why --help');
  }, 120_000);
});
