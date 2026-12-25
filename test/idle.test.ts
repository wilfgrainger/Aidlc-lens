import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildIntent } from '../src/core/build';
import { BUILT_IN_STAGES } from '../src/core/catalog';
import { headline, splitAttention } from '../src/core/lead';
import { parseAudit, parseState } from '../src/core/parse';
import { loadSnapshot } from '../src/core/scan';

const MIN = 60_000;
const DAY = 1440;
const T0 = Date.parse('2026-01-01T10:00:00Z');
const iso = (min: number) => new Date(T0 + min * MIN).toISOString().replace('.000Z', 'Z');
const block = (min: number, event: string, fields: Record<string, string> = {}) =>
  `## x\n**Timestamp**: ${iso(min)}\n**Event**: ${event}\n${Object.entries(fields).map(([k, v]) => `**${k}**: ${v}`).join('\n')}\n\n---\n`;
const Stage = 'user-stories';
const stateText = (mark = '-') =>
  `# AI-DLC State Tracking\n\n## Stage Progress\n### INCEPTION PHASE\n- [${mark}] ${Stage} — EXECUTE\n\n## Current Status\n- **Current Stage**: ${Stage}\n- **Status**: Running\n`;

function build(events: string[], now: number, opts: { mark?: string; touched?: number } = {}) {
  return buildIntent(
    {
      dirName: '260101-x', path: '/p', statePath: '/p/aidlc-state.md', files: [], auditShards: 1, active: true,
      state: parseState(stateText(opts.mark)),
      events: parseAudit(events.join('\n'), 'a.md'),
      touchedAt: opts.touched === undefined ? undefined : T0 + opts.touched * MIN,
    },
    BUILT_IN_STAGES,
    T0 + now * MIN,
  );
}
const started = block(0, 'STAGE_STARTED', { Stage });
const say = (v: ReturnType<typeof build>) => headline(v, splitAttention(v).lead);

describe('time when nothing was happening', () => {
  it('does not credit the AI with 40 days because a project was left open', () => {
    const v = build([started, block(10, 'ARTIFACT_CREATED', { Stage })], 40 * DAY);
    expect(v.stages[0]).toMatchObject({ workMs: 10 * MIN, idleMs: (40 * DAY - 10) * MIN });
    expect(v.totals).toMatchObject({ workMs: 10 * MIN, idleMs: (40 * DAY - 10) * MIN });
    expect(v.quiet).toEqual({ since: T0 + 10 * MIN, ended: false });
    expect(say(v)).toMatchObject({ word: 'No sign of activity', title: 'User Stories', since: T0 + 10 * MIN });
  });

  it('keeps an old gap out of AI time once work carries on', () => {
    const v = build([started, block(5, 'ARTIFACT_CREATED', { Stage }), block(3000, 'STAGE_AWAITING_APPROVAL', { Stage })], 3007, { mark: '?' });
    expect(v.stages[0]).toMatchObject({ workMs: 5 * MIN, idleMs: 2995 * MIN, waitMs: 7 * MIN });
    expect(v.quiet).toBeUndefined();
  });

  it('stops the clock as soon as the AI session ends, and starts it when the session resumes', () => {
    const events = [started, block(4, 'SESSION_ENDED', { Reason: 'other' })];
    const stopped = build(events, 9);
    expect(stopped.stages[0]).toMatchObject({ workMs: 4 * MIN, idleMs: 5 * MIN });
    expect(stopped.quiet).toEqual({ since: T0 + 4 * MIN, ended: true });
    expect(say(stopped).word).toBe('The AI has stopped');

    const back = build([...events, block(20, 'SESSION_RESUMED')], 23);
    expect(back.stages[0]).toMatchObject({ workMs: 7 * MIN, idleMs: 16 * MIN });
    expect(say(back).word).toBe('AI is working');
  });

  it('knows a long quiet step is still running from the framework\'s heartbeat', () => {
    const events = [started, block(10, 'ARTIFACT_CREATED', { Stage })];
    expect(build(events, 50).quiet).toBeDefined();
    const v = build(events, 50, { touched: 35 });
    expect(v.quiet).toBeUndefined();
    expect(v.stages[0]).toMatchObject({ workMs: 50 * MIN, idleMs: 0 });
  });

  it('is not fooled by the heartbeat the framework writes as the session closes', () => {
    const v = build([started, block(4, 'SESSION_ENDED')], 9, { touched: 4.05 });
    expect(v.quiet).toEqual({ since: T0 + 4 * MIN, ended: true });
  });

  it('still counts an approval left overnight as waiting on people', () => {
    const v = build([started, block(5, 'STAGE_AWAITING_APPROVAL', { Stage }), block(6, 'SESSION_ENDED')], 900, { mark: '?' });
    expect(v.stages[0]).toMatchObject({ workMs: 5 * MIN, waitMs: 895 * MIN, idleMs: 0 });
    expect(v.quiet).toBeUndefined();
    expect(say(v).word).toBe('Waiting for your approval');
  });

  it('reads heartbeats by the time written inside them, which survives copying a project', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'aidlc-lens-idle-'));
    const rec = path.join(root, 'aidlc/spaces/default/intents/260101-x');
    mkdirSync(path.join(rec, 'audit'), { recursive: true });
    mkdirSync(path.join(rec, '.aidlc-engine/hooks-health'), { recursive: true });
    writeFileSync(path.join(rec, 'aidlc-state.md'), stateText());
    writeFileSync(path.join(rec, 'audit/a.md'), started);
    const beat = (name: string, min: number) => writeFileSync(path.join(rec, '.aidlc-engine/hooks-health', name), iso(min));
    beat('session-end.last', 100);
    const load = async () => (await loadSnapshot(root, { now: T0 + 105 * MIN })).intent!;
    expect((await load()).quiet).toEqual({ since: T0, ended: false });
    beat('reviewer-scope.last', 90);
    expect((await load()).quiet).toBeUndefined();
    rmSync(root, { recursive: true, force: true });
  });
});
