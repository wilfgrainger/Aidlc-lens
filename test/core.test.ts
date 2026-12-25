import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildIntent, decisionsMarkdown } from '../src/core/build';
import { splitAttention, stopwatch } from '../src/core/lead';
import { renderMarkdown } from '../src/ui/markdown';
import { BUILT_IN_STAGES } from '../src/core/catalog';
import { stagesFromGraph } from '../src/core/catalog';
import { countQuestions, mergeAudit, parseAudit, parseRegistry, parseState, registryMatches } from '../src/core/parse';
import { loadSnapshot } from '../src/core/scan';
import { DEMO_NOW, makeFixture } from '../scripts/fixture';

let root: string;
beforeAll(() => {
  root = path.join(mkdtempSync(path.join(tmpdir(), 'aidlc-lens-test-')), 'inventory-service');
  makeFixture(root);
});
afterAll(() => rmSync(path.dirname(root), { recursive: true, force: true }));

describe('state file', () => {
  it('reads every checkbox marker and the SKIP suffix', () => {
    const s = parseState(
      '# AI-DLC State Tracking\n\n## Stage Progress\n### INCEPTION PHASE\n- [x] a — EXECUTE\n- [-] b — EXECUTE\n- [?] c — EXECUTE\n- [R] d — EXECUTE\n- [S] e — EXECUTE\n- [ ] f — EXECUTE\n- [ ] g — SKIP: not needed\n\n## Current Status\n- **Status**: Running\n- **Next Stage**:\n',
    );
    expect(s.rows.map((r) => r.status)).toEqual(['done', 'active', 'awaiting', 'revising', 'skipped', 'pending', 'excluded']);
    expect(s.rows[6].skipReason).toBe('not needed');
    expect(s.rows[0].phase).toBe('inception');
    expect(s.fields.get('Status')).toBe('Running');
    expect(s.fields.get('Next Stage')).toBe('');
    expect(s.stub).toBe(false);
  });
  it('recognises a creation stub and CRLF files', () => {
    expect(parseState('# AI-DLC State Tracking\n').stub).toBe(true);
    expect(parseState('## Stage Progress\r\n- [x] a — EXECUTE\r\n').rows).toHaveLength(1);
  });
  it('reads the team unit table', () => {
    const s = parseState('## Unit Progress\n| unit | owner | functional-design | code-generation |\n|---|---|---|---|\n| cart | sam | [x] | [-] |\n');
    expect(s.units).toEqual([{ unit: 'cart', owner: 'sam', cells: [{ stage: 'functional-design', status: 'done' }, { stage: 'code-generation', status: 'active' }] }]);
  });
});

describe('audit trail', () => {
  it('parses blocks, unescapes newlines and ignores free-form notes', () => {
    const ev = parseAudit('# AI-DLC Audit Log\n\n## X\n**Timestamp**: 2025-06-15T10:30:00Z\n**Event**: GATE_REJECTED\n**Feedback**: one\\ntwo\n\n---\n\njust a note\n\n---\n', 'a.md');
    expect(ev).toHaveLength(1);
    expect(ev[0].fields.Feedback).toBe('one\ntwo');
  });
  it('merges shards in time order and drops copied rows', () => {
    const block = (t: string, e: string) => `## h\n**Timestamp**: ${t}\n**Event**: ${e}\n\n---\n`;
    const a = parseAudit(block('2025-01-01T10:00:02Z', 'B') + '\n' + block('2025-01-01T10:00:00Z', 'A'), 'a.md');
    const b = parseAudit(block('2025-01-01T10:00:00Z', 'A') + '\n' + block('2025-01-01T10:00:01Z', 'C'), 'b.md');
    expect(mergeAudit([a, b]).map((e) => e.event)).toEqual(['A', 'C', 'B']);
  });
});

describe('intent registry', () => {
  it('survives comments, trailing commas and conflict markers', () => {
    const text = '\uFEFF[\n// note\n{"uuid":"1","slug":"a","status":"in-flight"},\n<<<<<<< HEAD\n{"uuid":"2","slug":"b","status":"complete"},\n=======\n{"uuid":"2","slug":"b","status":"complete"},\n{"uuid":"3","slug":"c","status":"in-flight"},\n>>>>>>> other\n]';
    expect(parseRegistry(text).map((r) => r.uuid)).toEqual(['1', '2', '3']);
    expect(parseRegistry('not json')).toEqual([]);
  });
  it('matches new and legacy folder names', () => {
    expect(registryMatches({ dirName: '261222-x' }, '261222-x')).toBe(true);
    expect(registryMatches({ slug: 'cart', uuid: '0000-abcd1234' }, 'cart-abcd1234')).toBe(true);
    expect(registryMatches({ slug: 'cart', uuid: '0000-abcd1234' }, 'cart-ffff')).toBe(false);
  });
});

