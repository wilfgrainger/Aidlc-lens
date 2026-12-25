/** Builds a realistic AI-DLC project tree for tests and the bundled demo. Writes only inside `root`. */
import { mkdirSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { BUILT_IN_STAGES } from '../src/core/catalog';

export const BASE = Date.parse('2026-12-22T09:00:00Z');
export const DEMO_NOW = BASE + (2 * 60 + 38) * 60_000;
const at = (min: number) => new Date(BASE + min * 60_000).toISOString().replace('.000Z', 'Z');

const SCOPES: Record<string, string[]> = {
  mvp: ['1.1', '1.3', '1.4', '1.6', '2.1', '2.2', '2.3', '2.4', '2.5', '2.6', '2.7', '2.8', '2.9', '3.1', '3.2', '3.3', '3.4', '3.5', '3.6', '3.7'],
  bugfix: ['2.1', '2.3', '3.5', '3.6', '4.1', '4.3'],
  poc: ['1.1', '2.1', '2.3', '3.5', '3.6'],
};

function write(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function stateFile(o: {
  project: string; scope: string; marks: Record<string, string>; current: string; next: string; status: string;
  phase: string; phases: Record<string, string>; extra?: string; updated: number; agent: string;
}) {
  const inScope = new Set(['0.1', '0.2', '0.3', ...SCOPES[o.scope]]);
  const lines: string[] = [];
  let phase = '';
  for (const s of BUILT_IN_STAGES) {
    if (s.phase !== phase) {
      phase = s.phase;
      lines.push(`### ${phase.toUpperCase()} PHASE`);
    }
    const run = inScope.has(s.number);
    lines.push(`- [${o.marks[s.slug] ?? ' '}] ${s.slug} — ${run ? 'EXECUTE' : 'SKIP'}`);
  }
  const done = Object.values(o.marks).filter((m) => m === 'x' || m === 'S').length;
  return `# AI-DLC State Tracking

## Project Information
- **Project**: ${o.project}
- **Project Description Source**: project-description.json
- **Project Type**: Brownfield
- **Scope**: ${o.scope}
- **Start Date**: ${at(0)}
- **State Version**: 8
- **Active Agent**: ${o.agent}
- **Worktree Path**:
- **Bolt Refs**:

## Scope Configuration
- **Depth**: ${o.scope === 'mvp' ? 'Standard' : 'Minimal'}
- **Test Strategy**: ${o.scope === 'mvp' ? 'Standard' : 'Minimal'}

## Execution Plan Summary
- **Total Stages**: ${inScope.size}
- **Completed**: ${done}
- **In Progress**: ${o.current}

## Runtime State
- **Revision Count**: 1
${o.extra ?? ''}
## Phase Progress
<!-- Status values: Pending, Active, Verified, Skipped -->

${Object.entries(o.phases).map(([k, v]) => `- **${k}**: ${v}`).join('\n')}

## Stage Progress
<!-- Checkbox states: [ ] not started, [-] in progress, [?] awaiting approval (gate open), [R] revising (user rejected gate), [x] completed, [S] skipped via --stage/--phase jump -->
${lines.join('\n')}

## Current Status
- **Lifecycle Phase**: ${o.phase}
- **Current Stage**: ${o.current}
- **Next Stage**: ${o.next}
- **Status**: ${o.status}
- **Last Updated**: ${at(o.updated)}

## Session Resume Point
- **Last Completed Stage**: user-stories
- **Next Action**: Review the output of ${o.current} and approve or request changes
- **Pending Artifacts**: none
`;
}

type Ev = [number, string, string, Record<string, string>];
const audit = (events: Ev[]) =>
  '# AI-DLC Audit Log\n\n' +
  events.map(([min, heading, event, fields]) =>
    `## ${heading}\n**Timestamp**: ${at(min)}\n**Event**: ${event}\n` + Object.entries(fields).map(([k, v]) => `**${k}**: ${v}`).join('\n') + '\n\n---\n',
  ).join('\n');

const doc = (title: string, body: string) => `# ${title}\n\n${body}\n`;

const mermaid = (source: string) => '```mermaid\n' + source + '\n```\n';

const TODAY = `flowchart TD
  App[Warehouse app] --> Mono[Inventory application]
  Portal[Supplier portal] --> Mono
  Mono --> DB[(Shared database)]
  Reports[Report scripts] -->|read directly| DB`;

export const TARGET = `flowchart LR
  App[Warehouse app] --> Stock[Stock service]
  Portal[Supplier portal] --> Orders[Orders service]
  subgraph platform [Inventory platform]
    Stock -->|reserves| Orders
    Orders -->|order events| Reporting[Reporting service]
    Stock --> StockDB[(Stock database)]
    Orders --> OrdersDB[(Orders database)]
    Reporting --> Replica[(Read replica)]
  end`;

const ORDER_FLOW = `sequenceDiagram
  actor P as Picker
  participant S as Stock service
  participant O as Orders service
  participant R as Reporting service
  P->>S: Reserve stock
  S-->>P: Reserved
  P->>O: Place order
  O->>S: Confirm reservation
  O-)R: Order placed`;

export function makeFixture(root: string) {
  write(path.join(root, '.claude/tools/data/harness.json'), JSON.stringify({ schemaVersion: 1, name: 'claude', harnessDir: '.claude', productName: 'Claude Code', rulesSubdir: 'rules' }));
  write(path.join(root, '.claude/tools/data/aidlc-stamp.json'), JSON.stringify({ schemaVersion: 1, frameworkVersion: '2.12.0', distribution: 'claude', harnessDir: '.claude' }));
  write(path.join(root, 'aidlc/active-space'), 'default\n');
  const intents = path.join(root, 'aidlc/spaces/default/intents');
  write(path.join(intents, 'active-intent'), '261222-target-architecture\n');
  write(
    path.join(intents, 'intents.json'),
    JSON.stringify([
      { uuid: '5d0c1f6e-0f5b-4a0e-9a53-6b1c2f7a9e01', slug: 'target-architecture', dirName: '261222-target-architecture', scope: 'mvp', status: 'in-flight', request: 'Define and build towards the target state architecture for the inventory service' },
      { uuid: '8a7e2c11-3b9d-4f3e-8c21-0d4f5e6a7b02', slug: 'login-rate-limit', dirName: '261215-login-rate-limit', scope: 'bugfix', status: 'complete', request: 'Login endpoint lets through too many retries' },
      { uuid: '1b2c3d4e-5f60-4718-892a-3b4c5d6e7f03', slug: 'reporting-poc', dirName: '261220-reporting-poc', scope: 'poc', status: 'in-flight', request: 'Can we serve weekly stock reports from the read replica?' },
    ], null, 2),
  );

  // The amounts are invented, in the shape AI-DLC keeps under Claude Code.
  const use = (input: number, output: number, cacheRead: number, usd: number) => ({ tokens: { input, output, cacheCreate5m: 0, cacheCreate1h: 0, cacheRead }, usd });
  const byStage: Record<string, [number, number, number, number]> = {
    'intent-capture': [61_000, 14_200, 1_100_000, 0.55], feasibility: [48_000, 11_900, 900_000, 0.45], 'scope-definition': [52_000, 15_600, 1_300_000, 0.6],
    'reverse-engineering': [212_000, 38_400, 3_800_000, 1.95], 'practices-discovery': [44_000, 8_300, 700_000, 0.35], 'requirements-analysis': [71_000, 22_800, 1_900_000, 0.82],
    'user-stories': [58_000, 19_700, 1_500_000, 0.68], 'domain-design': [139_000, 41_100, 3_300_000, 1.74],
  };
  const sum = Object.values(byStage).reduce((a, b) => a.map((n, i) => n + b[i]) as typeof b, [0, 0, 0, 0]);
  write(
    path.join(root, 'aidlc/.aidlc-engine/sessions/usage-ledger.json'),
    JSON.stringify({
      schemaVersion: 3,
      workflows: {
        'intent:5d0c1f6e-0f5b-4a0e-9a53-6b1c2f7a9e01': {
          totals: use(...sum),
          byStage: Object.fromEntries(Object.entries(byStage).map(([k, v]) => [k, { totals: use(...v) }])),
          byModel: { 'example-model': use(...sum) },
          byAgent: { main: use(262_000, 81_300, 9_100_000, 3.62), 'aidlc-developer-agent': use(212_000, 38_400, 2_900_000, 1.71), 'aidlc-architecture-reviewer-agent': use(119_000, 27_500, 1_400_000, 1.02), 'aidlc-product-lead-agent': use(92_000, 24_800, 1_100_000, 0.79) },
        },
      },
    }),
  );

  /* ---- Intent 1: live, waiting for approval on domain design ---- */
  const a = path.join(intents, '261222-target-architecture');
  const x = 'x';
  write(path.join(a, 'project-description.json'), JSON.stringify('Define and build towards the target state architecture for the inventory service: split stock, orders and reporting, and remove the shared database.'));
  write(
    path.join(a, 'aidlc-state.md'),
    stateFile({
      project: 'inventory-service', scope: 'mvp', agent: 'aidlc-architect-agent', updated: 146, status: 'Running', phase: 'INCEPTION',
      current: 'domain-design', next: 'units-generation',
      phases: { Initialization: 'Verified', Ideation: 'Verified', Inception: 'Active', Construction: 'Pending', Operation: 'Skipped' },
      marks: {
        'workspace-scaffold': x, 'workspace-detection': x, 'state-init': x, 'intent-capture': x, feasibility: x, 'scope-definition': x, 'rough-mockups': 'S',
        'reverse-engineering': x, 'practices-discovery': x, 'requirements-analysis': x, 'user-stories': x, 'refined-mockups': 'S', 'domain-design': '?',
      },
    }),
  );
  const S = (stage: string, agent: string): Record<string, string> => ({ Stage: stage, Agent: `aidlc-${agent}-agent` });
  write(
    path.join(a, 'audit/devbox-4f2a.md'),
    audit([
      [0, 'Workflow Start', 'WORKFLOW_STARTED', { Scope: 'mvp', Request: 'Define and build towards the target state architecture for the inventory service' }],
      [0, 'Stage Start', 'STAGE_STARTED', S('workspace-scaffold', 'orchestrator')],
      [1, 'Stage Complete', 'STAGE_COMPLETED', { Stage: 'workspace-scaffold', Details: 'ok' }],
      [1, 'Stage Start', 'STAGE_STARTED', S('workspace-detection', 'orchestrator')],
      [2, 'Stage Complete', 'STAGE_COMPLETED', { Stage: 'workspace-detection', Details: 'Brownfield, TypeScript' }],
      [2, 'Stage Start', 'STAGE_STARTED', S('state-init', 'orchestrator')],
      [2, 'Stage Complete', 'STAGE_COMPLETED', { Stage: 'state-init', Details: 'ok' }],
      [2, 'Stage Start', 'STAGE_STARTED', S('intent-capture', 'product')],
      [5, 'Decision Recorded', 'DECISION_RECORDED', { Stage: 'intent-capture', Decision: 'Who is the primary user of the new architecture?', 'Question Id': 'a1b2c3d4', 'Question Type': 'clarify' }],
      [6, 'Question Answered', 'QUESTION_ANSWERED', { Stage: 'intent-capture', Details: 'Warehouse staff first, finance reporting second.', 'Person Reply': 'Warehouse staff first, finance reporting second.', 'Git Name': 'Priya' }],
      [9, 'Awaiting Approval', 'STAGE_AWAITING_APPROVAL', { Stage: 'intent-capture', Artifacts: 'intent-statement.md' }],
      [14, 'Gate Approved', 'GATE_APPROVED', { Stage: 'intent-capture', 'User Input': 'Approved', 'Git Name': 'Priya' }],
      [14, 'Stage Complete', 'STAGE_COMPLETED', { Stage: 'intent-capture', Details: 'done' }],
      [14, 'Stage Start', 'STAGE_STARTED', S('feasibility', 'architect')],
      [21, 'Awaiting Approval', 'STAGE_AWAITING_APPROVAL', { Stage: 'feasibility' }],
      [25, 'Gate Approved', 'GATE_APPROVED', { Stage: 'feasibility', 'User Input': 'Looks right', 'Git Name': 'Sam' }],
      [25, 'Stage Complete', 'STAGE_COMPLETED', { Stage: 'feasibility', Details: 'done' }],
      [25, 'Stage Start', 'STAGE_STARTED', S('scope-definition', 'product')],
      [33, 'Awaiting Approval', 'STAGE_AWAITING_APPROVAL', { Stage: 'scope-definition' }],
      [41, 'Gate Rejected', 'GATE_REJECTED', { Stage: 'scope-definition', Feedback: 'Payments are out of scope for this phase.\\nKeep the supplier portal in.', 'Git Name': 'Priya' }],
      [41, 'Stage Revising', 'STAGE_REVISING', { Stage: 'scope-definition', 'Revision count': '1', Feedback: 'Payments are out of scope for this phase.' }],
      [46, 'Awaiting Approval', 'STAGE_AWAITING_APPROVAL', { Stage: 'scope-definition' }],
      [49, 'Gate Approved', 'GATE_APPROVED', { Stage: 'scope-definition', 'User Input': 'Good', 'Git Name': 'Priya' }],
      [49, 'Stage Complete', 'STAGE_COMPLETED', { Stage: 'scope-definition', Details: 'done' }],
      [49, 'Stage Skipped', 'STAGE_SKIPPED', { Stage: 'rough-mockups', Reason: 'No user interface changes in this work' }],
      [50, 'Stage Start', 'STAGE_STARTED', S('reverse-engineering', 'developer')],
      [64, 'Awaiting Approval', 'STAGE_AWAITING_APPROVAL', { Stage: 'reverse-engineering' }],
      [70, 'Gate Approved', 'GATE_APPROVED', { Stage: 'reverse-engineering', 'User Input': 'Corrected the queue description, otherwise fine', 'Git Name': 'Sam' }],
      [70, 'Stage Complete', 'STAGE_COMPLETED', { Stage: 'reverse-engineering', Details: 'done' }],
      [70, 'Stage Start', 'STAGE_STARTED', S('practices-discovery', 'pipeline-deploy')],
      [76, 'Awaiting Approval', 'STAGE_AWAITING_APPROVAL', { Stage: 'practices-discovery' }],
      [78, 'Gate Approved', 'GATE_APPROVED', { Stage: 'practices-discovery', 'Git Name': 'Sam' }],
      [78, 'Stage Complete', 'STAGE_COMPLETED', { Stage: 'practices-discovery', Details: 'done' }],
      [78, 'Stage Start', 'STAGE_STARTED', S('requirements-analysis', 'product')],
      [81, 'Decision Recorded', 'DECISION_RECORDED', { Stage: 'requirements-analysis', Decision: 'What availability target applies to stock lookups?', 'Question Id': 'b2c3d4e5', 'Question Type': 'clarify' }],
      [83, 'Question Answered', 'QUESTION_ANSWERED', { Stage: 'requirements-analysis', Details: '99.9% in trading hours. Overnight batch can be best effort.', 'Git Name': 'Sam' }],
      [84, 'Decision Recorded', 'DECISION_RECORDED', { Stage: 'requirements-analysis', Decision: 'Must historic orders be migrated?', Options: 'Yes,No,Only open orders', 'Question Id': 'c3d4e5f6', 'Question Type': 'clarify' }],
      [86, 'Question Answered', 'QUESTION_ANSWERED', { Stage: 'requirements-analysis', Details: 'Yes', 'Person Reply': 'Yes, seven years, for audit.', 'Git Name': 'Priya' }],
      [90, 'Review Complete', 'REVIEW_COMPLETED', { Stage: 'requirements-analysis', Reviewer: 'aidlc-product-lead-agent', Iteration: '1', Verdict: 'READY' }],
      [91, 'Awaiting Approval', 'STAGE_AWAITING_APPROVAL', { Stage: 'requirements-analysis' }],
      [104, 'Gate Approved', 'GATE_APPROVED', { Stage: 'requirements-analysis', 'User Input': 'Approved with the seven-year retention added', 'Git Name': 'Priya' }],
      [104, 'Stage Complete', 'STAGE_COMPLETED', { Stage: 'requirements-analysis', Details: 'done' }],
      [104, 'Stage Start', 'STAGE_STARTED', S('user-stories', 'product')],
      [118, 'Awaiting Approval', 'STAGE_AWAITING_APPROVAL', { Stage: 'user-stories' }],
      [123, 'Gate Approved', 'GATE_APPROVED', { Stage: 'user-stories', 'Git Name': 'Sam' }],
      [123, 'Stage Complete', 'STAGE_COMPLETED', { Stage: 'user-stories', Details: 'done' }],
      [123, 'Stage Skipped', 'STAGE_SKIPPED', { Stage: 'refined-mockups', Reason: 'No user interface changes in this work' }],
      [124, 'Stage Start', 'STAGE_STARTED', S('domain-design', 'architect')],
      [129, 'Decision Recorded', 'DECISION_RECORDED', { Stage: 'domain-design', Decision: 'How should the inventory service be split?', Options: 'One service with modules,Three services each owning its data,Three services plus an event bus now', 'Question Id': 'd4e5f6a7', 'Question Type': 'design-choice' }],
      [131, 'Question Answered', 'QUESTION_ANSWERED', { Stage: 'domain-design', Details: 'Three services each owning its data', 'Person Reply': 'B. Three services. Leave the event bus for phase two.', 'Git Name': 'Sam' }],
      [138, 'Review Complete', 'REVIEW_COMPLETED', { Stage: 'domain-design', Reviewer: 'aidlc-architecture-reviewer-agent', Iteration: '1', Verdict: 'NOT-READY' }],
      [144, 'Review Complete', 'REVIEW_COMPLETED', { Stage: 'domain-design', Reviewer: 'aidlc-architecture-reviewer-agent', Iteration: '2', Verdict: 'READY' }],
      [146, 'Awaiting Approval', 'STAGE_AWAITING_APPROVAL', { Stage: 'domain-design', Artifacts: 'components.md, decisions.md' }],
    ]),
  );
  const out = (rel: string, title: string, body: string) => write(path.join(a, rel), doc(title, body));
  out('ideation/intent-capture/intent-statement.md', 'Intent statement', 'Move the inventory service to an architecture where stock, orders and reporting can change independently.');
  out('ideation/intent-capture/stakeholder-map.md', 'Stakeholder map', '- Warehouse operations\n- Finance reporting\n- Platform team');
  write(path.join(a, 'ideation/intent-capture/intent-capture-questions.md'), '# Questions\n\n## Q1. [Product] Who is the primary user?\n[Answer]: Warehouse staff first, finance reporting second.\n');
  out('ideation/feasibility/feasibility-assessment.md', 'Feasibility assessment', 'Feasible within two quarters if the shared database is split first.');
  out('ideation/feasibility/constraint-register.md', 'Constraints', '- Seven-year order retention\n- No downtime in trading hours');
  out('ideation/feasibility/raid-log.md', 'RAID log', '| Type | Item |\n|---|---|\n| Risk | Reporting queries depend on order tables |');
  out('ideation/scope-definition/scope-document.md', 'Scope', '**In:** stock, orders, reporting, supplier portal.\n\n**Out:** payments.');
  out('ideation/scope-definition/intent-backlog.md', 'Backlog', '1. Split the database\n2. Extract reporting');
  out('inception/practices-discovery/team-practices.md', 'Team practices', 'Trunk-based development, with tests required on every change.');
  out('inception/practices-discovery/discovered-rules.md', 'Discovered rules', '- TypeScript strict mode\n- Conventional commits');
  out('inception/requirements-analysis/requirements.md', 'Requirements', '## Functional\n- R1: Stock levels are correct within 5 seconds of a change.\n\n## Non-functional\n- N1: 99.9% availability in trading hours.\n- N2: Orders kept for seven years.');
  write(path.join(a, 'inception/requirements-analysis/requirements-analysis-questions.md'), '# Questions\n\n## Q1. [Product] What availability target applies to stock lookups?\n[Answer]: 99.9% in trading hours.\n\n## Q2. [Product] Must historic orders be migrated?\n[Answer]: Yes, seven years.\n');
  out('inception/requirements-analysis/reviews/review-01.md', 'Review 1', 'Verdict: READY');
  out('inception/requirements-analysis/memory.md', 'Stage notes', '## Interpretations\n- Treated "trading hours" as 07:00 to 19:00 UK time.');
  out('inception/user-stories/stories.md', 'User stories', '- As a picker, I see live stock for a bin.\n- As a finance analyst, I get the weekly stock report by 08:00 on Monday.');
  out('inception/user-stories/personas.md', 'Personas', '**Picker**, **Finance analyst**, **Supplier**');
  out('inception/domain-design/components.md', 'Components', `## Target state\n\n${mermaid(TARGET)}\nText fallback: the warehouse app and supplier portal call separate stock and orders services, each with its own database. Reporting reads a replica.\n\n## Placing an order\n\n${mermaid(ORDER_FLOW)}\n` + '- **Stock service** owns stock levels and bins.\n- **Orders service** owns orders and their history.\n- **Reporting service** reads from a replica and owns no source data.');
  out('inception/domain-design/decisions.md', 'Decisions', '## D1. Three services, each owning its data\n**Chosen:** B. **Why:** independent change without paying for an event bus yet.');
  write(path.join(a, 'inception/domain-design/domain-design-questions.md'), '# Questions\n\n## Q1. [Architect] Should Reporting read from a replica or its own store?\n[Answer]: A replica for now.\n\n## Q2. [Architect] Who owns the supplier records: Stock or Orders?\n[Answer]:\n\n## Q3. [Architect] Is an event bus allowed in phase one?\n[Answer]: No, phase two.\n');
  out('inception/domain-design/reviews/review-01.md', 'Review 1', '**Verdict:** NOT-READY\n\n### Findings\n\n| ID | Severity | Location | Finding | Required action | Status |\n|---|---|---|---|---|---|\n| R-01 | Major | components.md | Ownership of supplier records is unclear. | Name one owning component. | New |\n');
  out('inception/domain-design/reviews/review-02.md', 'Review 2', 'Verdict: READY');
  out('verification/phase-check-ideation.md', 'Ideation phase check', 'All ideation outputs are present.');
  for (const n of ['business-overview', 'architecture', 'code-structure', 'technology-stack', 'dependencies']) {
    const body = n === 'architecture' ? `Generated from the existing code.\n\n## The system today\n\n${mermaid(TODAY)}\nText fallback: one application serves the warehouse app and supplier portal, and report scripts read its database directly.` : 'Generated from the existing code.';
    write(path.join(root, `aidlc/spaces/default/codekb/inventory-service/${n}.md`), doc(n, body));
  }

  /* ---- Intent 2: a finished bug fix ---- */
  const b = path.join(intents, '261215-login-rate-limit');
  write(path.join(b, 'project-description.json'), JSON.stringify('Login endpoint lets through too many retries'));
  const bm: Record<string, string> = { 'workspace-scaffold': x, 'workspace-detection': x, 'state-init': x };
  for (const s of BUILT_IN_STAGES) if (SCOPES.bugfix.includes(s.number)) bm[s.slug] = x;
  write(path.join(b, 'aidlc-state.md'), stateFile({ project: 'inventory-service', scope: 'bugfix', marks: bm, current: 'deployment-execution', next: 'none', status: 'Completed', phase: 'OPERATION', agent: 'aidlc-pipeline-deploy-agent', updated: -9000, phases: { Initialization: 'Verified', Inception: 'Verified', Construction: 'Verified', Operation: 'Verified' } }));
  write(path.join(b, 'audit/devbox-4f2a.md'), audit([[-10000, 'Workflow Start', 'WORKFLOW_STARTED', { Scope: 'bugfix', Request: 'Login endpoint lets through too many retries' }], [-9000, 'Workflow Complete', 'WORKFLOW_COMPLETED', { Scope: 'bugfix', Details: 'done' }]]));
  write(path.join(b, 'construction/build-and-test/build-and-test-summary.md'), doc('Build and test summary', 'All 212 tests pass.'));

  /* ---- Intent 3: a parked proof of concept ---- */
  const c = path.join(intents, '261220-reporting-poc');
  write(path.join(c, 'project-description.json'), JSON.stringify('Can we serve weekly stock reports from the read replica?'));
  write(path.join(c, 'aidlc-state.md'), stateFile({ project: 'inventory-service', scope: 'poc', marks: { 'workspace-scaffold': x, 'workspace-detection': x, 'state-init': x, 'intent-capture': x, 'reverse-engineering': x, 'requirements-analysis': '-' }, current: 'requirements-analysis', next: 'code-generation', status: 'Running', phase: 'INCEPTION', agent: 'aidlc-product-agent', updated: -2000, extra: `- **Parked**: ${at(-2000)}\n- **Parked At Stage**: requirements-analysis\n- **Parked By**: person\n`, phases: { Initialization: 'Verified', Ideation: 'Verified', Inception: 'Active', Construction: 'Pending' } }));
  write(path.join(c, 'audit/devbox-4f2a.md'), audit([[-2100, 'Workflow Start', 'WORKFLOW_STARTED', { Scope: 'poc', Request: 'Can we serve weekly stock reports from the read replica?' }], [-2050, 'Stage Start', 'STAGE_STARTED', S('requirements-analysis', 'product')], [-2026, 'Artifact Created', 'ARTIFACT_CREATED', { Stage: 'requirements-analysis' }], [-2000, 'Workflow Parked', 'WORKFLOW_PARKED', { Stage: 'requirements-analysis' }]]));
}
