import { agentLabel } from './catalog';
import type { TokenCount, Usage } from './types';

/**
 * Token use, read from the ledger AI-DLC keeps under Claude Code. Other harnesses do not write one.
 * Costs are AI-DLC's own estimates at list prices. Lens does no pricing of its own.
 */

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

function count(row: unknown): TokenCount {
  const t = obj(obj(row).tokens);
  return {
    read: num(t.input) + num(t.cacheCreate5m) + num(t.cacheCreate1h),
    reread: num(t.cacheRead),
    wrote: num(t.output),
    // The ledger holds 0 for a model it has no price for, which is not the same as free.
    usd: num(obj(row).usd) || undefined,
  };
}
const used = (c: TokenCount) => c.read + c.reread + c.wrote > 0;

/** One intent's share of the ledger, or undefined if the ledger has nothing for it. */
export function parseUsage(ledger: unknown, intentUuid?: string): Usage | undefined {
  if (!intentUuid) return undefined;
  const flow = obj(obj(obj(ledger).workflows)[`intent:${intentUuid}`]);
  const total = count(flow.totals);
  if (!used(total)) return undefined;
  const list = (group: unknown, name: (key: string) => string) =>
    Object.entries(obj(group))
      .map(([key, row]) => ({ name: name(key), ...count(row) }))
      .filter(used)
      .sort((a, b) => b.wrote - a.wrote);
  const models = list(flow.byModel, (k) => k);
  return {
    total,
    stages: Object.fromEntries(Object.entries(obj(flow.byStage)).map(([slug, row]) => [slug, count(obj(row).totals)] as const).filter(([, c]) => used(c))),
    agents: list(flow.byAgent, (k) => (k === 'main' ? 'Main AI' : agentLabel(k))),
    models,
    unpriced: models.filter((m) => m.usd === undefined).map((m) => m.name),
  };
}