it('counts unanswered questions', () => {
  expect(countQuestions('## Q1\n[Answer]: yes\n## Q2\n[Answer]:\n## Q3\n[Answer]:   \n')).toMatchObject({ total: 3, open: 2, firstOpenLine: 4 });
});

it('reads a project stage graph and honours disabled stages', () => {
  const s = stagesFromGraph([
    { slug: 'x', number: '9.1', name: 'X (per-unit)', phase: 'construction', lead_agent: 'aidlc-developer-agent', support_agents: [], produces: ['a'], requires_stage: [], for_each: 'unit-of-work', execution: 'CONDITIONAL', plugin: 'p' },
    { slug: 'y', enabled: false },
  ]);
  expect(s).toHaveLength(1);
  expect(s![0]).toMatchObject({ name: 'X', lead: 'developer', perUnit: true, conditional: true, plugin: 'p' });
  expect(stagesFromGraph({})).toBeNull();
});

describe('a whole project', () => {
  it("reads a reviewer's open points from the review file", async () => {
    const it_ = (await loadSnapshot(root, { now: DEMO_NOW })).intent!;
    const reviews = it_.stages.find((s) => s.slug === 'domain-design')!.artifacts.filter((a) => a.kind === 'review');
    expect(reviews.map((a) => [a.name, a.findings?.map((f) => f.text)])).toEqual([
      ['review-01.md', ['Ownership of supplier records is unclear.']],
      ['review-02.md', []],
    ]);
  });

  it('builds the live picture', async () => {
    const snap = await loadSnapshot(root, { now: DEMO_NOW });
    expect(snap.state).toBe('ready');
    expect(snap.harness).toMatchObject({ name: 'claude', version: '2.12.0' });
    expect(snap.intents.map((i) => [i.dirName, i.status, i.active])).toEqual([
      ['261222-target-architecture', 'running', true],
      ['261220-reporting-poc', 'parked', false],
      ['261215-login-rate-limit', 'complete', false],
    ]);
    const it_ = snap.intent!;
    expect(it_.dirName).toBe('261222-target-architecture');
    expect(it_.planned).toBe(23);
    expect(it_.done).toBe(12);
    expect(it_.currentStage).toBe('domain-design');
    const stage = (slug: string) => it_.stages.find((s) => s.slug === slug)!;

    expect(stage('domain-design')).toMatchObject({ status: 'awaiting', agent: 'Architect', openQuestions: 1, waitMs: 14 * 60_000, workMs: 20 * 60_000, checks: undefined });
    expect(stage('domain-design').review).toMatchObject({ verdict: 'READY', iteration: '2' });
    expect(stage('scope-definition')).toMatchObject({ status: 'done', revisions: 1, workMs: 13 * 60_000, waitMs: 11 * 60_000 });
    expect(stage('scope-definition').lastFeedback).toContain('Keep the supplier portal in');
    expect(stage('rough-mockups').status).toBe('skipped');
    expect(stage('market-research').status).toBe('excluded');
    expect(stage('reverse-engineering').artifacts).toHaveLength(5);
    expect(stage('domain-design').artifacts.map((a) => `${a.kind}:${a.name}`)).toEqual([
      'key:components.md', 'output:decisions.md', 'questions:domain-design-questions.md', 'review:review-01.md', 'review:review-02.md',
    ]);

    expect(it_.attention.map((a) => a.kind)).toEqual(['approval', 'questions']);
    expect(it_.attention[0]).toMatchObject({ stage: 'domain-design', since: DEMO_NOW - 12 * 60_000 });
    expect(it_.attention[0].path).toMatch(/components\.md$/);
    expect(it_.attention[1]).toMatchObject({ line: 7, points: ['Who owns the supplier records: Stock or Orders?'] });
    expect(it_.totals.revisions).toBe(1);
    expect(it_.looseArtifacts.map((a) => a.name)).toEqual(['phase-check-ideation.md']);
    expect(decisionsMarkdown(it_)).toContain('Scope Definition sent back');
  });

  it('lets you view another intent without it becoming active', async () => {
    const snap = await loadSnapshot(root, { now: DEMO_NOW, viewIntent: '261220-reporting-poc' });
    expect(snap.browsing).toBe(true);
    expect(snap.intent).toMatchObject({ status: 'parked', active: false });
    expect(snap.intent!.attention[0].kind).toBe('parked');
    // A parked workflow's clock stops at its last recorded event.
    expect(snap.intent!.stages.find((s) => s.slug === 'requirements-analysis')!.workMs).toBe(50 * 60_000);
  });

  it('reports an empty folder and a set-up-only folder', async () => {
    const empty = mkdtempSync(path.join(tmpdir(), 'aidlc-lens-empty-'));
    expect((await loadSnapshot(empty)).state).toBe('none');
    rmSync(empty, { recursive: true, force: true });
  });
});

