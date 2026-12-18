/**
 * Memory promises at the Stop boundary. When the assistant's latest turn says
 * "I'll remember" (or a French equivalent) and that same turn made no brain
 * write, the promise is unkept: the Stop hook then asks the agent to capture
 * the note before it stops. Pure and deterministic, zero LLM: it never judges
 * what deserved saving, it only holds the agent to its own words.
 */
import { foldNonDecomposingLatin } from '../latin-fold.ts';
import type { ParsedTranscript } from '../transcripts/claude-code-jsonl.ts';

export type PromiseTranscript = Pick<ParsedTranscript, 'turns' | 'genuineUserTurnIndexes' | 'toolCalls' | 'toolCallTurnIndexes'>;

export type PromiseCheck =
  | { status: 'no_promise' }
  | { status: 'kept' }
  | { status: 'unkept'; phrase: string; slug: string };

/** Explicit memory promises only: a bare "noted" is an acknowledgement, not a promise. */
const PROMISE_RE = new RegExp([
  "\\bI(?:'ll| will) (?:remember|keep (?:that|this|it) in mind)\\b",
  "\\bI(?:'ve| have) noted (?:that|this|it) for (?:next time|later|the future)\\b",
  "\\bje m'en (?:souviendrai|rappellerai)\\b",
  "\\bje (?:le )?retiens\\b",
  "\\bc'est noté pour la suite\\b",
].join('|'), 'i');

/** Write verbs, as MCP tool names (`mcp__<server>__<op>`) or bare op names. */
const WRITE_TOOL_RE = /(?:^|__)(?:remember|capture|put_page|put_pages|append_page|edit_page)$/;
/** A gbrain CLI write run through a shell tool. */
const CLI_WRITE_RE = /(?:^|[;&|]\s*|\s)gbrain\s+(?:remember|capture|put)\b/;

const TITLE_WORDS = 8;
const TITLE_MAX_CHARS = 60;

/** Code spans and fenced blocks quote text; a promise inside them is not the agent's own. */
function stripCode(text: string): string {
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
}

function isWrite(call: PromiseTranscript['toolCalls'][number]): boolean {
  if (call.result?.ok === false) return false;
  if (WRITE_TOOL_RE.test(call.name)) return true;
  const input = call.input as { command?: unknown } | null;
  const command = input && typeof input === 'object' ? input.command : undefined;
  if (typeof command !== 'string') return false;
  // `echo gbrain remember` mentions the verb without running it.
  return CLI_WRITE_RE.test(command) && !/^\s*echo\b/.test(command);
}

function localDay(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** `inbox/<local day>-<first words of the user's message>`, ASCII, short. */
export function promiseSlug(userText: string, now: Date): string {
  const folded = foldNonDecomposingLatin(userText.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, ''));
  const words = folded.replace(/[^a-z0-9\s-]+/g, ' ').split(/\s+/).map(w => w.replace(/^-+|-+$/g, '')).filter(Boolean);
  const title = words.slice(0, TITLE_WORDS).join('-').slice(0, TITLE_MAX_CHARS).replace(/-+$/g, '');
  return `inbox/${localDay(now)}-${title || 'note'}`;
}

export function checkMemoryPromise(parsed: PromiseTranscript, now: Date = new Date()): PromiseCheck {
  const lastUser = parsed.genuineUserTurnIndexes.at(-1);
  if (lastUser === undefined) return { status: 'no_promise' };
  let phrase: string | undefined;
  for (const turn of parsed.turns.slice(lastUser + 1)) {
    if (turn.role !== 'assistant') continue;
    const m = PROMISE_RE.exec(stripCode(turn.text.replace(/’/g, "'")));
    if (m) { phrase = m[0]; break; }
  }
  if (phrase === undefined) return { status: 'no_promise' };
  const wrote = parsed.toolCalls.some((c, i) => (parsed.toolCallTurnIndexes[i] ?? -1) > lastUser && isWrite(c));
  if (wrote) return { status: 'kept' };
  return { status: 'unkept', phrase, slug: promiseSlug(parsed.turns[lastUser]?.text ?? '', now) };
}
