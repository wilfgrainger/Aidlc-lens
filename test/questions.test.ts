import { describe, expect, it } from 'vitest';
import { buildIntent } from '../src/core/build';
import { BUILT_IN_STAGES } from '../src/core/catalog';
import { splitAttention } from '../src/core/lead';
import { countQuestions, parseAudit, parseState, questionNumbers } from '../src/core/parse';

// The wording below is what a real AI-DLC 2.12 run recorded when it asked several questions in one go.
const Stage = 'requirements-analysis';
const file = (answers: string[] = ['', '', '']) => `# Requirements Analysis: questions

## Q1. [product owner] Who do the 200 teams belong to?

This decides how hard the walls between teams must be.

A. One organisation (your own)
B. Many separate customer organisations
X. Other (please specify)

[Answer]: ${answers[0]}

## Q2. [developer] Which work accounts must people sign in with? (select all that apply)

A. Microsoft
B. Google Workspace
X. Other (please specify)

[Answer]: ${answers[1]}

## Q3. [operations] Who fixes it out of hours?

A. Nobody until the next working day
B. The developers take turns

[Answer]: ${answers[2]}
`;
const block = (at: string, event: string, fields: Record<string, string>) =>
  `## x\n**Timestamp**: 2026-01-01T10:${at}:00Z\n**Event**: ${event}\n**Stage**: ${Stage}\n${Object.entries(fields).map(([k, v]) => `**${k}**: ${v}`).join('\n')}\n\n---\n`;
const asked = (what: string) => block('01', 'DECISION_RECORDED', { Decision: what, Options: 'Numbered choices per question,Other', 'Question Id': 'c5b50bcd', 'Question Type': 'stage-question' });
const answered = (details: string) => block('05', 'QUESTION_ANSWERED', { Details: details, 'Person Reply': 'Q1: 2, Q2: 1 and 2, Q3: 1' });

function build(events: string[], text = file(), others: string[] = []) {
  const p = `/p/inception/${Stage}/${Stage}-questions.md`;
  return buildIntent(
    {
      dirName: '260101-x', path: '/p', statePath: '/p/aidlc-state.md', auditShards: 1, active: true,
      files: [{ path: p, rel: p, rec: `inception/${Stage}/${Stage}-questions.md`, mtime: 1, size: text.length, questions: countQuestions(text) }, ...others.map((name) => ({ path: `/p/${name}`, rel: name, rec: `inception/${Stage}/${name}`, mtime: 1, size: 1 }))],
      state: parseState(`# AI-DLC State Tracking\n\n## Stage Progress\n### INCEPTION PHASE\n- [-] ${Stage} — EXECUTE\n\n## Current Status\n- **Current Stage**: ${Stage}\n- **Status**: Running\n`),
      events: parseAudit([block('00', 'STAGE_STARTED', {}), ...events].join('\n'), 'a.md'),
    },
    BUILT_IN_STAGES,
    Date.parse('2026-01-01T10:06:00Z'),
  );
}

describe('a question recorded only by its number', () => {
  it('is recognised in the forms the AI writes, and nothing else is', () => {
    expect(questionNumbers('Q1-Q3')).toEqual([1, 2, 3]);
    expect(questionNumbers('Q2')).toEqual([2]);
    expect(questionNumbers('Q1, Q2 and Q5')).toEqual([1, 2, 5]);
    expect(questionNumbers('Questions 2 to 4')).toEqual([2, 3, 4]);
    // A number with a label: the file has the full wording.
    expect(questionNumbers('Q1: which architecture option')).toEqual([1]);
    expect(questionNumbers('Which 3 regions?')).toBeUndefined();
    expect(questionNumbers('Q1-Q900000')).toBeUndefined();
  });

  it('shows the real questions, who each is for, and its choices', () => {
    const it_ = build([asked('Q1-Q3')]);
    const { lead, rest } = splitAttention(it_);
    expect(lead).toMatchObject({ kind: 'ask', title: '3 questions to answer' });
    expect(lead!.points).toBeUndefined();
    expect(lead!.questions!.map((q) => [q.who, q.q])).toEqual([
      ['product owner', 'Who do the 200 teams belong to?'],
      ['developer', 'Which work accounts must people sign in with? (select all that apply)'],
      ['operations', 'Who fixes it out of hours?'],
    ]);
    expect(lead!.questions![0].options.map((o) => o.text)).toEqual(['One organisation (your own)', 'Many separate customer organisations', 'Other (please specify)']);
    expect(lead!.path).toMatch(/-questions\.md$/);
    // Said once: the same questions are not listed again as unanswered.
    expect(rest.filter((a) => a.kind === 'questions')).toEqual([]);
  });

  it('shows a single one as itself', () => {
    const { lead } = splitAttention(build([asked('Q3')]));
    expect(lead).toMatchObject({ title: 'Who fixes it out of hours?', points: ['Nobody until the next working day', 'The developers take turns'] });
    expect(lead!.questions).toBeUndefined();
  });

  it('is left as written when the file has no such question', () => {
    expect(splitAttention(build([asked('Q7-Q9')])).lead).toMatchObject({ title: 'Q7-Q9' });
  });

  it('is logged as one decision for each question, in words', () => {
    const feed = build([asked('Q1-Q3'), answered('Q1: B. Many separate customer organisations; Q2: A, B; Q3: Ask our supplier; they are on call')], file(['B', 'A, B', 'X'])).feed.filter((f) => f.kind === 'decision');
    expect(feed.map((f) => [f.title, f.detail])).toEqual([
      ['Who do the 200 teams belong to?', 'Many separate customer organisations'],
      ['Which work accounts must people sign in with? (select all that apply)', 'Microsoft; Google Workspace'],
      ['Who fixes it out of hours?', 'Ask our supplier; they are on call'],
    ]);
    expect(feed[0].options).toContain('One organisation (your own)');
  });
});

describe('a question that points to a document', () => {
  const choose = '# Questions\n\n## Q1. [developer] Which option should the target follow?\n\nThe three options are in `options.md`.\n\nA. Smallest change\nB. Live updates\n\n[Answer]:\n';
  const built = build([asked('Q1: which option')], choose, ['options.md', 'developer-scan.md']);

  it('is asked in full, and offers that document to read', () => {
    const { lead, rest } = splitAttention(built);
    expect(lead).toMatchObject({ title: 'Which option should the target follow?', points: ['Smallest change', 'Live updates'], path: '/p/options.md' });
    expect(rest).toEqual([]);
  });

  it('brings the document out from among the supporting files, but only that one', () => {
    const kinds = built.stages.flatMap((s) => s.artifacts).map((a) => [a.name, a.kind]);
    expect(kinds).toContainEqual(['options.md', 'output']);
    expect(kinds).toContainEqual(['developer-scan.md', 'other']);
  });
});

describe('the name of the plan', () => {
  const withState = (extra: string) =>
    buildIntent(
      { dirName: '260101-x', path: '/p', statePath: '/p/aidlc-state.md', files: [], auditShards: 1, active: true, events: [], registryScope: 'bugfix', state: parseState(`# AI-DLC State Tracking\n\n- **Scope**: bugfix\n${extra}\n## Stage Progress\n### INCEPTION PHASE\n- [-] ${Stage} — EXECUTE\n`) },
      BUILT_IN_STAGES,
      Date.parse('2026-01-01T10:06:00Z'),
    ).scope;
  it('is the tailored plan, not the ready-made one it started from', () => {
    expect(withState('- **Plan**: target-architecture\n')).toBe('target-architecture');
    expect(withState('')).toBe('bugfix');
  });
});