describe('audit shapes seen in a real AI-DLC run', () => {
  const T0 = Date.parse('2026-01-01T10:00:00Z');
  const block = (min: number, event: string, fields: Record<string, string>) =>
    `## x\n**Timestamp**: ${new Date(T0 + min * 60_000).toISOString().replace('.000Z', 'Z')}\n**Event**: ${event}\n${Object.entries(fields).map(([k, v]) => `**${k}**: ${v}`).join('\n')}\n\n---\n`;
  const build = (rows: string, extra: string, events: string[], now = 60) =>
    buildIntent(
      {
        dirName: '260101-x', path: '/p', statePath: '/p/aidlc-state.md', files: [], auditShards: 1, active: true,
        state: parseState(`# AI-DLC State Tracking\n\n## Runtime State\n${extra}\n## Stage Progress\n### CONSTRUCTION PHASE\n${rows}\n## Current Status\n- **Current Stage**: functional-design\n- **Status**: Running\n`),
        events: parseAudit(events.join('\n'), 'a.md'),
      },
      BUILT_IN_STAGES,
      T0 + now * 60_000,
    );
  const rows = '- [-] functional-design — EXECUTE\n- [ ] code-generation — EXECUTE\n';

  it('shows a question the AI is waiting on, and pairs it with its answer', () => {
    const ask = block(5, 'DECISION_RECORDED', { Stage: 'functional-design', Decision: 'Which database?', Options: 'Postgres,DynamoDB', 'Question Id': 'q1', 'Question Type': 'clarify' });
    const open = build(rows, '', [block(0, 'STAGE_STARTED', { Stage: 'functional-design', Agent: 'aidlc-architect-agent' }), ask]);
    expect(open.attention).toMatchObject([{ kind: 'ask', title: 'Which database?', points: ['Postgres', 'DynamoDB'] }]);
    expect(open.waiting).toBe(true);
    expect(open.stages[0]).toMatchObject({ workMs: 5 * 60_000, waitMs: 55 * 60_000 });

    const answered = build(rows, '', [block(0, 'STAGE_STARTED', { Stage: 'functional-design' }), ask, block(8, 'QUESTION_ANSWERED', { Stage: 'functional-design', Details: 'Postgres', 'Person Reply': '1', 'Git Name': 'Sam' })]);
    expect(answered.attention).toEqual([]);
    expect(answered.feed.at(-1)).toMatchObject({ kind: 'decision', title: 'Which database?', detail: 'Postgres', who: 'Sam' });
  });

  it('treats a unit checkpoint as an approval that needs someone', () => {
    const v = build(rows, '- **Active Unit**: cart\n- **Unit Stage**: code-generation\n', [
      block(0, 'UNIT_STARTED', { Stage: 'code-generation', Unit: 'cart' }),
      block(9, 'DECISION_RECORDED', { Stage: 'code-generation', Unit: 'cart', Checkpoint: 'Construction Unit Approval', 'Question Type': 'unit-checkpoint', Options: 'Approve,Request Changes' }),
    ]);
    expect(v.attention).toMatchObject([{ kind: 'approval', title: 'Approve unit cart', unit: 'cart' }]);
    // The unit's own stage is live even though Current Stage has not moved.
    expect(v.stages.find((s) => s.slug === 'code-generation')).toMatchObject({ status: 'active', workMs: 9 * 60_000 });
    expect(v.currentStage).toBe('code-generation');
  });

  it('does not count jumps and redos as being sent back, and stops the clock on a stage that was left', () => {
    const v = build('- [ ] functional-design — EXECUTE\n- [-] code-generation — EXECUTE\n', '', [
      block(0, 'STAGE_STARTED', { Stage: 'code-generation' }),
      block(10, 'STAGE_JUMPED', { Direction: 'backward', Source: 'code-generation', Target: 'functional-design' }),
      block(10, 'GATE_REJECTED', { Stage: 'functional-design', Unit: 'cart', Reopen: 'jump', Feedback: 'synthetic' }),
      block(10, 'STAGE_STARTED', { Stage: 'functional-design' }),
    ], 3000);
    expect(v.totals.revisions).toBe(0);
    expect(v.stages.find((s) => s.slug === 'code-generation')!.workMs).toBe(10 * 60_000);
    expect(v.feed.some((x) => x.kind === 'rejected')).toBe(false);
  });
});

