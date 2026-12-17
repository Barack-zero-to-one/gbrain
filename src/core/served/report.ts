/**
 * `gbrain why` report: the served-memory ledger (served/ledger.ts) read back against the brain's current state.
 *
 * Every fact the owner's agent was given is reported `current`, `superseded` (with the fact that replaced it),
 * `forgotten` (expired or withdrawn), `expired` (its valid_until passed) or `missing` (the row is gone); every page
 * `current` or `deleted`. Text is read now, from the brain, for the report only; the ledger never holds it.
 */
import type { BrainEngine } from '../engine.ts';
import { readServed, type ServedEvent } from './ledger.ts';

export type FactStatus = 'current' | 'superseded' | 'forgotten' | 'expired' | 'missing';
export type PageStatus = 'current' | 'deleted';

export interface WhyItem {
  kind: 'fact' | 'page';
  id: string;
  source_id?: string;
  slug?: string;
  status: FactStatus | PageStatus;
  text?: string;
  replaced_by?: { id: string; text?: string };
  times_served: number;
  first_served: string;
  last_served: string;
  verbs: string[];
}

export interface WhyReport { calls: number; items: WhyItem[]; stale: number }

interface Seen { times: number; first: string; last: string; verbs: Set<string> }

function tally(map: Map<string, Seen>, key: string, e: ServedEvent): void {
  const s = map.get(key) ?? { times: 0, first: e.ts, last: e.ts, verbs: new Set<string>() };
  s.times += 1;
  if (e.ts < s.first) s.first = e.ts;
  if (e.ts > s.last) s.last = e.ts;
  s.verbs.add(e.verb);
  map.set(key, s);
}

const past = (v: unknown): boolean => v !== null && v !== undefined && Date.parse(String(v instanceof Date ? v.toISOString() : v)) <= Date.now();

/** `worldOnly` (an agent asking): a replacing fact's text is shown only when that fact is world-visible, else its id alone. */
export async function whyReport(engine: BrainEngine, opts: { sessionId?: string; sinceMs?: number; worldOnly?: boolean }): Promise<WhyReport> {
  const events = await readServed(opts);
  const facts = new Map<string, Seen>();
  const pages = new Map<string, Seen>();
  for (const e of events) {
    for (const id of new Set(e.facts.map(String))) tally(facts, id, e);
    for (const p of e.pages) if (p && typeof p.slug === 'string' && typeof p.source_id === 'string') tally(pages, `${p.source_id}\u0000${p.slug}`, e);
  }

  const numeric = [...facts.keys()].filter(id => /^\d{1,18}$/.test(id));
  const factRows = numeric.length === 0 ? [] : await engine.executeRaw<{ id: string; fact: string; expired_at: unknown; valid_until: unknown; superseded_by: string | null; new_fact: string | null; new_visibility: string | null }>(
    `SELECT f.id::text AS id, f.fact, f.expired_at, f.valid_until, f.superseded_by::text AS superseded_by, n.fact AS new_fact, n.visibility AS new_visibility
       FROM facts f LEFT JOIN facts n ON n.id = f.superseded_by
      WHERE f.id = ANY($1::bigint[])`, [numeric]);
  const byId = new Map(factRows.map(r => [String(r.id), r]));

  const keys = [...pages.keys()].map(k => k.split('\u0000') as [string, string]);
  const pageRows = keys.length === 0 ? [] : await engine.executeRaw<{ source_id: string; slug: string; deleted_at: unknown }>(
    `SELECT p.source_id, p.slug, p.deleted_at FROM pages p
       JOIN unnest($1::text[], $2::text[]) AS k(source_id, slug) ON p.source_id = k.source_id AND p.slug = k.slug`,
    [keys.map(k => k[0]), keys.map(k => k[1])]);
  const live = new Set(pageRows.filter(r => r.deleted_at === null || r.deleted_at === undefined).map(r => `${r.source_id}\u0000${r.slug}`));

  const seenFields = (s: Seen) => ({ times_served: s.times, first_served: s.first, last_served: s.last, verbs: [...s.verbs].sort() });
  const items: WhyItem[] = [];
  for (const [id, s] of facts) {
    const row = byId.get(id);
    let status: FactStatus = 'current';
    if (!row) status = 'missing';
    else if (row.superseded_by) status = 'superseded';
    else if (row.expired_at !== null && row.expired_at !== undefined) status = 'forgotten';
    else if (past(row.valid_until)) status = 'expired';
    items.push({
      kind: 'fact', id, status, ...(row ? { text: row.fact } : {}),
      ...(row?.superseded_by ? { replaced_by: { id: String(row.superseded_by),
        ...(!opts.worldOnly || row.new_visibility === 'world' ? { text: row.new_fact ?? '' } : {}) } } : {}),
      ...seenFields(s),
    });
  }
  for (const [key, s] of pages) {
    const [source_id, slug] = key.split('\u0000') as [string, string];
    items.push({ kind: 'page', id: `${source_id}:${slug}`, source_id, slug, status: live.has(key) ? 'current' : 'deleted', ...seenFields(s) });
  }
  // Items that no longer hold come first, most recently served first within each group.
  items.sort((a, b) => Number(a.status === 'current') - Number(b.status === 'current') || b.last_served.localeCompare(a.last_served));
  return { calls: events.length, items, stale: items.filter(i => i.status !== 'current').length };
}
