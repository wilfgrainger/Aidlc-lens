import { quietSpells, type Sign, withoutQuiet } from './activity';
import { agentLabel, phaseName, PHASES, titleFromSlug } from './catalog';
import { firstToRead } from './lead';
import type { AuditEvent, ParsedState } from './parse';
import { answerInWords, answersByNumber, parseTime, questionNumbers } from './parse';
import type {
  Artifact,
  ArtifactKind,
  AttentionItem,
  Diagram,
  Finding,
  FeedItem,
  IntentView,
  PhaseView,
  QuestionItem,
  Segment,
  StageDef,
  StageView,
} from './types';

export interface RawFile {
  /** Absolute path. */
  path: string;
  /** Path relative to the record folder, forward slashes. */
  rec: string;
  /** Path relative to the workspace folder. */
  rel: string;
  mtime: number;
  size: number;
  questions?: { total: number; open: number; firstOpenLine?: number; items: QuestionItem[] };
  diagrams?: Diagram[];
  findings?: Finding[];
  /** Set for files that live outside the record (the shared code knowledge base). */
  stage?: string;
}

export interface RawIntent {
  dirName: string;
  path: string;
  statePath: string;
  state: ParsedState;
  events: AuditEvent[];
  files: RawFile[];
  auditShards: number;
  request?: string;
  registryStatus?: string;
  registryScope?: string;
  /** When the framework's own hooks last ran. Newer than the audit trail during a long step. */
  touchedAt?: number;
  active: boolean;
}

const FILE_ALIASES: Record<string, string> = {
  'build-test-results': 'test-results',
  'load-test-results': 'test-results',
};

const displaySlug = (dirName: string) => dirName.replace(/^\d{6}-/, '');

function classify(file: RawFile, defs: Map<string, StageDef>): Artifact | null {
  const parts = file.rec.split('/');
  const name = parts[parts.length - 1];
  const base = name.replace(/\.[^.]+$/, '');
  const make = (kind: ArtifactKind, stage?: string, unit?: string): Artifact => ({
    name,
    path: file.path,
    rel: file.rel,
    kind,
    stage,
    unit,
    mtime: file.mtime,
    size: file.size,
    questions: file.questions,
    diagrams: file.diagrams,
    findings: file.findings,
  });

  if (file.stage) return make('output', file.stage);
  if (parts[0] === 'verification') return make('check');
  if (parts.length < 2) return null; // record-level bookkeeping files

  let idx = -1;
  for (let i = parts.length - 2; i >= 1; i--) {
    if (defs.has(parts[i])) {
      idx = i;
      break;
    }
  }
  if (idx < 0) return make('other');
  const stage = parts[idx];
  const def = defs.get(stage)!;
  const unit = parts[0] === 'construction' && idx === 2 ? parts[1] : undefined;
  const inner = parts.slice(idx + 1);

  if (inner[0] === 'reviews') return make('review', stage, unit);
  if (/-timestamp$/.test(base)) return null; // marker files carry no content worth reading
  if (/-questions$/.test(base)) return make('questions', stage, unit);
  if (base === 'memory') return make('notes', stage, unit);
  const names = [...def.produces, ...def.optional].map((p) => FILE_ALIASES[p] ?? p);
  if (def.reviewArtifact && (FILE_ALIASES[def.reviewArtifact] ?? def.reviewArtifact) === base) return make('key', stage, unit);
  if (names.includes(base)) return make('output', stage, unit);
  return make('other', stage, unit);
}

/** Something a person decided, as opposed to housekeeping or something the AI did. */
export const isDecision = (x: FeedItem) => !x.routine && ['question', 'decision', 'approved', 'rejected'].includes(x.kind);

const KIND_ORDER: Record<ArtifactKind, number> = { key: 0, output: 1, questions: 2, review: 3, check: 4, notes: 5, other: 6 };

interface Timing {
  startedAt?: number;
  completedAt?: number;
  agent?: string;
  segments: Segment[];
  revisions: number;
  lastFeedback?: string;
  review?: StageView['review'];
}

const short = (s: string | undefined, n = 280) => {
  if (!s) return undefined;
  const t = s.trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t || undefined;
};

