import type { AttentionItem, IntentView } from './types';

/**
 * Splits what needs attention into the one thing to put front and centre, and everything else.
 * Each item appears in exactly one of the two, so a screen never says the same thing twice.
 */
export function splitAttention(it: IntentView): { lead?: AttentionItem; rest: AttentionItem[] } {
  const all = it.attention;
  let lead: AttentionItem | undefined;
  if (it.status === 'parked') lead = all.find((a) => a.kind === 'parked');
  else if (it.status !== 'complete' && it.status !== 'archived') {
    const stops = all.filter((a) => a.kind === 'approval' || a.kind === 'ask');
    lead =
      stops.find((a) => a.stage === it.currentStage) ??
      stops[0] ??
      all.find((a) => a.kind === 'revising' && a.stage === it.currentStage);
  }
  return { lead, rest: all.filter((a) => a !== lead) };
}

/** A running clock: minutes and seconds in the first hour, coarser after that. */
export function stopwatch(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  if (s < 3600) return `${Math.floor(s / 60)}:${pad(s % 60)}`;
  const h = Math.floor(s / 3600);
  return h < 48 ? `${h}h ${pad(Math.floor((s % 3600) / 60))}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}
