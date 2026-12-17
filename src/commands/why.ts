/**
 * `gbrain why`: what memory your own agent was given, and whether each item still holds.
 *
 * Reads the served-memory ledger (core/served/ledger.ts) for a session or a time window and checks every fact and
 * page against the brain now: a fact replaced, forgotten or expired since the agent received it is listed first,
 * with the fact that replaced it. Local and read-only; zero model calls.
 */
import type { BrainEngine } from '../core/engine.ts';
import { jsonRequested, setCliExitVerdict, writeStdoutFinal } from '../core/cli-force-exit.ts';
import { opError } from '../core/ops/contract.ts';
import { writeCliError } from '../cli/cli-error.ts';
import { parseSince } from '../core/since.ts';
import { whyReport, type WhyItem, type WhyReport } from '../core/served/report.ts';

export const WHY_HELP = `Usage: gbrain why [--session <id>] [--since <age|date>] [--all] [--json]

Show the memory your agent was given (recall, entity, context_pack, delta over
MCP stdio) and whether each fact still holds: current, superseded (with the
fact that replaced it), forgotten, expired or missing. Pages are current or
deleted. Items that no longer hold come first.

  --session <id>   Only what this agent session was given
  --since <v>      Only what was given since then: 30m, 6h, 7d or an ISO date
                   (default 24h, unless --session or --all is given)
  --all            Everything in the ledger
  --json           Machine-readable report

The ledger is local and owner-only; it keeps fact ids and page slugs, never
their text.`;

function flagValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i >= 0) {
    const v = args[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${name} needs a value`);
    return v;
  }
  const eq = args.find(a => a.startsWith(`${name}=`));
  return eq === undefined ? undefined : eq.slice(name.length + 1);
}

const STATUS_LABEL: Record<string, string> = {
  superseded: 'SUPERSEDED', forgotten: 'FORGOTTEN', expired: 'EXPIRED', missing: 'MISSING', deleted: 'DELETED', current: 'current',
};

function line(item: WhyItem): string {
  const served = `served ${item.times_served}x, last ${item.last_served.slice(0, 16).replace('T', ' ')} (${item.verbs.join(', ')})`;
  const head = item.kind === 'fact'
    ? `  [${STATUS_LABEL[item.status]}] fact ${item.id}: ${item.text ?? '(no longer in the brain)'}`
    : `  [${STATUS_LABEL[item.status]}] page ${item.slug} (source ${item.source_id})`;
  const replaced = item.replaced_by ? `\n      now: fact ${item.replaced_by.id}: ${item.replaced_by.text}` : '';
  return `${head}${replaced}\n      ${served}`;
}

export function renderWhy(report: WhyReport): string {
  if (report.items.length === 0) return 'No memory was served to your agent in this window.';
  const total = report.items.length;
  const head = report.stale > 0
    ? `${report.stale} of the ${total} item${total === 1 ? '' : 's'} your agent was given ${report.stale === 1 ? 'is' : 'are'} no longer true or no longer exist${report.stale === 1 ? 's' : ''}.`
    : total === 1 ? 'The item your agent was given still holds.' : `All ${total} items your agent was given still hold.`;
  return [head, `(${report.calls} memory call${report.calls === 1 ? '' : 's'})`, '', ...report.items.map(line)].join('\n');
}

export async function runWhy(engine: BrainEngine, args: string[]): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) { console.log(WHY_HELP); return; }
  const json = jsonRequested(args);
  let sessionId: string | undefined;
  let sinceMs: number | undefined;
  try {
    sessionId = flagValue(args, '--session');
    const since = parseSince(flagValue(args, '--since'));
    if (since) sinceMs = Date.parse(since);
    else if (sessionId === undefined && !args.includes('--all')) sinceMs = Date.now() - 24 * 3_600_000;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    setCliExitVerdict(writeCliError(opError('invalid_params', message, 'gbrain why --help'), 'why', { json }));
    return;
  }
  const report = await whyReport(engine, { ...(sessionId !== undefined ? { sessionId } : {}), ...(sinceMs !== undefined ? { sinceMs } : {}) });
  if (json) await writeStdoutFinal(JSON.stringify({ schema_version: 1, ...report }, null, 2) + '\n');
  else console.log(renderWhy(report));
}
