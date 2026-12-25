import { describe, expect, it } from 'vitest';
import { buildIntent } from '../src/core/build';
import { BUILT_IN_STAGES } from '../src/core/catalog';
import { splitAttention } from '../src/core/lead';
import { openFindings, parseAudit, parseState } from '../src/core/parse';

const table = (rows: string) => `## Review

**Verdict:** NOT-READY
**Iteration:** 2

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
${rows}

> R-03 Reviewer note: still does not say who may ask.

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| R-99 | New | not a finding |
`;
const rows = `| R-01 | Major | a.md > ADR-005 | Tokens last 30 days. | State the lifetimes. | Resolved (reviewer) |
| R-06 | Minor | a.md | The restore guide misses a step. | Point at the restored table. | Unresolved |
| R-03 | Major | a.md > PersonalData | Nobody is named as allowed to export \\| erase data. | Say who may ask. | Unresolved |
| R-07 | Minor | a.md | Known and lived with. | None. | Accepted risk |
| R-10 | Major | a.md | No field stores the provider ID. | Add it. | New |`;

describe("a reviewer's open points", () => {
  it('are the new and unresolved ones, worst first', () => {
    expect(openFindings(table(rows))).toEqual([
      { id: 'R-03', severity: 'Major', text: 'Nobody is named as allowed to export | erase data.' },
      { id: 'R-10', severity: 'Major', text: 'No field stores the provider ID.' },
      { id: 'R-06', severity: 'Minor', text: 'The restore guide misses a step.' },
    ]);
  });

  it('are none when there is no findings table', () => {
    expect(openFindings('## Review\n\nLooks fine.\n')).toEqual([]);
    expect(openFindings('### Findings\n\n| Who | What |\n|---|---|\n| R-01 | New |\n')).toEqual([]);
  });
});

describe('an approval the reviewer had doubts about', () => {
  const stage = 'domain-design';
  const review = (n: number, text: string) => ({ path: `/p/review-0${n}.md`, rel: `review-0${n}.md`, rec: `inception/${stage}/reviews/review-0${n}.md`, mtime: n, size: 1, findings: openFindings(text) });
  const event = (at: string, name: string, extra: string) => `## X\n**Timestamp**: 2026-01-01T10:${at}:00Z\n**Event**: ${name}\n**Stage**: ${stage}\n${extra}`;
  const it2 = buildIntent(
    {
      dirName: '260101-x', path: '/p', statePath: '/p/aidlc-state.md', auditShards: 1, active: true,
      files: [review(2, table(rows)), review(1, table('| R-01 | Critical | a | Old news. | Fix. | New |'))],
      events: parseAudit([event('00', 'STAGE_STARTED', ''), event('04', 'REVIEW_COMPLETED', '**Reviewer**: aidlc-architecture-reviewer-agent\n**Verdict**: NOT-READY\n**Iteration**: 2'), event('05', 'STAGE_AWAITING_APPROVAL', '')].join('\n\n---\n\n'), 'a.md'),
      state: parseState(`# AI-DLC State Tracking\n\n- **Scope**: feature\n- **Current Stage**: ${stage}\n\n## Stage Progress\n### INCEPTION PHASE\n- [?] ${stage} — EXECUTE\n`),
    },
    BUILT_IN_STAGES,
    Date.parse('2026-01-01T10:06:00Z'),
  );

  it('says what is still open, from the latest review only', () => {
    const doubt = splitAttention(it2).rest.find((a) => a.kind === 'review');
    expect(doubt).toMatchObject({ detail: '3 points still open: 2 major, 1 minor', path: '/p/review-02.md' });
    expect(doubt?.points?.[0]).toBe('Nobody is named as allowed to export | erase data.');
  });
});
