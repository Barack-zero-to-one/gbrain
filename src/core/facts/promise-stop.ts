/**
 * The Stop hook's memory-promise step. Engine-free and zero LLM: it reads
 * the confined transcript tail, runs checkMemoryPromise, and, when the turn
 * promised to remember without writing, returns Claude Code's Stop decision
 * `{"decision":"block","reason":...}` so the agent captures the note before
 * it stops. Gated by the same memory.auto_writeback consent as the writeback
 * lane; `stop_hook_active` (Claude Code's re-entry flag) means it never
 * blocks twice in a row. Returns null when the step does not apply (consent
 * off), else a heartbeat reason code (never content).
 */
import { loadConfig } from '../config.ts';
import { confineTranscriptPath, parseTranscript } from '../transcripts/claude-code-jsonl.ts';
import { isClaudeCliSelfTranscriptPath } from '../ai/providers/claude-cli-scratch.ts';
import { resolveWritebackConfigFromFile } from './writeback-config.ts';
import { checkMemoryPromise } from './promise-check.ts';

/** Same cheap-first tail sizing as the writeback lane: 128KB, then one 2MB retry. */
const TAIL_BYTES = 128 * 1024;
const WIDE_BYTES = 2 * 1024 * 1024;

export interface PromiseStopResult {
  reason: 'promise_blocked' | 'promise_unkept' | 'promise_error' | 'promise_kept' | 'no_promise' | 'no_transcript' | 'self_capture' | `transcript_${string}`;
  /** Stop-hook stdout: Claude Code's block decision, present only on promise_blocked. */
  block?: string;
}

function blockReason(slug: string): string {
  return [
    'You told the user you would remember this, but nothing was written to gbrain in this turn.',
    `Save it now: call the gbrain capture tool with slug "${slug}" and the content to remember, in the user's own words.`,
    'Then tell the user, in one line, where it was saved.',
  ].join(' ');
}

export function promiseStopStep(
  j: Record<string, unknown> | null,
  opts: { transcriptRoot?: string; cwd?: string; now?: Date } = {},
): PromiseStopResult | null {
  try {
    return promiseStep(j, opts);
  } catch {
    return { reason: 'promise_error' }; // fail-open: the stop is never held by a parse fault
  }
}

function promiseStep(j: Record<string, unknown> | null, opts: { transcriptRoot?: string; cwd?: string; now?: Date }): PromiseStopResult | null {
  if (!resolveWritebackConfigFromFile(loadConfig()).enabled) return null;
  const tp = j?.transcript_path;
  if (typeof tp !== 'string' || !tp) return { reason: 'no_transcript' };
  const conf = confineTranscriptPath(tp, { ...(opts.transcriptRoot ? { root: opts.transcriptRoot } : {}), allowOversize: true });
  if (!conf.ok) return { reason: `transcript_${conf.reason}` };
  if (isClaudeCliSelfTranscriptPath(conf.path) || (opts.cwd && isClaudeCliSelfTranscriptPath(opts.cwd))) return { reason: 'self_capture' };
  let parsed = parseTranscript(conf.path, { maxBytes: TAIL_BYTES, collectToolCalls: true });
  if (parsed.genuineUserTurnIndexes.length === 0) parsed = parseTranscript(conf.path, { maxBytes: WIDE_BYTES, collectToolCalls: true });
  const check = checkMemoryPromise(parsed, opts.now ?? new Date());
  if (check.status === 'no_promise') return { reason: 'no_promise' };
  if (check.status === 'kept') return { reason: 'promise_kept' };
  if (j?.stop_hook_active === true) return { reason: 'promise_unkept' };
  return { reason: 'promise_blocked', block: JSON.stringify({ decision: 'block', reason: blockReason(check.slug) }) + '\n' };
}
