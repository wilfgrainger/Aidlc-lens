/** Shared data shapes. Everything here is plain JSON so it can be posted to a webview. */

export type StageStatus =
  | 'pending' // planned, not started
  | 'active' // the AI is working on it
  | 'awaiting' // waiting for a person to approve
  | 'revising' // sent back, being reworked
  | 'done'
  | 'skipped' // was in the plan, skipped or jumped over
  | 'excluded'; // never part of this plan

export type PhaseId = 'initialization' | 'ideation' | 'inception' | 'construction' | 'operation' | string;

export interface StageDef {
  slug: string;
  number: string;
  name: string;
  phase: PhaseId;
  lead: string;
  support: string[];
  reviewer?: string;
  reviewArtifact?: string;
  produces: string[];
  optional: string[];
  requires: string[];
  perUnit: boolean;
  conditional: boolean;
  mode?: string;
  plugin?: string;
  /** One plain-English sentence for people new to AI-DLC. */
  plain?: string;
}

export type ArtifactKind = 'key' | 'output' | 'questions' | 'review' | 'notes' | 'check' | 'other';

/** A Mermaid diagram found inside a document. */
export interface Diagram {
  title: string;
  /** 1-based line in the file where the diagram's own text starts. */
  line: number;
  source: string;
  /** The plain-text description AI-DLC writes under a diagram, for when it cannot be seen. */
  alt?: string;
  /** How it looked when people last saw it, if the AI has changed it since. */
  previous?: string;
}

export interface Artifact {
  name: string;
  /** Absolute path on disk. */
  path: string;
  /** Path relative to the workspace folder, for display. */
  rel: string;
  kind: ArtifactKind;
  stage?: string;
  unit?: string;
  mtime: number;
  size: number;
  /** Questions files only. */
  questions?: { total: number; open: number; firstOpenLine?: number; items: QuestionItem[] };
  diagrams?: Diagram[];
  /** AI reviews only: what the reviewer still wants looked at, worst first. */
  findings?: Finding[];
}

export interface Finding {
  id: string;
  severity: string;
  text: string;
}

export interface Segment {
  /** 'idle': the AI was meant to be working, but nothing was recorded or its session had ended. */
  kind: 'work' | 'wait' | 'idle';
  from: number;
  to: number;
  open: boolean;
}

export interface StageView extends StageDef {
  status: StageStatus;
  skipReason?: string;
  startedAt?: number;
  completedAt?: number;
  agent?: string;
  segments: Segment[];
  workMs: number;
  waitMs: number;
  idleMs: number;
  revisions: number;
  waitingSince?: number;
  lastFeedback?: string;
  review?: { reviewer: string; verdict: string; iteration: string; at: number };
  /** Results of the framework's automatic checks on this stage's outputs. */
  checks?: { passed: number; failed: number };
  artifacts: Artifact[];
  openQuestions: number;
}

export interface PhaseView {
  id: PhaseId;
  name: string;
  status: string;
  stages: string[];
  done: number;
  planned: number;
}

export type AttentionKind = 'approval' | 'ask' | 'questions' | 'revising' | 'parked' | 'review';

/** One question in a questions file. */
export interface QuestionItem {
  /** Its number, from a heading such as "Q3. Who owns the data?". */
  n?: number;
  /** Who it is for, when the AI has marked it, such as "product owner". */
  who?: string;
  /** The question as written, without its number or who it is for. */
  q: string;
  /** The choices offered, keyed by letter. */
  options: { key: string; text: string }[];
  /** A document the question points to, such as "options.md". */
  see?: string;
  /** The answer, or an empty string when it is still open. */
  a: string;
  /** 1-based line of the answer tag. */
  line: number;
}

export interface AttentionItem {
  kind: AttentionKind;
  title: string;
  detail?: string;
  stage?: string;
  unit?: string;
  since?: number;
  /** Short lines shown under the title, such as the questions themselves. */
  points?: string[];
  /** Several questions asked in one go, to be gone through one at a time. */
  questions?: QuestionItem[];
  /** File to open, with an optional 1-based line. */
  path?: string;
  line?: number;
}

export type FeedKind =
  | 'workflow'
  | 'stage'
  | 'question'
  | 'decision'
  | 'approved'
  | 'rejected'
  | 'skipped'
  | 'review'
  | 'parked'
  | 'unit';

export interface FeedItem {
  at: number;
  kind: FeedKind;
  title: string;
  detail?: string;
  who?: string;
  stage?: string;
  unit?: string;
  /** The options that were on the table, for a choice. */
  options?: string[];
  /** Workflow housekeeping, such as "Does this summary look correct?". Left out unless someone asks for everything. */
  routine?: boolean;
}

export interface TokenCount {
  /** Text sent to the AI for the first time. */
  read: number;
  /** The same text sent again from the cache, which costs far less. */
  reread: number;
  wrote: number;
  /** Missing when AI-DLC has no price for the model. */
  usd?: number;
}
export interface Usage {
  total: TokenCount;
  stages: Record<string, TokenCount>;
  agents: (TokenCount & { name: string })[];
  models: (TokenCount & { name: string })[];
  /** Models with no price, so any cost shown leaves them out. */
  unpriced: string[];
}

export interface UnitRow {
  unit: string;
  owner?: string;
  cells: { stage: string; status: StageStatus }[];
}

export interface IntentSummary {
  dirName: string;
  label: string;
  request?: string;
  scope?: string;
  status: 'running' | 'complete' | 'archived' | 'parked' | 'creating' | 'unknown';
  active: boolean;
  done: number;
  planned: number;
  currentStage?: string;
  waiting: boolean;
  /** The workflow says it is running, but the AI has shown no sign of life since this moment. */
  quiet?: { since: number; ended: boolean };
  updatedAt?: number;
}

export interface IntentView extends IntentSummary {
  path: string;
  statePath: string;
  project?: string;
  projectType?: string;
  depth?: string;
  testStrategy?: string;
  startedAt?: number;
  lifecyclePhase?: string;
  nextStage?: string;
  nextAction?: string;
  activeAgent?: string;
  activeUnit?: string;
  parked?: { at?: number; stage?: string; by?: string };
  phases: PhaseView[];
  stages: StageView[];
  attention: AttentionItem[];
  feed: FeedItem[];
  units: UnitRow[];
  totals: { workMs: number; waitMs: number; idleMs: number; revisions: number; decisions: number; outputs: number };
  usage?: Usage;
  /** Outputs not tied to a stage (phase checks and the like). */
  looseArtifacts: Artifact[];
  auditShards: number;
  lastEventAt?: number;
}

export interface HealthRow {
  label: string;
  value: string;
  level: 'ok' | 'warn' | 'info';
  path?: string;
}

export interface Snapshot {
  /** 'none': no aidlc/ here. 'setup': framework installed, no workflow yet. 'ready': something to show. */
  state: 'none' | 'setup' | 'ready';
  root: string;
  rootName: string;
  demo: boolean;
  now: number;
  harness?: { name: string; dir: string; version?: string; product?: string };
  space: string;
  spaces: string[];
  intents: IntentSummary[];
  intent?: IntentView;
  /** True when the framework has several intents and none is marked active. */
  needsPick: boolean;
  /** True when the user is viewing an intent other than the framework's active one. */
  browsing: boolean;
  health: HealthRow[];
  stageSource: 'project' | 'built-in';
}
