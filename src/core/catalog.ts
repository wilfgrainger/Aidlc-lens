import type { StageDef } from './types';

/**
 * Built-in stage table for AI-DLC 2.12, used only when a project has no
 * `<harness>/tools/data/stage-graph.json`. The project's own file always wins,
 * so plugins and newer framework versions show correctly.
 */

export const PHASES: { id: string; name: string; plain: string }[] = [
  { id: 'initialization', name: 'Initialization', plain: 'Getting the workspace ready.' },
  { id: 'ideation', name: 'Ideation', plain: 'Is this worth doing, and what exactly is it?' },
  { id: 'inception', name: 'Inception', plain: 'What do we need, and how will we split the work?' },
  { id: 'construction', name: 'Construction', plain: 'Design it, build it, test it.' },
  { id: 'operation', name: 'Operation', plain: 'Ship it and keep it healthy.' },
];

const PHASE_BY_DIGIT = ['initialization', 'ideation', 'inception', 'construction', 'operation'];

interface Opt {
  support?: string;
  rev?: string;
  key?: string;
  out?: string;
  opt?: string;
  req?: string;
  unit?: boolean;
  cond?: boolean;
  mode?: string;
}

const rows: [string, string, string, string, string, Opt][] = [
  ['0.1', 'workspace-scaffold', 'Workspace Scaffold', 'orchestrator', 'Creates the folders AI-DLC keeps its records in.', {}],
  ['0.2', 'workspace-detection', 'Workspace Detection', 'orchestrator', 'Looks at the project to see what already exists.', { req: '0.1' }],
  ['0.3', 'state-init', 'State Initialization', 'orchestrator', 'Writes down the plan: which stages will run.', { req: '0.2' }],
  ['1.1', 'intent-capture', 'Intent Capture & Framing', 'product', 'Pins down what we want and why.', { support: 'architect', rev: 'product-lead', key: 'intent-statement', out: 'intent-statement stakeholder-map intent-capture-questions' }],
  ['1.2', 'market-research', 'Market Research', 'product', 'Checks what already exists and whether to build or buy.', { cond: true, req: '1.1', out: 'competitive-analysis market-trends build-vs-buy market-research-questions' }],
  ['1.3', 'feasibility', 'Feasibility & Constraints', 'architect', 'Asks whether it can be done, and what limits apply.', { cond: true, support: 'aws-platform compliance', req: '1.1 1.2', out: 'feasibility-assessment constraint-register raid-log feasibility-questions' }],
  ['1.4', 'scope-definition', 'Scope Definition', 'product', 'Agrees what is in and what is out.', { support: 'delivery', req: '1.1 1.3', out: 'scope-document intent-backlog scope-definition-questions' }],
  ['1.5', 'team-formation', 'Team Formation', 'delivery', 'Works out who is needed and what skills are missing.', { cond: true, req: '1.4', out: 'team-assessment skill-matrix mob-composition team-formation-questions' }],
  ['1.6', 'rough-mockups', 'Rough Mockups', 'design', 'Sketches the idea so everyone pictures the same thing.', { cond: true, support: 'product', rev: 'product-lead', key: 'wireframes', req: '1.4 1.5', out: 'wireframes user-flow rough-mockups-questions' }],
  ['1.7', 'approval-handoff', 'Approval & Handoff', 'delivery', 'Sums up the idea for a go or no-go decision.', { support: 'product', req: '1.1 1.3 1.4 1.5 1.6', out: 'initiative-brief decision-log approval-handoff-questions' }],
  ['2.1', 'reverse-engineering', 'Reverse Engineering', 'developer', 'Reads the existing code and documents how it works today.', { cond: true, mode: 'pipeline', support: 'architect', req: '0.3', out: 'business-overview architecture code-structure api-documentation component-inventory technology-stack dependencies code-quality-assessment' }],
  ['2.2', 'practices-discovery', 'Practices Discovery', 'pipeline-deploy', "Learns the team's existing ways of working from the code.", { cond: true, mode: 'subagent', support: 'quality developer devsecops', req: '0.3 2.1', out: 'team-practices discovered-rules evidence' }],
  ['2.3', 'requirements-analysis', 'Requirements Analysis', 'product', 'Turns the goal into clear requirements, asking questions where it is unsure.', { rev: 'product-lead', key: 'requirements', req: '1.7 2.1', out: 'requirements requirements-analysis-questions', opt: 'traceability' }],
  ['2.4', 'user-stories', 'User Stories', 'product', 'Describes what each kind of user needs to be able to do.', { cond: true, mode: 'mob', support: 'design developer quality', rev: 'product-lead', key: 'stories', req: '2.3', out: 'stories personas user-stories-assessment traceability' }],
  ['2.5', 'refined-mockups', 'Refined Mockups', 'design', 'Detailed screens and how people move through them.', { cond: true, support: 'product', rev: 'product-lead', key: 'mockups', req: '2.4', out: 'mockups interaction-spec design-system-mapping accessibility-checklist refined-mockups-questions', opt: 'mockups-preview' }],
  ['2.6', 'domain-design', 'Domain Design', 'architect', 'Decides the main building blocks and how they fit together.', { cond: true, support: 'aws-platform design', rev: 'architecture-reviewer', key: 'components', req: '2.3 2.5', out: 'components decisions traceability' }],
  ['2.7', 'units-generation', 'Units Generation', 'architect', 'Splits the work into units that can be built separately.', { support: 'delivery', rev: 'architecture-reviewer', key: 'unit-of-work', req: '2.6', out: 'unit-of-work unit-of-work-dependency unit-of-work-story-map traceability' }],
  ['2.8', 'contract-design', 'Contract Design', 'architect', 'Agrees how the units talk to each other.', { cond: true, support: 'aws-platform', rev: 'architecture-reviewer', key: 'contract-summary', req: '2.7', out: 'contract-summary' }],
  ['2.9', 'delivery-planning', 'Delivery Planning', 'delivery', 'Puts the units in order and plans who builds what.', { support: 'architect', req: '2.7', out: 'bolt-plan team-allocation risk-and-sequencing-rationale external-dependency-map delivery-planning-questions' }],
  ['3.1', 'functional-design', 'Functional Design', 'architect', 'Designs what one unit does: its data and its rules.', { cond: true, unit: true, support: 'developer', rev: 'architecture-reviewer', key: 'functional-spec', req: '2.7 2.8', out: 'entities rules functional-spec traceability', opt: 'frontend-components' }],
  ['3.2', 'nfr-requirements', 'NFR Requirements', 'architect', 'Sets targets for speed, security, scale and reliability.', { cond: true, unit: true, support: 'devsecops compliance quality', rev: 'architecture-reviewer', key: 'security-requirements', req: '2.7 3.1', out: 'performance-requirements security-requirements scalability-requirements reliability-requirements observability-requirements tech-stack-decisions traceability' }],
  ['3.3', 'nfr-design', 'NFR Design', 'architect', 'Designs how the unit will meet those targets.', { cond: true, unit: true, support: 'aws-platform', rev: 'architecture-reviewer', key: 'security-design', req: '2.7 3.2', out: 'performance-design security-design scalability-design reliability-design observability-design logical-components traceability' }],
  ['3.4', 'infrastructure-design', 'Infrastructure Design', 'aws-platform', 'Chooses the cloud services and how they are wired up.', { cond: true, unit: true, support: 'devsecops compliance', rev: 'architecture-reviewer', key: 'cicd-pipeline', req: '2.7 3.3', out: 'infrastructure-specification monitoring-design cicd-pipeline traceability' }],
  ['3.5', 'code-generation', 'Code Generation', 'developer', 'Writes the code and its tests.', { unit: true, mode: 'subagent', rev: 'architecture-reviewer', key: 'code-generation-plan', req: '2.7 3.1 3.2 3.3 3.4', out: 'code-generation-plan unit-test-instructions code-summary traceability' }],
  ['3.6', 'build-and-test', 'Build and Test', 'quality', 'Builds everything together and runs the tests.', { support: 'devsecops', req: '3.5', out: 'build-instructions build-and-test-summary build-test-results cross-unit-traceability', opt: 'integration-test-instructions performance-test-instructions security-test-instructions' }],
  ['3.7', 'ci-pipeline', 'CI Pipeline', 'pipeline-deploy', 'Sets up automatic checks for every change.', { cond: true, req: '3.6', out: 'ci-config quality-gates ci-pipeline-questions' }],
  ['4.1', 'deployment-pipeline', 'Deployment Pipeline', 'pipeline-deploy', 'Sets up how releases reach each environment, and how to roll back.', { cond: true, req: '3.7 3.4', out: 'cd-config deployment-strategy rollback-runbook deployment-pipeline-questions' }],
  ['4.2', 'environment-provisioning', 'Environment Provisioning', 'aws-platform', 'Creates the environments the system runs in.', { cond: true, support: 'devsecops compliance', req: '3.4 4.1', out: 'environment-inventory validation-report environment-provisioning-questions' }],
  ['4.3', 'deployment-execution', 'Deployment Execution', 'pipeline-deploy', 'Releases it and checks that it works.', { cond: true, support: 'developer', req: '4.1 4.2', out: 'deployment-log smoke-test-results health-check-report deployment-execution-questions' }],
  ['4.4', 'observability-setup', 'Observability Setup', 'operations', 'Adds dashboards and alarms so problems are seen quickly.', { cond: true, req: '3.3 3.4 4.3', out: 'dashboards alarms slo-config log-queries tracing-config anomaly-config observability-setup-questions' }],
  ['4.5', 'incident-response', 'Incident Response', 'operations', 'Plans what to do when something breaks.', { cond: true, req: '4.4', out: 'runbooks incident-plan escalation-matrix incident-response-questions' }],
  ['4.6', 'performance-validation', 'Performance Validation', 'quality', 'Tests it under load against the agreed targets.', { cond: true, req: '3.2 3.3 4.4', out: 'load-test-plan load-test-results nfr-validation-matrix performance-validation-questions' }],
  ['4.7', 'feedback-optimization', 'Feedback & Optimization', 'operations', 'Reviews cost and performance, and feeds lessons back.', { cond: true, support: 'aws-platform', req: '4.4 4.3 4.5 4.6', out: 'slo-report cost-analysis drift-report feedback-loop feedback-optimization-questions' }],
];

