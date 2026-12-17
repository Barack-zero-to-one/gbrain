/**
 * Served-memory ledger: what the owner's own agent was given, so `gbrain why` can say where a belief came from.
 *
 * One JSONL line per successful memory read (`recall`, `entity`, `context_pack`, `delta`) the owner's stdio agent
 * makes: the verb, session, source, and the fact ids and pages it returned. Never any fact or page text; `gbrain why`
 * reads the current text from the brain when it reports. A member's, an audience's or an HTTP caller's read is not
 * recorded here (members' reads go to the access read log, HTTP workers to the scoped audit receipts).
 *
 * LOCAL ONLY, like the verb usage sidecar (verbs/usage-log.ts): owner-only file (0600) under the gbrain home,
 * append-only, fire-and-forget, never awaited by the verb and never throwing; rotation at 10 MB.
 */
import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gbrainPath } from '../config.ts';
import { currentCallerAccess } from '../search/private-visibility.ts';
import { readLogged } from '../access/read-log.ts';

const ROTATE_BYTES = 10 * 1024 * 1024;
const SERVED_VERBS = new Set(['recall', 'entity', 'context_pack', 'delta']);

export interface ServedPage { source_id: string; slug: string }
export interface ServedItems { facts: string[]; pages: ServedPage[] }
export interface ServedEvent extends ServedItems { ts: string; verb: string; session_id?: string; source_id: string }

let pathOverride: string | null = null;
const pending = new Set<Promise<void>>();

/** Test-only seam: write the ledger to `path` (null restores the default). @internal */
export function __setServedLedgerPathForTests(path: string | null): void { pathOverride = path; }

export function servedLedgerPath(): string {
  return pathOverride ?? gbrainPath('integrations', 'memory-verbs', 'served.jsonl');
}

/** Resolves once every append started so far has finished (tests and short-lived CLI runs). */
export async function servedLedgerIdle(): Promise<void> { await Promise.all([...pending]); }

type Row = Record<string, unknown> | null | undefined;
const rows = (v: unknown): Row[] => Array.isArray(v) ? v as Row[] : [];
const idOf = (v: unknown): string | null => typeof v === 'string' && v ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null;

/** The fact ids and pages a memory verb result handed to the agent, or null when it handed none. */
export function servedItems(verb: string, result: unknown): ServedItems | null {
  if (!SERVED_VERBS.has(verb) || !result || typeof result !== 'object') return null;
  const r = result as Record<string, unknown>;
  const facts = new Set<string>();
  const pages = new Map<string, ServedPage>();
  const addFact = (row: Row) => { const id = idOf(row?.fact_id) ?? idOf(row?.id); if (id) facts.add(id); };
  const addPage = (row: Row) => {
    const slug = typeof row?.slug === 'string' ? row.slug : null;
    const source = typeof row?.source_id === 'string' ? row.source_id : null;
    if (slug && source) pages.set(`${source}\u0000${slug}`, { source_id: source, slug });
  };
  const addCard = (card: Row) => {
    if (!card) return;
    addPage(card.entity as Row);
    for (const f of rows(card.recent_facts)) addFact(f);
  };
  for (const f of rows(r.facts)) addFact(f);
  for (const f of rows(r.entity_facts)) addFact(f);
  for (const hit of rows(r.results)) addPage(hit);
  addCard(r.card as Row);
  for (const card of rows(r.cards)) addCard(card);
  if (!facts.size && !pages.size) return null;
  return { facts: [...facts], pages: [...pages.values()] };
}

/**
 * Records what a successful verb call served, when the caller is the owner's stdio agent. Fire-and-forget: the
 * dispatcher does not await it, and a failed write is dropped (the ledger is observability, never source of truth).
 */
export function recordServed(verb: string, result: unknown, call: { transport?: string; stdioMember?: string; enforcedMember?: boolean; sessionId?: string; sourceId?: string }): void {
  if (call.transport !== 'stdio' || call.stdioMember || readLogged(currentCallerAccess(), call.enforcedMember)) return;
  const items = servedItems(verb, result);
  if (items) appendServed({ ts: new Date().toISOString(), verb, ...(call.sessionId ? { session_id: call.sessionId } : {}), source_id: call.sourceId ?? 'default', ...items });
}

/**
 * Records what a hook delivery injected (the serve's IPC delivery points, called only once the block reached the
 * hook): `session_start` for the boundary pack, `prompt` for the per-turn context. Only an owner (or read-only owner)
 * serve records; a member-bound or HTTP serve never does.
 */
export function recordServedDelivery(kind: 'session_start' | 'prompt', result: unknown, sessionId: string | undefined, lane: string | undefined): void {
  if (lane !== 'owner' && lane !== 'read_only') return;
  const r = result as { facts?: unknown; entityFacts?: unknown; cards?: unknown; factIds?: unknown; pointers?: unknown; volunteered?: unknown; core?: { pages?: unknown } } | null;
  if (!r || typeof r !== 'object') return;
  const items = servedItems('context_pack', { facts: [...rows(r.facts), ...rows(r.factIds).map(id => ({ id }))], entity_facts: r.entityFacts, cards: r.cards,
    results: [...rows(r.pointers), ...rows(r.volunteered), ...rows(r.core?.pages)] });
  if (!items) return;
  const source = items.pages[0]?.source_id ?? 'default';
  appendServed({ ts: new Date().toISOString(), verb: kind, ...(sessionId ? { session_id: sessionId } : {}), source_id: source, ...items });
}

function appendServed(event: ServedEvent): void {
  const path = servedLedgerPath();
  const write = (async () => {
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      try {
        if ((await stat(path)).size > ROTATE_BYTES) await rename(path, join(dirname(path), 'served.jsonl.1'));
      } catch { /* no file yet, or a concurrent rotate won */ }
      await appendFile(path, JSON.stringify(event) + '\n', { encoding: 'utf-8', mode: 0o600 });
    } catch { /* observability never breaks the verb call */ }
  })();
  pending.add(write);
  void write.finally(() => pending.delete(write));
}

/** Ledger events, oldest first, filtered by session and start time; malformed lines (torn appends) are skipped. */
export async function readServed(opts: { sessionId?: string; sinceMs?: number } = {}): Promise<ServedEvent[]> {
  let raw: string;
  try { raw = await readFile(servedLedgerPath(), 'utf-8'); } catch { return []; }
  const events: ServedEvent[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let e: ServedEvent;
    try { e = JSON.parse(line) as ServedEvent; } catch { continue; }
    if (!e || typeof e.ts !== 'string' || typeof e.verb !== 'string' || !Array.isArray(e.facts) || !Array.isArray(e.pages)) continue;
    if (opts.sessionId !== undefined && e.session_id !== opts.sessionId) continue;
    if (opts.sinceMs !== undefined && !(Date.parse(e.ts) >= opts.sinceMs)) continue;
    events.push(e);
  }
  return events;
}