it('only treats a line-start [Answer]: outside code blocks as an answer slot', () => {
  const q = countQuestions('Leave blank to skip: [Answer]:\n```\n[Answer]:\n```\n## Q1. [Dev] Real one?\n[Answer]:\n');
  expect(q).toMatchObject({ total: 1, open: 1, firstOpenLine: 6, items: [{ q: 'Real one?', a: '' }] });
});

describe('what comes first on screen', () => {
  const view = (status: string, kinds: [string, string?][], currentStage = 'b') =>
    ({ status, currentStage, attention: kinds.map(([kind, stage]) => ({ kind, stage, title: `${kind} ${stage}` })) }) as unknown as Parameters<typeof splitAttention>[0];
  const titles = (v: ReturnType<typeof view>) => ({ lead: splitAttention(v).lead?.title, rest: splitAttention(v).rest.map((a) => a.title) });

  it('leads with the current stage, and never lists the lead twice', () => {
    expect(titles(view('running', [['approval', 'a'], ['ask', 'b'], ['questions', 'b']]))).toEqual({ lead: 'ask b', rest: ['approval a', 'questions b'] });
    expect(titles(view('running', [['approval', 'a'], ['questions', 'b']]))).toEqual({ lead: 'approval a', rest: ['questions b'] });
    expect(titles(view('running', [['questions', 'b']]))).toEqual({ lead: undefined, rest: ['questions b'] });
  });
  it('puts being parked ahead of anything left open, and asks nothing of finished work', () => {
    expect(titles(view('parked', [['approval', 'b'], ['parked', 'b']]))).toEqual({ lead: 'parked b', rest: ['approval b'] });
    expect(titles(view('complete', [['ask', 'b']])).lead).toBeUndefined();
  });
  it('shows seconds only while they matter', () => {
    expect([0, 65_000, 3_599_999, 3_840_000, 200 * 3_600_000].map(stopwatch)).toEqual(['0:00', '1:05', '59:59', '1h 04m', '8d 8h']);
  });
});

describe('preview renderer', () => {
  it('renders the Markdown that AI-DLC documents use', () => {
    const html = renderMarkdown('---\ntitle: x\n---\n# Title\n\nSome **bold** and `a_b_c` text.\n\n- one\n  - nested\n- [x] done\n\n2. second\n\n| A | B |\n|---|---|\n| 1 | `x` |\n\n```ts\nconst a = 1 < 2;\n```\n> note\n');
    expect(html).not.toContain('title: x');
    for (const part of ['md-h1', '<strong>bold</strong>', '<code>a_b_c</code>', 'md-in1">nested', '☑ done', 'value="2">second', '<th>A</th>', '<td><code>x</code></td>', 'const a = 1 &lt; 2;', '<blockquote>note']) expect(html).toContain(part);
  });
  it('never lets a file add its own tags, attributes or links', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const html = renderMarkdown([`# ${evil}`, evil, `- ${evil}`, `> ${evil}`, `| ${evil} |`, '|---|', `| ${evil} |`, '```" onclick="x', evil, '```', `[${evil}](javascript:alert(1))`, `![a](${'x"onerror="y'})`, `\`${evil}\``].join('\n'));
    expect(html).not.toMatch(/<(img|a|script|svg|iframe)\b/i);
    expect(html).not.toMatch(/<[^>]*\bon\w+=/i);
    expect(html).not.toContain('javascript:');
  });
  it('copes with an unfinished file', () => {
    expect(renderMarkdown('```\nstill writing')).toContain('still writing');
    expect(renderMarkdown('')).toBe('');
  });
});

it('never imports an API that can change files', () => {
  const banned = /\b(writeFile|appendFile|unlink|rmdir|rename|mkdir|copyFile|truncate|createWriteStream|rmSync|rm\()|workspace\.fs\.(write|delete|rename|copy|createDirectory)|applyEdit|WorkspaceEdit/;
  const visit = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? visit(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const file of visit(path.join(__dirname, '../src')).filter((f) => f.endsWith('.ts'))) {
    expect(banned.test(readFileSync(file, 'utf8')), file).toBe(false);
  }
});