const words = (s?: string) => (s ? s.split(' ').filter(Boolean) : []);
const slugByNumber = new Map(rows.map((r) => [r[0], r[1]]));

export const BUILT_IN_STAGES: StageDef[] = rows.map(([number, slug, name, lead, plain, o]) => ({
  slug,
  number,
  name,
  phase: PHASE_BY_DIGIT[Number(number[0])] ?? 'inception',
  lead,
  support: words(o.support),
  reviewer: o.rev,
  reviewArtifact: o.key,
  produces: words(o.out),
  optional: words(o.opt),
  requires: words(o.req).map((n) => slugByNumber.get(n) ?? n),
  perUnit: !!o.unit,
  conditional: !!o.cond,
  mode: o.mode,
  plain,
}));

const PLAIN = new Map(BUILT_IN_STAGES.map((s) => [s.slug, s.plain]));

/** "aidlc-aws-platform-agent" -> "AWS Platform". */
export function agentLabel(id?: string | null): string {
  if (!id) return '';
  const bare = id.trim().replace(/^aidlc-/, '').replace(/-agent$/, '');
  const special: Record<string, string> = {
    'aws-platform': 'AWS Platform',
    devsecops: 'DevSecOps',
    'pipeline-deploy': 'Pipeline & Deploy',
    orchestrator: 'Orchestrator',
  };
  return special[bare] ?? bare.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export function titleFromSlug(slug: string): string {
  return slug
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => (/^(nfr|ci|cd|api|ui|poc|mvp)$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

const bare = (id: unknown) => (typeof id === 'string' ? id.replace(/^aidlc-/, '').replace(/-agent$/, '') : '');
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Convert a project's stage-graph.json (an array of stages) into StageDefs. Returns null if it isn't usable. */
export function stagesFromGraph(json: unknown): StageDef[] | null {
  if (!Array.isArray(json)) return null;
  const out: StageDef[] = [];
  for (const raw of json) {
    if (!raw || typeof raw !== 'object') continue;
    const s = raw as Record<string, unknown>;
    if (typeof s.slug !== 'string' || s.enabled === false) continue;
    const name = typeof s.name === 'string' ? s.name.replace(/\s*\(per-unit\)\s*$/i, '') : titleFromSlug(s.slug);
    out.push({
      slug: s.slug,
      number: typeof s.number === 'string' ? s.number : String(s.number ?? ''),
      name,
      phase: typeof s.phase === 'string' ? s.phase.toLowerCase() : 'inception',
      lead: bare(s.lead_agent),
      support: strings(s.support_agents).map(bare),
      reviewer: bare(s.reviewer) || undefined,
      reviewArtifact: typeof s.review_artifact === 'string' ? s.review_artifact : undefined,
      produces: strings(s.produces),
      optional: strings(s.optional_produces),
      requires: strings(s.requires_stage),
      perUnit: typeof s.for_each === 'string' && s.for_each.length > 0,
      conditional: s.execution === 'CONDITIONAL',
      mode: typeof s.mode === 'string' ? s.mode : undefined,
      plugin: typeof s.plugin === 'string' ? s.plugin : undefined,
      plain: PLAIN.get(s.slug),
    });
  }
  return out.length ? out : null;
}

export function phaseName(id: string): string {
  return PHASES.find((p) => p.id === id)?.name ?? titleFromSlug(id);
}
