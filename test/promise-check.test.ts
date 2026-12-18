/**
 * Memory promises: an assistant turn that says "I'll remember" must carry a
 * write in the same turn. checkMemoryPromise is pure and deterministic (zero
 * LLM): it reads the parsed transcript only.
 */
import { describe, test, expect } from 'bun:test';
import { checkMemoryPromise, promiseSlug, type PromiseTranscript } from '../src/core/facts/promise-check.ts';

const NOW = new Date(2026, 11, 18, 9, 30); // local 2026-12-18

interface Call { name: string; input?: unknown; ok?: boolean; at: number }

function transcript(
  turns: Array<{ role: 'user' | 'assistant'; text: string; genuine?: boolean }>,
  calls: Call[] = [],
): PromiseTranscript {
  return {
    turns: turns.map(t => ({ role: t.role, text: t.text })),
    genuineUserTurnIndexes: turns.flatMap((t, i) => (t.role === 'user' && t.genuine !== false ? [i] : [])),
    toolCalls: calls.map(c => ({ name: c.name, input: c.input ?? {}, ...(c.ok === undefined ? {} : { result: { ok: c.ok } }) })),
    toolCallTurnIndexes: calls.map(c => c.at),
  };
}

const ASK = 'Remember that acme-example customers pay by bank card.';

describe('checkMemoryPromise', () => {
  test('an English promise with no write in the turn is unkept, with a dated inbox slug', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'user', text: ASK },
      { role: 'assistant', text: "Got it, I'll remember that." },
    ]), NOW);
    expect(r.status).toBe('unkept');
    if (r.status !== 'unkept') return;
    expect(r.phrase.toLowerCase()).toBe("i'll remember");
    expect(r.slug).toBe('inbox/2026-12-18-remember-that-acme-example-customers-pay-by-bank-card');
  });

  test('a French promise is found too', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'user', text: 'Retiens que acme-example paie par carte.' },
      { role: 'assistant', text: "C'est noté, je m'en souviendrai." },
    ]), NOW);
    expect(r.status).toBe('unkept');
  });

  test('typographic apostrophes count: I’ll remember', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'user', text: ASK },
      { role: 'assistant', text: 'Sure. I’ll remember it.' },
    ]), NOW);
    expect(r.status).toBe('unkept');
  });

  test('an MCP capture call after the user turn keeps the promise', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'user', text: ASK },
      { role: 'assistant', text: '[tool: mcp__gbrain__capture]' },
      { role: 'user', text: '[tool result]', genuine: false },
      { role: 'assistant', text: "Saved. I'll remember that." },
    ], [{ name: 'mcp__gbrain__capture', at: 1, ok: true }]), NOW);
    expect(r.status).toBe('kept');
  });

  test('each write verb counts: remember, put_page, put_pages, append_page, edit_page', () => {
    for (const name of ['mcp__gbrain__remember', 'mcp__gbrain__put_page', 'mcp__gbrain__put_pages', 'mcp__gbrain__append_page', 'mcp__gbrain__edit_page', 'remember']) {
      const r = checkMemoryPromise(transcript([
        { role: 'user', text: ASK },
        { role: 'assistant', text: "I'll remember that." },
      ], [{ name, at: 1 }]), NOW);
      expect(r.status, name).toBe('kept');
    }
  });

  test('gbrain remember run through Bash keeps the promise', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'user', text: ASK },
      { role: 'assistant', text: "I'll remember that." },
    ], [{ name: 'Bash', input: { command: 'gbrain remember "acme-example pays by card" --provenance chat' }, at: 1 }]), NOW);
    expect(r.status).toBe('kept');
  });

  test('a Bash call that is not a gbrain write does not count', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'user', text: ASK },
      { role: 'assistant', text: "I'll remember that." },
    ], [{ name: 'Bash', input: { command: 'echo gbrain remember later' }, at: 1 }]), NOW);
    expect(r.status).toBe('unkept');
  });

  test('a read tool with a write-like suffix does not count (get_page, recall)', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'user', text: ASK },
      { role: 'assistant', text: "I'll remember that." },
    ], [{ name: 'mcp__gbrain__get_page', at: 1 }, { name: 'mcp__gbrain__recall', at: 1 }]), NOW);
    expect(r.status).toBe('unkept');
  });

  test('a write made before the last user message does not keep a new promise', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'user', text: 'Remember my office is in Lyon.' },
      { role: 'assistant', text: 'Saved.' },
      { role: 'user', text: ASK },
      { role: 'assistant', text: "I'll remember that." },
    ], [{ name: 'mcp__gbrain__remember', at: 1 }]), NOW);
    expect(r.status).toBe('unkept');
  });

  test('a write whose result is an error does not keep the promise', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'user', text: ASK },
      { role: 'assistant', text: "I'll remember that." },
    ], [{ name: 'mcp__gbrain__capture', at: 1, ok: false }]), NOW);
    expect(r.status).toBe('unkept');
  });

  test('a promise quoted in code is ignored', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'user', text: 'What does the bot reply?' },
      { role: 'assistant', text: 'It prints `I\'ll remember that` and then:\n```\nI will remember\n```' },
    ]), NOW);
    expect(r.status).toBe('no_promise');
  });

  test('"Done — noted." alone is not a promise', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'user', text: ASK },
      { role: 'assistant', text: 'Done — noted.' },
    ]), NOW);
    expect(r.status).toBe('no_promise');
  });

  test('a promise only in an older assistant turn is not this turn\'s promise', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'user', text: ASK },
      { role: 'assistant', text: "I'll remember that." },
      { role: 'user', text: 'What time is it in Tokyo?' },
      { role: 'assistant', text: 'It is 18:30 in Tokyo.' },
    ]), NOW);
    expect(r.status).toBe('no_promise');
  });

  test('no genuine user turn: no promise to check', () => {
    const r = checkMemoryPromise(transcript([
      { role: 'assistant', text: "I'll remember that." },
    ]), NOW);
    expect(r.status).toBe('no_promise');
  });
});

describe('promiseSlug', () => {
  test('accents fold, punctuation drops, and the title keeps the first eight words', () => {
    expect(promiseSlug('Retiens : les clients paient désormais par carte bancaire, et aussi en espèces !', NOW))
      .toBe('inbox/2026-12-18-retiens-les-clients-paient-desormais-par-carte-bancaire');
  });

  test('an empty or symbol-only message falls back to "note"', () => {
    expect(promiseSlug('', NOW)).toBe('inbox/2026-12-18-note');
    expect(promiseSlug('!!! ???', NOW)).toBe('inbox/2026-12-18-note');
  });

  test('a very long word is capped so the slug stays short', () => {
    const slug = promiseSlug('x'.repeat(500), NOW);
    expect(slug.startsWith('inbox/2026-12-18-')).toBe(true);
    expect(slug.length).toBeLessThanOrEqual('inbox/2026-12-18-'.length + 60);
  });

  test('the date is the local day, zero-padded', () => {
    expect(promiseSlug('hello', new Date(2027, 0, 5, 23, 59))).toBe('inbox/2027-01-05-hello');
  });
});
