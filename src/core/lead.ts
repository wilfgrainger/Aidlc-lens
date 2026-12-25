import type { Artifact, AttentionItem, IntentView, StageView } from './types';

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

/** The document to open first: the one marked for review, else the overview, else the first output. */
export function firstToRead(files: Artifact[], unit?: string): Artifact | undefined {
  const list = files.filter((a) => !unit || a.unit === unit);
  const outs = list.filter((a) => a.kind === 'output');
  return list.find((a) => a.kind === 'key') ?? outs.find((a) => /^(architecture|overview|summary|README)\b/i.test(a.name)) ?? outs[0];
}

/** A running clock: minutes and seconds in the first hour, coarser after that. */
export function stopwatch(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  if (s < 3600) return `${Math.floor(s / 60)}:${pad(s % 60)}`;
  const h = Math.floor(s / 3600);
  return h < 48 ? `${h}h ${pad(Math.floor((s % 3600) / 60))}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

export interface Headline {
  /** The state in a phrase, such as "Waiting for your approval". */
  word: string;
  /** Which colour and icon to use: a stage status, or 'quiet'. */
  cls: string;
  title: string;
  sub: string;
  plain?: string;
  since?: number;
  sinceLabel?: string;
  stage?: StageView;
}

/** The state of the workflow in one phrase, one title and one sentence. */
export function headline(it: IntentView, lead?: AttentionItem): Headline {
  const find = (slug?: string) => (slug ? it.stages.find((s) => s.slug === slug) : undefined);
  const cur = find(it.currentStage);
  const stage = find(lead?.stage) ?? cur;
  const title = stage?.name ?? it.label;
  if (it.status === 'creating') return { word: 'Being set up', cls: 'pending', title: it.label, sub: 'The workflow is being created.' };
  if (it.status === 'complete') return { word: 'Workflow complete', cls: 'done', title: it.label, sub: `${it.done} stages finished.` };
  if (it.status === 'archived') return { word: 'Archived', cls: 'pending', title: it.label, sub: 'This intent is no longer active.' };
  if (it.status === 'parked') return { word: 'Parked', cls: 'awaiting', title, stage, sub: 'Paused on purpose. Resume it from the AI chat with /aidlc.', since: lead?.since, sinceLabel: 'parked' };
  if (lead?.kind === 'approval') {
    const what = lead.title.replace(/^Approve /, '');
    return { word: 'Waiting for your approval', cls: 'awaiting', title: what.charAt(0).toUpperCase() + what.slice(1), stage, plain: stage?.plain, sub: 'The AI has stopped. Read the output, then approve it or ask for changes in the AI chat.', since: lead.since, sinceLabel: 'waiting' };
  }
  if (lead?.kind === 'ask') return { word: 'Waiting for your answer', cls: 'awaiting', title: lead.title, stage, sub: `Asked in ${stage?.name ?? 'this workflow'}. Answer in the AI chat.`, since: lead.since, sinceLabel: 'waiting' };
  if (it.quiet) {
    const about = { cls: 'quiet', title, stage, plain: stage?.plain, since: it.quiet.since };
    return it.quiet.ended
      ? { ...about, word: 'The AI has stopped', sub: 'Its session ended before this stage was finished. Carry on in the AI chat with /aidlc.', sinceLabel: 'stopped' }
      : { ...about, word: 'No sign of activity', sub: 'Nothing has been recorded for a while. Check the AI chat: it may have stopped, or be waiting for you there.', sinceLabel: 'quiet' };
  }
  if (!cur) return { word: 'Running', cls: 'active', title, sub: it.nextAction ?? '' };
  const running = cur.segments.find((g) => g.open && g.kind === 'work');
  const clock = { stage: cur, plain: cur.plain, since: running?.from, sinceLabel: 'working' };
  if (cur.status === 'revising') return { word: 'Being reworked', cls: 'revising', title, sub: `${cur.agent ?? 'The AI'} is changing this after feedback. Nothing needs you right now.`, ...clock };
  if (cur.status === 'done') return { word: 'Approved, moving on', cls: 'done', title, stage: cur, plain: cur.plain, sub: it.nextStage ? `Next: ${find(it.nextStage)?.name ?? it.nextStage}.` : '' };
  return { word: 'AI is working', cls: 'active', title, sub: 'Nothing needs you right now.', ...clock };
}
