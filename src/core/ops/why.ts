/**
 * `served_memory` (CLI: `gbrain why`): what memory an agent was given and whether each item still holds, read from
 * the served-memory ledger (src/core/served/) against the brain now. An op so the CLI runs through a live serve on a
 * PGLite brain, and so the owner's agent can answer "why did you say that?" itself. Never import from
 * '../operations.ts' here (cycle).
 *
 * Local only: the ledger is a file on the owner's machine. An agent defaults to its own session and sees a replacing
 * fact's text only when that fact is world-visible; members and audiences are refused.
 */
import { opError, type Operation } from './contract.ts';
import { parseSince } from '../since.ts';
import { currentCallerAccess } from '../search/private-visibility.ts';
import { readLogged } from '../access/read-log.ts';
import { whyReport } from '../served/report.ts';

const DEFAULT_WINDOW_MS = 24 * 3_600_000;

const served_memory: Operation = {
  name: 'served_memory',
  mutating: false,
  idempotent: true,
  localOnly: true,
  outputRedaction: 'retrieval',
  description:
    'Why you believe something: the facts and pages gbrain gave you (recall, entity, context_pack, delta, and the session-start '
    + 'and per-prompt context the hooks injected) and whether each still holds: current, superseded (with the fact that '
    + 'replaced it), forgotten, expired or missing. Items that no longer hold come first. Call it when the user asks why you '
    + 'said something, or before acting on a remembered fact that may have changed. Defaults to your own session.',
  params: {
    session_id: { type: 'string', description: 'The agent session to report (default: this connection\'s own session).' },
    since: { type: 'string', description: 'Only what was served since then: an age (30m, 6h, 7d) or an ISO date. Default 24h when no session is named.' },
    all: { type: 'boolean', description: 'Everything in the ledger (local CLI).' },
  },
  scope: 'read',
  annotations: { readOnlyHint: true },
  cliHints: { name: 'why' },
  handler: async (ctx, p) => {
    const agent = ctx.remote !== false;
    if (agent && (ctx.stdioMember !== undefined || readLogged(currentCallerAccess(), false))) {
      throw opError('permission_denied', 'served_memory: only the brain owner\'s own agent can read what it was served.', 'Ask the brain owner to run gbrain why.');
    }
    // A session id is cache and telemetry identity, never a trust surface (dispatch.ts): it selects, it does not authorize.
    const named = typeof p.session_id === 'string' && p.session_id.trim() ? p.session_id.trim() : undefined;
    const sessionId = named ?? (agent ? ctx.sessionId : undefined);
    let sinceMs: number | undefined;
    try {
      const since = parseSince(typeof p.since === 'string' ? p.since : undefined);
      if (since) sinceMs = Date.parse(since);
    } catch (e) {
      throw opError('invalid_params', e instanceof Error ? e.message : String(e), 'Pass since as 30m, 6h, 7d or an ISO date, e.g. 2026-12-01.');
    }
    if (sinceMs === undefined && sessionId === undefined && p.all !== true) sinceMs = Date.now() - DEFAULT_WINDOW_MS;
    const report = await whyReport(ctx.engine, { ...(sessionId !== undefined ? { sessionId } : {}), ...(sinceMs !== undefined ? { sinceMs } : {}), worldOnly: agent });
    return { schema_version: 1, ...report };
  },
};

export const whyOperations: Operation[] = [served_memory];