export function buildIntent(raw: RawIntent, catalog: StageDef[], now: number): IntentView {
  const { state, events } = raw;
  const f = (k: string) => state.fields.get(k) || undefined;
  const defs = new Map(catalog.map((d) => [d.slug, d]));

  // Stages named in the state file but unknown to the catalog (plugins, newer versions).
  for (const row of state.rows) {
    if (!defs.has(row.slug)) {
      defs.set(row.slug, {
        slug: row.slug,
        number: '',
        name: titleFromSlug(row.slug),
        phase: row.phase || 'inception',
        lead: '',
        support: [],
        produces: [],
        optional: [],
        requires: [],
        perUnit: false,
        conditional: false,
      });
    }
  }

  const workflowStatus = (f('Status') ?? '').toLowerCase();
  const parkedAt = f('Parked');
  const parked = parkedAt ? { at: parseTime(parkedAt), stage: f('Parked At Stage'), by: f('Parked By') } : undefined;
  const running = workflowStatus === 'running' && !parked;
  const lastEventAt = events.length ? events[events.length - 1].at : undefined;
  const openEnd = running ? now : (lastEventAt ?? now);

  /* ----- timings and the decision feed, from the audit trail ----- */
  const timing = new Map<string, Timing>();
  const t = (slug: string): Timing => {
    let v = timing.get(slug);
    if (!v) timing.set(slug, (v = { segments: [], revisions: 0 }));
    return v;
  };
  const close = (tm: Timing, at: number) => {
    const last = tm.segments[tm.segments.length - 1];
    if (last?.open) {
      last.to = Math.max(at, last.from);
      last.open = false;
    }
  };
  const open = (tm: Timing, kind: Segment['kind'], at: number) => {
    const last = tm.segments[tm.segments.length - 1];
    if (last?.open && last.kind === kind) return;
    close(tm, at);
    tm.segments.push({ kind, from: at, to: at, open: true });
  };

  const gates = new Map<string, { stage: string; unit?: string; since: number; artifacts?: string; checkpoint?: string }>();
  const asks = new Map<string, { stage?: string; unit?: string; at: number; text: string; options: string[]; approval: boolean; routine: boolean; checkpoint?: string }>();
  const dropAsks = (stage?: string, unit?: string) => {
    for (const [id, q] of asks) if (q.stage === stage && (!unit || q.unit === unit)) asks.delete(id);
  };
  const sensors = new Map<string, { passed: number; failed: number }>();
  // Approvals do not always repeat the stage, so fall back to closing every gate for that unit.
  const closeGate = (key: string, unit?: string) => {
    if (gates.delete(key) || !unit) return;
    for (const [k, g] of gates) if (g.unit === unit) gates.delete(k);
  };
  const feed: FeedItem[] = [];
  /** The questions meant, when the trail records only their numbers ("Q1-Q11") and the wording is in a file. */
  const named = (text: string, stage?: string, unit?: string) => {
    const numbers = questionNumbers(text);
    const file = numbers && stage ? raw.files.find((q) => q.questions && [stage, unit].every((x) => !x || q.rec.split('/').includes(x))) : undefined;
    const items = file?.questions?.items.filter((i) => i.q && i.n !== undefined && numbers!.includes(i.n)) ?? [];
    return items.length ? { path: file!.path, items } : undefined;
  };
  const stageName = (slug?: string) => (slug ? (defs.get(slug)?.name ?? titleFromSlug(slug)) : '');

  for (const e of events) {
    const x = e.fields;
    const stage = x['Stage'] || x['Stage slug'] || undefined;
    const unit = x['Unit'] || undefined;
    const key = `${stage ?? ''}|${unit ?? ''}`;
    const who = x['Git Name'] || undefined;
    const push = (item: Omit<FeedItem, 'at' | 'stage' | 'unit'>) => feed.push({ at: e.at, stage, unit, ...item });

    switch (e.event) {
      case 'WORKFLOW_STARTED':
        push({ kind: 'workflow', title: 'Workflow started', detail: short(x['Request']) });
        break;
      case 'WORKFLOW_COMPLETED':
        push({ kind: 'workflow', title: 'Workflow completed', detail: short(x['Details']) });
        break;
      case 'WORKFLOW_PARKED':
        push({ kind: 'parked', title: 'Workflow parked', detail: stage ? `At ${stageName(stage)}` : undefined });
        break;
      case 'WORKFLOW_UNPARKED':
        push({ kind: 'parked', title: 'Workflow resumed' });
        break;
      case 'STAGE_STARTED': {
        if ((x['Workflow'] ?? '').startsWith('single-stage:') || !stage) break;
        const tm = t(stage);
        tm.startedAt ??= e.at;
        if (x['Agent']) tm.agent = x['Agent'];
        open(tm, 'work', e.at);
        push({ kind: 'stage', title: `${stageName(stage)} started`, who: agentLabel(x['Agent']) || undefined });
        break;
      }
      case 'SENSOR_PASSED':
      case 'SENSOR_FAILED': {
        const slug = x['Stage slug'] || stage;
        if (!slug) break;
        const n = sensors.get(slug) ?? { passed: 0, failed: 0 };
        n[e.event === 'SENSOR_PASSED' ? 'passed' : 'failed']++;
        sensors.set(slug, n);
        break;
      }
      case 'STAGE_AWAITING_APPROVAL':
        if (!stage) break;
        dropAsks(stage, unit);
        open(t(stage), 'wait', e.at);
        gates.set(key, { stage, unit, since: e.at, artifacts: x['Artifacts'] });
        break;
      case 'GATE_APPROVED':
        if (!stage) break;
        close(t(stage), e.at);
        closeGate(key, unit);
        dropAsks(stage, unit);
        push({
          kind: 'approved',
          title: `${stageName(stage)} approved`,
          detail: short(x['User Input'] || x['Person Reply']),
          who,
        });
        break;
      case 'GATE_REJECTED': {
        if (!stage) break;
        closeGate(key, unit);
        dropAsks(stage, unit);
        // Jumps and redos reopen a stage with a synthetic rejection. Nobody sent it back.
        if (x['Reopen'] || x['Recovered']) {
          close(t(stage), e.at);
          if (x['Reopen']) push({ kind: 'skipped', title: `${stageName(stage)} reopened`, detail: unit ? `Unit ${unit}` : undefined });
          break;
        }
        const tm = t(stage);
        tm.revisions++;
        tm.lastFeedback = short(x['Feedback'], 600);
        open(tm, 'work', e.at);
        push({ kind: 'rejected', title: `${stageName(stage)} sent back`, detail: short(x['Feedback'], 600), who });
        break;
      }
      case 'STAGE_COMPLETED':
        if (!stage) break;
        close(t(stage), e.at);
        dropAsks(stage);
        t(stage).completedAt = e.at;
        break;
      case 'STAGE_SKIPPED':
        if (!stage) break;
        close(t(stage), e.at);
        gates.delete(key);
        push({ kind: 'skipped', title: `${stageName(stage)} skipped`, detail: short(x['Reason']) });
        break;
      case 'STAGE_JUMPED':
        if (x['Source']) {
          close(t(x['Source']), e.at);
          for (const [k, g] of gates) if (g.stage === x['Source']) gates.delete(k);
        }
        push({ kind: 'skipped', title: `Jumped to ${stageName(x['Target']) || x['Target'] || 'another stage'}`, detail: short(x['Source'] ? `From ${stageName(x['Source'])}` : undefined) });
        break;
      case 'DECISION_RECORDED': {
        // Despite the name, this is the framework recording a question it has just put to the person.
        const type = x['Question Type'] ?? '';
        if (stage) {
          for (const [id, q] of asks) if (q.stage === stage && q.unit === unit) asks.delete(id); // one question at a time
          open(t(stage), 'wait', e.at);
        }
        asks.set(x['Question Id'] || `${e.at}:${e.pos}`, {
          stage,
          unit,
          at: e.at,
          text: x['Decision'] || x['Checkpoint'] || 'A question',
          options: (x['Options'] ?? '').split(',').map((o) => o.trim()).filter(Boolean),
          approval: /^(unit-checkpoint|swarm-batch)$/.test(type) || /unit approval/i.test(x['Checkpoint'] ?? ''),
          // These ask how to run the workflow, not what to build.
          routine: /^(answer-mode|summary-confirmation)$/.test(type) || /summary confirmation/i.test(x['Checkpoint'] ?? ''),
          checkpoint: x['Checkpoint'] || undefined,
        });
        break;
      }
      case 'QUESTION_ANSWERED':
      case 'SUMMARY_CONFIRMATION_RECORDED': {
        // Answers do not name their question, so pair each with the question open on that stage.
        const hit = [...asks].reverse().find(([, q]) => q.stage === stage && (!unit || q.unit === unit));
        if (hit) asks.delete(hit[0]);
        if (stage) open(t(stage), 'work', e.at);
        const answer = x['Details'] || x['Person Reply'];
        const meant = hit && named(hit[1].text, stage, unit);
        if (meant && answer) {
          const each = answersByNumber(answer);
          const given = (i: QuestionItem) => each.get(i.n!) ?? (meant.items.length === 1 ? answer : undefined);
          const known = meant.items.filter(given);
          for (const i of known) push({ kind: 'decision', title: i.q, detail: short(answerInWords(given(i)!, i.options), 600), who, options: i.options.length ? i.options.map((o) => o.text) : undefined });
          if (known.length) break;
        }
        push({
          kind: hit && hit[1].options.length ? 'decision' : 'question',
          title: hit ? hit[1].text : 'Answer recorded',
          detail: short(answer, 600),
          who: who ?? (x['Answer Source'] ? 'chosen by the AI' : undefined),
          options: hit && hit[1].options.length ? hit[1].options : undefined,
          routine: hit?.[1].routine || e.event === 'SUMMARY_CONFIRMATION_RECORDED' || undefined,
        });
        break;
      }
      case 'REVIEW_COMPLETED':
        if (stage) t(stage).review = { reviewer: agentLabel(x['Reviewer']), verdict: x['Verdict'] ?? '', iteration: x['Iteration'] ?? '', at: e.at };
        push({
          kind: 'review',
          title: `Review: ${x['Verdict'] === 'READY' ? 'ready' : x['Verdict'] === 'NOT-READY' ? 'not ready' : (x['Verdict'] ?? 'done')}`,
          detail: stage ? stageName(stage) : undefined,
          who: agentLabel(x['Reviewer']) || undefined,
        });
        break;
      case 'UNIT_STARTED':
      case 'UNIT_RESUMED':
        if (stage) {
          t(stage).startedAt ??= e.at;
          open(t(stage), 'work', e.at);
        }
        if (unit && e.event === 'UNIT_STARTED') push({ kind: 'unit', title: `Unit ${unit} started` });
        break;
      case 'UNIT_PAUSED':
        if (stage) close(t(stage), e.at);
        break;
      case 'UNIT_COMPLETED':
        if (stage) close(t(stage), e.at);
        if (unit) push({ kind: 'unit', title: `Unit ${unit} completed` });
        break;

    }
  }
  for (const tm of timing.values()) {
    const last = tm.segments[tm.segments.length - 1];
    if (last?.open) last.to = Math.max(openEnd, last.from);
  }

  /* ----- take out the time when nothing was happening ----- */
  const signs: Sign[] = events.map((e) => ({ at: e.at, ended: e.event === 'SESSION_ENDED' }));
  const lastSign = signs[signs.length - 1];
  // The framework writes a heartbeat as a session closes, so one that close to the end is not new activity.
  if (raw.touchedAt && raw.touchedAt <= openEnd && lastSign && raw.touchedAt > lastSign.at + (lastSign.ended ? 60_000 : 0)) signs.push({ at: raw.touchedAt });
  const spells = quietSpells(signs, openEnd);
  for (const tm of timing.values()) tm.segments = withoutQuiet(tm.segments, spells);
  const lastSpell = spells[spells.length - 1];

  /* ----- files on disk ----- */
  const byStage = new Map<string, Artifact[]>();
  const loose: Artifact[] = [];
  const rowStatus = new Map(state.rows.map((r) => [r.slug, r.status]));
  for (const file of raw.files) {
    if (file.stage && (rowStatus.get(file.stage) ?? 'excluded') === 'excluded') continue;
    const a = classify(file, defs);
    if (!a) continue;
    if (a.stage) {
      const list = byStage.get(a.stage) ?? [];
      list.push(a);
      byStage.set(a.stage, list);
    } else if (a.kind === 'check') loose.push(a);
  }
  for (const list of byStage.values()) {
    // A document that a question sends people to is one to read, even if the framework doesn't list it.
    const pointedTo = new Set(list.flatMap((a) => a.questions?.items.map((i) => i.see) ?? []));
    for (const a of list) if (a.kind === 'other' && pointedTo.has(a.name)) a.kind = 'output';
    list.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.unit ?? '').localeCompare(b.unit ?? '') || a.name.localeCompare(b.name));
  }

  /* ----- stages, in the order the state file lists them ----- */
  const current = f('Current Stage');
  const unitStageNow = f('Unit Stage');
  const stages: StageView[] = state.rows.map((row) => {
    const def = defs.get(row.slug)!;
    const tm = timing.get(row.slug);
    let status = row.status;
    // Older state files leave the current stage's box empty.
    // With unit-by-unit construction, Current Stage stays on the first unit stage while Unit Stage moves.
    if (status === 'pending' && (row.slug === current || row.slug === unitStageNow) && workflowStatus === 'running') status = 'active';
    const artifacts = byStage.get(row.slug) ?? [];
    const segments = tm?.segments ?? [];
    const sum = (kind: Segment['kind']) => segments.filter((s) => s.kind === kind).reduce((n, s) => n + (s.to - s.from), 0);
    const lastWait = [...segments].reverse().find((s) => s.kind === 'wait' && s.open);
    return {
      ...def,
      phase: row.phase || def.phase,
      status,
      skipReason: row.skipReason,
      startedAt: tm?.startedAt,
      completedAt: tm?.completedAt,
      agent: agentLabel(tm?.agent) || agentLabel(def.lead) || undefined,
      segments,
      workMs: sum('work'),
      waitMs: sum('wait'),
      idleMs: sum('idle'),
      revisions: tm?.revisions ?? 0,
      waitingSince: status === 'awaiting' ? (lastWait?.from ?? gates.get(`${row.slug}|`)?.since) : undefined,
      lastFeedback: tm?.lastFeedback,
      review: tm?.review,
      checks: sensors.get(row.slug),
      artifacts,
      openQuestions: artifacts.reduce((n, a) => n + (a.questions?.open ?? 0), 0),
    };
  });

  /* ----- phases ----- */
  const phaseIds: string[] = [];
  for (const s of stages) if (!phaseIds.includes(s.phase)) phaseIds.push(s.phase);
  phaseIds.sort((a, b) => {
    const ia = PHASES.findIndex((p) => p.id === a);
    const ib = PHASES.findIndex((p) => p.id === b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const isPlanned = (s: StageView) => s.status !== 'excluded';
  const isDone = (s: StageView) => s.status === 'done' || s.status === 'skipped';
  const phases: PhaseView[] = phaseIds.map((id) => {
    const mine = stages.filter((s) => s.phase === id);
    return {
      id,
      name: phaseName(id),
      status: state.phaseStatus.get(id) ?? '',
      stages: mine.map((s) => s.slug),
      done: mine.filter((s) => isPlanned(s) && isDone(s)).length,
      planned: mine.filter(isPlanned).length,
    };
  });

  /* ----- what needs a person ----- */
  const attention: AttentionItem[] = [];
  if (parked) {
    attention.push({
      kind: 'parked',
      title: 'This workflow is parked',
      detail: [parked.stage && `at ${stageName(parked.stage)}`, parked.by && `by ${parked.by}`].filter(Boolean).join(' ') || undefined,
      since: parked.at,
      stage: parked.stage,
    });
  }
  const bestFile = (s?: StageView, unit?: string) => firstToRead(s?.artifacts ?? [], unit);
  const seenGate = new Set<string>();
  for (const s of stages) {
    if (s.status === 'awaiting') {
      seenGate.add(`${s.slug}|`);
      attention.push({
        kind: 'approval',
        title: `Approve ${s.name}`,
        detail: 'Read the output, then approve it or ask for changes in the AI chat.',
        stage: s.slug,
        since: s.waitingSince,
        path: bestFile(s)?.path,
      });
    }
  }
  // Team unit gates are recorded only in the audit trail, not on the stage row.
  for (const [key, g] of gates) {
    if (seenGate.has(key) || !g.unit) continue;
    const s = stages.find((st) => st.slug === g.stage);
    if (!s || s.status === 'done' || s.status === 'skipped') continue;
    attention.push({
      kind: 'approval',
      title: `Approve ${s.name} for ${g.unit}`,
      stage: g.stage,
      unit: g.unit,
      since: g.since,
      path: bestFile(s, g.unit)?.path,
    });
  }
  const beingAsked = new Map<string, number>();
  for (const q of asks.values()) {
    const s = stages.find((st) => st.slug === q.stage);
    if (s && (s.status === 'done' || s.status === 'skipped' || s.status === 'awaiting')) continue;
    if (q.approval) {
      attention.push({
        kind: 'approval',
        title: q.unit ? `Approve unit ${q.unit}` : `Approve ${s?.name ?? 'this checkpoint'}`,
        detail: `${q.checkpoint ?? 'Checkpoint'}${s ? ` at ${s.name}` : ''}. Answer in the AI chat.`,
        stage: q.stage,
        unit: q.unit,
        since: q.at,
        path: bestFile(s, q.unit)?.path,
      });
    } else {
const meant = named(q.text, q.stage, q.unit);
      const open = meant?.items.filter((i) => !i.a) ?? [];
      const one = open.length === 1 ? open[0] : undefined;
      if (meant) beingAsked.set(meant.path, open.length);
      const doc = one?.see ? s?.artifacts.find((a) => a.name === one.see) : undefined;
      attention.push({
        kind: 'ask',
        title: one ? one.q : open.length ? `${open.length} questions to answer` : q.text,
        detail: s ? `The AI is asking, in ${s.name}. Answer in the AI chat.` : 'The AI is asking. Answer in the AI chat.',
        points: one ? one.options.map((o) => o.text) : open.length ? undefined : q.options,
        questions: open.length > 1 ? open : undefined,
        stage: q.stage,
        unit: q.unit,
        since: q.at,
        path: doc?.path ?? (open.length ? meant!.path : undefined),
        line: doc ? undefined : open[0]?.line,
      });
    }
  }
  for (const s of stages) {
    if (s.status === 'revising') {
      attention.push({ kind: 'revising', title: `${s.name} is being reworked`, detail: s.lastFeedback, stage: s.slug });
    }
    if (s.status === 'done' || s.status === 'skipped' || s.status === 'excluded') continue;
    for (const a of s.artifacts) {
      // Questions the AI is asking right now have been listed above.
      if (a.questions && a.questions.open > (beingAsked.get(a.path) ?? 0)) {
        attention.push({
          kind: 'questions',
          title: `${a.questions.open} unanswered question${a.questions.open === 1 ? '' : 's'} in ${s.name}`,
          detail: a.unit ? `Unit ${a.unit}` : undefined,
          points: a.questions.items.filter((i) => !i.a && i.q).slice(0, 3).map((i) => i.q),
          stage: s.slug,
          unit: a.unit,
          path: a.path,
          line: a.questions.firstOpenLine,
        });
      }
    }
    if (s.review?.verdict === 'NOT-READY' && s.status !== 'revising') {
      const latest = new Map<string | undefined, Artifact>();
      for (const a of s.artifacts) if (a.kind === 'review' && a.name.localeCompare(latest.get(a.unit)?.name ?? '', undefined, { numeric: true }) > 0) latest.set(a.unit, a);
      const doubts = [...latest.values()].filter((a) => a.findings?.length);
      const open = doubts.flatMap((a) => a.findings!);
      const counts = [...new Set(open.map((f) => f.severity.toLowerCase()))].map((v) => `${open.filter((f) => f.severity.toLowerCase() === v).length} ${v}`);
      attention.push({
        kind: 'review',
        title: `${s.review.reviewer || 'Reviewer'} says ${s.name} is not ready`,
        detail: open.length ? `${open.length} point${open.length === 1 ? '' : 's'} still open: ${counts.join(', ')}` : undefined,
        points: open.length ? open.map((f) => f.text) : undefined,
        stage: s.slug,
        since: s.review.at,
        path: doubts[0]?.path,
      });
    }
  }

  const done = stages.filter((s) => isPlanned(s) && isDone(s)).length;
  const planned = stages.filter(isPlanned).length;
  const outputs = stages.reduce((n, s) => n + s.artifacts.filter((a) => a.kind === 'key' || a.kind === 'output').length, 0);
  const registry = (raw.registryStatus ?? '').toLowerCase();
  const status: IntentView['status'] = state.stub
    ? 'creating'
    : workflowStatus === 'archived' || registry === 'archived'
      ? 'archived'
      : workflowStatus === 'completed' || registry === 'complete'
        ? 'complete'
        : parked
          ? 'parked'
          : workflowStatus === 'running'
            ? 'running'
            : 'unknown';
  const unitStage = f('Unit Stage');
  const waiting = attention.some((a) => a.kind === 'approval' || a.kind === 'ask');

  return {
    dirName: raw.dirName,
    label: titleFromSlug(displaySlug(raw.dirName)),
    request: raw.request,
    // A plan tailored to the work has its own name; the scope is then only the ready-made plan it started from.
    scope: f('Plan') ?? f('Scope') ?? raw.registryScope,
    status,
    active: raw.active,
    done,
    planned,
    currentStage: status === 'running' || status === 'parked' ? (unitStage && defs.has(unitStage) ? unitStage : current) : undefined,
    waiting,
    quiet: status === 'running' && !waiting && lastSpell?.to === openEnd ? { since: lastSpell.from, ended: lastSpell.ended } : undefined,
    updatedAt: parseTime(f('Last Updated')) ?? lastEventAt,
    path: raw.path,
    statePath: raw.statePath,
    project: f('Project'),
    projectType: f('Project Type'),
    depth: f('Depth'),
    testStrategy: f('Test Strategy'),
    startedAt: parseTime(f('Start Date')) ?? events.find((e) => e.event === 'WORKFLOW_STARTED')?.at,
    lifecyclePhase: f('Lifecycle Phase'),
    nextStage: f('Next Stage') && f('Next Stage') !== 'none' ? f('Next Stage') : undefined,
    nextAction: f('Next Action'),
    activeAgent: agentLabel(f('Active Agent')) || undefined,
    activeUnit: f('Active Unit'),
    parked,
    phases,
    stages,
    attention,
    feed,
    units: state.units,
    totals: {
      workMs: stages.reduce((n, s) => n + s.workMs, 0),
      waitMs: stages.reduce((n, s) => n + s.waitMs, 0),
      idleMs: stages.reduce((n, s) => n + s.idleMs, 0),
      revisions: stages.reduce((n, s) => n + s.revisions, 0),
      decisions: feed.filter(isDecision).length,
      outputs,
    },
    looseArtifacts: loose,
    auditShards: raw.auditShards,
    lastEventAt,
  };
}

/** The options that were turned down. Empty when the answer does not clearly match one of them. */
export function notChosen(x: FeedItem): string[] {
  if (!x.options?.length || !x.detail) return [];
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const said = norm(x.detail);
  const picked = x.options.filter((o) => norm(o) === said);
  return picked.length === 1 ? x.options.filter((o) => o !== picked[0]) : [];
}

/** The decision log as Markdown, for pasting into meeting notes. */
export function decisionsMarkdown(intent: IntentView): string {
  const keep = intent.feed.filter((x) => isDecision(x) || x.kind === 'skipped');
  const lines = [`# Decision log: ${intent.label}`, ''];
  if (intent.request) lines.push(`> ${intent.request.replace(/\n+/g, ' ')}`, '');
  for (const x of keep) {
    const when = new Date(x.at).toISOString().replace('T', ' ').slice(0, 16);
    lines.push(`- **${when} UTC: ${x.title}**${x.who ? ` (${x.who})` : ''}`);
    if (x.detail) lines.push(`  ${x.detail.replace(/\n+/g, ' ')}`);
    const others = notChosen(x);
    if (others.length) lines.push(`  Not chosen: ${others.join('; ')}`);
  }
  if (!keep.length) lines.push('No decisions recorded yet.');
  return lines.join('\n') + '\n';
}
