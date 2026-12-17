/**
 * `gbrain why`: post-connect dispatch for the served-memory report; the behavior lives in src/commands/why.ts.
 */
import type { BrainEngine } from '../../core/engine.ts';

export async function run(engine: BrainEngine, args: string[]): Promise<void> {
  const { runWhy } = await import('../../commands/why.ts');
  await runWhy(engine, args);
}
