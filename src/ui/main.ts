import { isDecision, notChosen } from '../core/build';
import { agentLabel, PHASES, titleFromSlug } from '../core/catalog';
import { firstToRead, headline, splitAttention, stopwatch } from '../core/lead';
import { axisSpans, timeScale } from '../core/timescale';
import type { FileHit } from '../core/search';
import type { Artifact, AttentionItem, Diagram, FeedItem, IntentView, Snapshot, StageStatus, StageView, TokenCount } from '../core/types';
import { type Changes, changes, drawingOf, listen, mount, mountViewer, slot, zoom } from './draw';
import { marked, markIn } from './find';
import { esc, renderMarkdown } from './markdown';

/* The webview: renders one Snapshot. It holds no data of its own and can only ask the extension to open things. */

declare function acquireVsCodeApi(): { postMessage(m: unknown): void; getState(): unknown; setState(s: unknown): void };
const vscode = acquireVsCodeApi();

type Tab = 'overview' | 'journey' | 'diagrams' | 'timeline' | 'decisions' | 'outputs' | 'guide';
interface UiState {
  tab: Tab;
  stage?: string;
  presenter: boolean;
  filter: string;
  showExcluded: boolean;
  showSupporting: boolean;
  query: string;
  /** Output shown in the preview pane. */
  file?: string;
  /** Output groups the user has opened or closed by hand. */
  groups: Record<string, boolean>;
  /** The diagram filling the screen. */
  viewer?: { path: string; title: string; before: boolean };
  /** Which of several waiting questions presenter mode is on, counting from 0. */
  asking: number;
  /** What is typed in the search box. While it holds something, the results replace the tab. */
  search: string;
}
const saved = (vscode.getState() as Partial<UiState> | undefined) ?? {};
const ui: UiState = { tab: 'overview', presenter: false, filter: 'all', showExcluded: false, showSupporting: false, query: '', groups: {}, asking: 0, ...saved, search: '' };
let snap: Snapshot | undefined;
interface Preview {
  text?: string;
  clipped?: boolean;
  error?: string;
}
const previews = new Map<string, Preview>();
const asked = new Map<string, number>();
/** The latest answer from the extension to a search of the documents. */
let found: { q: string; hits: FileHit[] } | undefined;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
/** The search result being read, so it can be marked in the preview. */
let reading: { path: string; q: string; text: string; scrolled: boolean } | undefined;
let mode: 'sidebar' | 'dashboard' = document.body.dataset.mode === 'sidebar' ? 'sidebar' : 'dashboard';
const root = document.getElementById('app')!;
/** Below this width there is no room for the preview pane, so outputs open in the editor instead. */
const wide = window.matchMedia('(min-width: 60.01rem)');
/** Stages whose status has just changed, so the eye can find them. */
let flash = new Set<string>();
let flashUntil = 0;
const flashing = (slug?: string) => (slug && Date.now() < flashUntil && flash.has(slug) ? ' flash' : '');
/** Reads out changes of state to screen readers. It sits outside the page that gets rebuilt. */
const voice = document.body.appendChild(document.createElement('div'));
voice.className = 'sr';
voice.setAttribute('aria-live', 'polite');

/* ---------- helpers ---------- */

const now = () => (snap?.demo ? snap.now : Date.now());

function dur(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return ms > 0 ? '<1m' : '0m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
const ago = (t?: number) => (t === undefined ? '' : `${dur(Math.max(0, now() - t))} ago`);
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const day = (t: number) => new Date(t).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });

const ICON: Record<string, string> = {
  done: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M4.6 8.3l2.2 2.2 4.6-4.9" fill="none" stroke="var(--bg)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  active: '<svg viewBox="0 0 16 16" class="spin"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-opacity=".25" stroke-width="2"/><path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  awaiting: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M8 4.2v4.6" stroke="var(--bg)" stroke-width="1.9" stroke-linecap="round"/><circle cx="8" cy="11.4" r="1.1" fill="var(--bg)"/></svg>',
  revising: '<svg viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.6-3.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M13.4 2.2v3.2h-3.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  pending: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  skipped: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2.4 2.4"/><path d="M6 5.5l3 2.5-3 2.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  quiet: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5 8h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  search: '<svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  excluded: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.2" fill="currentColor"/></svg>',
  file: '<svg viewBox="0 0 16 16"><path d="M4 1.8h5l3 3v9.4H4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M9 1.8v3h3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  star: '<svg viewBox="0 0 16 16"><path d="M8 1.6l1.9 4 4.4.6-3.2 3 .8 4.3L8 11.4l-3.9 2.1.8-4.3-3.2-3 4.4-.6z" fill="currentColor"/></svg>',
  question: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6.2 6.3a1.9 1.9 0 1 1 2.6 1.8c-.5.3-.8.6-.8 1.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="8" cy="11.4" r=".9" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6.4 5.6v4.8M9.6 5.6v4.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  open: '<svg viewBox="0 0 16 16"><path d="M6 3H3v10h10v-3M9 3h4v4M13 3L7.5 8.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  screen: '<svg viewBox="0 0 16 16"><rect x="1.8" y="2.6" width="12.4" height="8.4" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 13.6h5M8 11v2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  chevron: '<svg viewBox="0 0 16 16"><path d="M6 3.5L10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  close: '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};
const icon = (name: string, cls = '') => `<span class="ic ${cls}" aria-hidden="true">${ICON[name] ?? ''}</span>`;
/** A stage's status, or 'quiet' when it is meant to be in progress but the AI has gone silent. */
type Look = StageStatus | 'quiet';
const statusIcon = (s: Look) => icon(s, `st-${s}`);
const look = (it: IntentView, s: StageView): Look => (it.quiet && s.slug === it.currentStage && (s.status === 'active' || s.status === 'revising') ? 'quiet' : s.status);

const STATUS_WORD: Record<StageStatus, string> = {
  pending: 'Not started',
  active: 'In progress',
  awaiting: 'Waiting for approval',
  revising: 'Being reworked',
  done: 'Done',
  skipped: 'Skipped',
  excluded: 'Not in this plan',
};

const wordFor = (it: IntentView, s: StageView) => (look(it, s) === 'quiet' ? (it.quiet!.ended ? 'Stopped part-way' : 'No sign of activity') : STATUS_WORD[s.status]);

const stageOf = (it: IntentView, slug?: string) => (slug ? it.stages.find((s) => s.slug === slug) : undefined);
const readable = (a: Artifact) => a.kind === 'key' || a.kind === 'output';

function act(action: string, data: Record<string, string | number | undefined> = {}): string {
  const attrs = Object.entries(data)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => ` data-${k}="${esc(v)}"`)
    .join('');
  return `data-act="${action}"${attrs}`;
}

/* ---------- pieces ---------- */

function ring(done: number, planned: number, size = 'lg'): string {
  const frac = planned ? done / planned : 0;
  const c = 2 * Math.PI * 42;
  return `<div class="ring ring-${size}" role="img" aria-label="${done} of ${planned} stages done">
    <svg viewBox="0 0 100 100"><circle class="ring-bg" cx="50" cy="50" r="42"/><circle class="ring-fg" cx="50" cy="50" r="42" stroke-dasharray="${(frac * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 50 50)"/></svg>
    <div class="ring-label"><b>${Math.round(frac * 100)}%</b><span>${done} of ${planned}</span></div></div>`;
}

/** Counts up by itself; see the one-second timer at the end of this file. */
function timer(since?: number, label = ''): string {
  return since === undefined ? '' : `<div class="clock"><b data-since="${since}">${stopwatch(now() - since)}</b><span>${esc(label)}</span></div>`;
}

/** The choices for a waiting question, numbered as they are in the chat. */
const optionList = (a?: AttentionItem) => (a?.kind === 'ask' && a.points?.length ? `<ol class="options">${a.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ol>` : '');
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The first few of several waiting questions. */
function askedList(a: AttentionItem | undefined, max: number): string {
  const qs = a?.questions;
  if (!qs) return '';
  const more = qs.length - max;
  return `<ul class="options">${qs.slice(0, max).map((q) => `<li>${q.who ? `<span class="role">${esc(sentence(q.who))}</span>` : ''}${esc(q.q)}</li>`).join('')}</ul>${more > 0 ? `<p class="muted">and ${more} more</p>` : ''}`;
}
const askedButton = (go: string) => `<button class="btn primary" ${go}>${icon('screen')} Go through them one by one</button>`;

/** One of several waiting questions, large, with its choices numbered as they are in the chat. */
function askedOne(a: AttentionItem): string {
  const qs = a.questions!;
  const at = Math.min(Math.max(0, ui.asking), qs.length - 1);
  const q = qs[at];
  const step = (by: number, label: string, off: boolean) => `<button class="btn" ${act('asking', { by })}${off ? ' disabled' : ''}>${label}</button>`;
  return `<p class="show-who"><b>${q.n === undefined ? `Question ${at + 1}` : `Q${q.n}`}</b>${q.who ? ` for the ${esc(q.who)}` : ''}</p>
    <h1 class="long">${esc(q.q)}</h1>
    ${q.options.length ? `<ol class="options">${q.options.map((o) => `<li>${esc(o.text)}</li>`).join('')}</ol>` : ''}
    <div class="show-step">${step(-1, '‹ Back', at === 0)}<span>${at + 1} of ${qs.length}</span>${step(1, 'Next ›', at === qs.length - 1)}<span class="muted">Use ← and →. Type the answers in the AI chat.</span></div>`;
}

const readButton = (a?: AttentionItem) => (a?.path ? `<button class="btn primary" ${act('open', { path: a.path, line: a.line })}>${icon('file')} Read ${esc(a.path.split(/[\\/]/).pop())}</button>` : '');

function attentionCard(a: AttentionItem): string {
  const ic = a.kind === 'approval' ? 'awaiting' : a.kind === 'questions' || a.kind === 'ask' ? 'question' : a.kind === 'parked' ? 'pause' : a.kind === 'revising' ? 'revising' : 'awaiting';
  const data = a.path ? act('open', { path: a.path, line: a.line }) : act('stage', { stage: a.stage });
  return `<button class="need need-${a.kind}" ${data}>
    ${icon(ic)}
    <span class="need-body"><b>${esc(a.title)}</b>${a.detail ? `<span>${esc(a.detail)}</span>` : ''}${a.points?.length ? `<ul class="points">${a.points.slice(0, 6).map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}${(a.points?.length ?? 0) > 6 ? `<span>and ${a.points!.length - 6} more</span>` : ''}</span>
    ${a.since ? `<span class="need-since" title="${esc(new Date(a.since).toLocaleString())}">${esc(dur(Math.max(0, now() - a.since)))}</span>` : ''}
  </button>`;
}

function phaseRibbon(it: IntentView): string {
  return `<div class="ribbon">${it.phases
    .filter((p) => p.planned > 0)
    .map((p) => {
      const stages = p.stages.map((s) => stageOf(it, s)!).filter((s) => s.status !== 'excluded');
      const state = p.done === p.planned ? 'done' : stages.some((s) => ['active', 'awaiting', 'revising'].includes(s.status)) ? 'live' : p.done ? 'part' : 'todo';
      return `<div class="rib rib-${state}"><div class="rib-head"><b>${esc(p.name)}</b><span>${p.done}/${p.planned}</span></div>
        <div class="pips">${stages.map((s) => `<button class="pip st-${look(it, s)}" title="${esc(`${s.name}: ${wordFor(it, s)}`)}" ${act('stage', { stage: s.slug })}></button>`).join('')}</div></div>`;
    })
    .join('')}</div>`;
}

function chip(text?: string, cls = ''): string {
  return text ? `<span class="chip ${cls}">${esc(text)}</span>` : '';
}

function banner(s: Snapshot): string {
  const out: string[] = [];
  if (s.demo) out.push(`<div class="banner">You are looking at demo data, not your project. <button class="link" ${act('command', { id: 'aidlcLens.exitDemo' })}>Exit demo</button></div>`);
  if (s.browsing && s.intent) {
    const activeOne = s.intents.find((i) => i.active);
    out.push(`<div class="banner">Viewing <b>${esc(s.intent.label)}</b>. The framework's active intent is ${esc(activeOne?.label ?? 'another one')}. <button class="link" ${act('view', { intent: activeOne?.dirName })}>Go to it</button></div>`);
  }
  return out.join('');
}

function empty(s: Snapshot): string {
  const demo = `<button class="btn" ${act('command', { id: 'aidlcLens.showDemo' })}>See it with demo data</button>`;
  if (s.needsPick) {
    return `<div class="empty"><h2>Which intent?</h2><p>This workspace has several intents and none is marked active.</p>
      <div class="pick">${s.intents.map((i) => `<button class="need" ${act('view', { intent: i.dirName })}><span class="need-body"><b>${esc(i.label)}</b><span>${esc(i.scope ?? '')} · ${i.done}/${i.planned} stages · ${esc(i.status)}</span></span></button>`).join('')}</div></div>`;
  }
  if (s.state === 'setup') {
    return `<div class="empty"><h2>AI-DLC is set up. No workflow yet.</h2><p>Start one in your AI chat:</p><pre>/aidlc &lt;what you want to build&gt;</pre><p>This page fills in by itself as the workflow runs.</p>${demo}</div>`;
  }
  return `<div class="empty"><h2>No AI-DLC project here</h2><p>Open a folder that has an <code>aidlc/</code> directory, or set AI-DLC up in this one:</p><pre>aidlc config --harness claude</pre>${demo}</div>`;
}

/* ---------- diagrams ---------- */

interface Figure {
  d: Diagram;
  a: Artifact;
  stage?: StageView;
}

/** Every diagram in the intent: the current stage's first, then the latest stages. */
function figures(it: IntentView): Figure[] {
  const order = [...it.stages].reverse().sort((x, y) => Number(y.slug === it.currentStage) - Number(x.slug === it.currentStage));
  return [
    ...order.flatMap((stage) => stage.artifacts.flatMap((a) => (a.diagrams ?? []).map((d) => ({ d, a, stage })))),
    ...it.looseArtifacts.flatMap((a) => (a.diagrams ?? []).map((d) => ({ d, a, stage: undefined }))),
  ];
}

const rank = (f: Figure) => (/^(components|architecture)\./i.test(f.a.name) ? 0 : f.a.kind === 'key' ? 1 : 2);

/** The one picture to put up: the architecture of the given stage, else of the latest stage that drew one. */
function mainFigure(it: IntentView, slug?: string): Figure | undefined {
  const all = figures(it).filter((f) => readable(f.a));
  const stage = (all.find((f) => f.stage?.slug === slug) ?? all[0])?.stage;
  return all.filter((f) => f.stage === stage).sort((x, y) => rank(x) - rank(y))[0];
}

/** Wide drawings need the full width to stay readable. Known once they have been drawn. */
const isWide = (f: Figure) => {
  const d = drawingOf(f.d.source);
  return !!d?.width && !!d.height && d.width / d.height > 1.8;
};

function figure(f: Figure, cls = '', caption = true): string {
  return `<button class="figure ${cls}" ${act('diagram', { path: f.a.path, title: f.d.title })} aria-label="Open diagram: ${esc(f.d.title)}">
    <span class="frame">${slot(f.d.source)}</span>
    ${caption ? `<span class="cap"><b>${esc(f.d.title)}</b><span>${esc([f.stage?.name, f.a.name].filter(Boolean).join(' · '))}</span>${f.d.previous ? '<i class="chip warn">Changed</i>' : ''}</span>` : ''}
  </button>`;
}

function sidebar(s: Snapshot): string {
  const it = s.intent;
  if (!it) return banner(s) + empty(s);
  const { lead, rest } = splitAttention(it);
  const h = headline(it, lead);
  return `${banner(s)}
  <section class="side">
    <button class="side-top st-${h.cls}${flashing(h.stage?.slug)}" ${act('stage', { stage: h.stage?.slug })}>
      ${ring(it.done, it.planned, 'sm')}
      <span class="side-title"><span class="eyebrow">${esc(h.word)}</span><b>${esc(h.title)}</b><span class="muted">${esc(it.label)}${it.scope && titleFromSlug(it.scope) !== it.label ? ` · ${esc(titleFromSlug(it.scope))}` : ''}</span></span>
    </button>
    ${lead?.questions ? askedList(lead, 3) + askedButton(act('command', { id: 'aidlcLens.presenter' })) : optionList(lead) + readButton(lead)}
    <div class="side-actions">
      <button class="btn${lead?.path ? '' : ' primary'}" ${act('command', { id: 'aidlcLens.openDashboard' })}>Dashboard</button>
      ${lead?.questions ? '' : `<button class="btn" ${act('command', { id: 'aidlcLens.presenter' })}>${icon('screen')} Present</button>`}
    </div>
    ${rest.length ? `<h3>${lead ? 'Also' : 'Needs you'}</h3>${rest.map(attentionCard).join('')}` : ''}
    <p class="side-plain">${esc(it.quiet ? h.sub : (h.plain ?? h.sub))}</p>
    ${phaseRibbon(it)}
  </section>`;
}

/* ---------- dashboard tabs ---------- */

function upNext(it: IntentView, n: number): StageView[] {
  return it.stages.filter((s) => s.status === 'pending').slice(0, n);
}

function overview(it: IntentView): string {
  const { lead, rest } = splitAttention(it);
  const h = headline(it, lead);
  const fig = mainFigure(it, h.stage?.slug);
  const next = upNext(it, 3);
  const recent = it.feed.filter(isDecision).reverse().slice(0, 5);
  const count = (n: number, one: string, many: string, tab: Tab, filter?: string) => `<button class="count" ${act('tab', { tab, filter })}><b>${n}</b><span>${n === 1 ? one : many}</span></button>`;
  return `<div class="grid2">
    <div class="col"><section class="card hero st-${h.cls}${flashing(h.stage?.slug)}">
      <div class="hero-main">
        <span class="eyebrow">${statusIcon(h.cls as Look)} ${esc(h.word)}</span>
        <h1${h.title.length > 60 ? ' class="long"' : ''}>${esc(h.title)}</h1>
        ${h.plain ? `<p class="lead">${esc(h.plain)}</p>` : ''}
        ${askedList(lead, 4) || optionList(lead)}
        <p class="muted">${esc(h.sub)}</p>
        ${lead?.kind === 'revising' && lead.detail ? `<p class="note warn"><b>The feedback</b><br>${esc(lead.detail)}</p>` : ''}
        <div class="hero-actions">
          ${lead?.questions ? `${askedButton(act('presenter'))}<button class="btn" ${act('open', { path: lead.path, line: lead.line })}>${icon('file')} Open the questions file</button>` : readButton(lead)}
          ${h.stage ? `<button class="btn" ${act('stage', { stage: h.stage.slug })}>Stage details</button>` : ''}
          <span class="muted">${esc([h.stage?.agent && `Led by ${h.stage.agent}`, it.activeUnit && `unit ${it.activeUnit}`, h.stage?.revisions && `sent back ${h.stage.revisions}×`].filter(Boolean).join(' · '))}</span>
        </div>
      </div>
      ${timer(h.since, h.sinceLabel)}
    </section>
    ${fig ? `<section class="card picture"><h3>The picture <button class="link" ${act('tab', { tab: 'diagrams' })}>All ${figures(it).length}</button></h3>${figure(fig, isWide(fig) ? 'wide' : '')}</section>` : ''}</div>
    <section class="card">
      ${rest.length ? `<h3>${lead ? 'Also needs a look' : 'Needs a look'}</h3><div class="needs">${rest.map(attentionCard).join('')}</div>` : ''}
      <h3>Up next</h3>${
        next.length
          ? next.map((s) => `<button class="row" ${act('stage', { stage: s.slug })}>${statusIcon(s.status)}<span class="row-body"><b>${esc(s.name)}</b><span>${esc(s.plain ?? '')}</span></span></button>`).join('')
          : '<p class="muted">No more stages planned.</p>'
      }</section>
  </div>
  ${phaseRibbon(it)}
  <div class="grid2">
    <section class="card"><h3>Latest decisions <button class="link" ${act('tab', { tab: 'decisions', filter: 'everything' })}>Everything</button></h3>${recent.length ? `<div class="feed compact">${recent.map(feedRow).join('')}</div>` : '<p class="muted">Nothing decided yet.</p>'}</section>
    <section class="card"><h3>Where the time went</h3>
      ${split(it)}
      ${it.usage ? `<p class="spend">The AI wrote <b>${amount(it.usage.total.wrote)}</b> tokens${it.usage.total.usd ? `, costing about <b>${money(it.usage.total.usd)}</b>` : ''}. <button class="link" ${act('tab', { tab: 'timeline' })}>Details</button></p>` : ''}
      <div class="counts">
        ${count(it.totals.decisions, 'decision', 'decisions', 'decisions', 'all')}
        ${count(it.totals.outputs, 'output', 'outputs', 'outputs')}
        ${count(it.totals.revisions, 'time sent back', 'times sent back', 'decisions', 'rejected')}
      </div>
    </section>
  </div>`;
}

/** AI time against people time, as one bar. */
function split(it: IntentView): string {
  const { workMs, waitMs, idleMs } = it.totals;
  const total = workMs + waitMs;
  if (!total && !idleMs) return '<p class="muted">Timings appear once a stage has started.</p>';
  return `<div class="split"><i class="seg-work" data-p="${workMs / (total || 1)}"></i><i class="seg-wait" data-p="${waitMs / (total || 1)}"></i></div>
    <div class="split-key"><span><i class="dot seg-work"></i> AI working <b>${dur(workMs)}</b></span><span><i class="dot seg-wait"></i> Waiting on people <b>${dur(waitMs)}</b></span></div>
    ${idleMs >= 60_000 ? `<p class="muted idle">Left out: <b>${dur(idleMs)}</b> when the AI was not running or nothing was recorded.</p>` : ''}`;
}

/* ---------- presenter: one screen, readable from the back of the room ---------- */

function presenter(s: Snapshot, it: IntentView): string {
  const { lead, rest } = splitAttention(it);
  const h = headline(it, lead);
  // One thing at a time: a question being asked now comes before questions left open in a file.
  const open = lead?.kind === 'ask' ? undefined : (rest.find((a) => a.kind === 'questions' && a.points?.length) ?? rest.find((a) => a.kind === 'review' && a.points?.length));
  const openCount = open?.kind === 'review' ? open.points!.length : (stageOf(it, open?.stage)?.artifacts.find((a) => a.path === open?.path)?.questions?.open ?? 0);
  const shown = open?.points?.slice(0, 3) ?? [];
  const more = openCount - shown.length;
  const next = upNext(it, 1)[0];
  const last = [...it.feed].reverse().find(isDecision);
  // A question gets the whole screen unless its own stage has drawn something. D still opens the diagram.
  const drawn = mainFigure(it, h.stage?.slug ?? it.currentStage);
  const fig = lead?.kind === 'ask' && (lead.questions || drawn?.stage?.slug !== lead.stage) ? undefined : drawn;
  const stacked = !!fig && isWide(fig);
  return `<div class="show st-${h.cls}${stacked ? ' stacked' : ''}">
    ${banner(s)}
    <header class="show-top"><span><b>${esc(it.label)}</b> <span class="muted">${esc(s.rootName)}</span></span>
      <span class="show-tools"><span class="muted">${it.done} of ${it.planned} stages</span><button class="btn" ${act('presenter')} title="Esc">Exit presenter</button></span></header>
    <div class="show-body${fig ? ' with-figure' : ''}"><main class="show-main">
      <div class="show-state${flashing(h.stage?.slug)}"><span class="show-word">${statusIcon(h.cls as Look)} ${esc(h.word)}</span>${timer(h.since, h.sinceLabel)}</div>
      ${lead?.questions ? askedOne(lead) : `<h1${h.title.length > 60 ? ' class="long"' : ''}>${esc(h.title)}</h1>
      ${optionList(lead) || (it.quiet || h.plain ? `<p class="show-plain">${esc(it.quiet ? h.sub : h.plain)}</p>` : '')}`}
      ${open ? `<div class="show-open"><span class="eyebrow">${open.kind === 'review' ? 'The AI reviewer still has doubts' : 'Still to answer'}${more > 0 ? ` · ${more} more in the file` : ''}</span><ul class="options">${shown.map((p) => `<li title="${esc(p)}"><span>${esc(p)}</span></li>`).join('')}</ul></div>` : ''}
      ${lead?.questions ? '' : readButton(lead)}
    </main>
    ${fig ? `<aside class="show-figure">${figure(fig, 'big', false)}<p><b>${esc(fig.d.title)}</b> <span class="muted">${esc(fig.stage?.name ?? '')} · click or press D to enlarge</span></p></aside>` : ''}</div>
    <footer>
      ${phaseRibbon(it)}
      <div class="show-foot">${last ? `<p><span class="eyebrow">Last decision</span><b>${esc(last.title)}</b>${last.detail && (last.kind === 'question' || last.kind === 'decision') ? ` <span class="muted">${esc(last.detail)}</span>` : ''}</p>` : ''}${next ? `<p><span class="eyebrow">Up next</span><b>${esc(next.name)}</b> <span class="muted">${esc(next.plain ?? '')}</span></p>` : ''}</div>
    </footer>
  </div>`;
}

function stageCard(it: IntentView, s: StageView): string {
  const live = s.slug === it.currentStage && (it.status === 'running' || it.status === 'parked');
  const files = s.artifacts.filter(readable).length;
  const drawn = s.artifacts.reduce((n, a) => n + (a.diagrams?.length ?? 0), 0);
  const as = look(it, s);
  const meta = [
    as === 'quiet' ? wordFor(it, s) : s.agent,
    s.status === 'awaiting' && s.waitingSince ? `waiting ${dur(Math.max(0, now() - s.waitingSince))}` : s.workMs + s.waitMs > 0 ? dur(s.workMs + s.waitMs) : '',
  ].filter(Boolean);
  const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const badges = [
    s.openQuestions ? `<i class="badge q">${many(s.openQuestions, 'open question')}</i>` : '',
    s.revisions ? `<i class="badge r">sent back ${s.revisions}×</i>` : '',
    files ? `<i class="badge">${many(files, 'output')}</i>` : '',
    drawn ? `<i class="badge">${many(drawn, 'diagram')}</i>` : '',
  ].join('');
  return `<button class="stage st-${as}${live ? ' live' : ''}${ui.stage === s.slug ? ' sel' : ''}${flashing(s.slug)}" ${act('stage', { stage: s.slug })}${live ? ' aria-current="step"' : ''}>
    ${statusIcon(as)}
    <span class="stage-body">${live ? '<em class="here">You are here</em>' : ''}<b>${esc(s.name)}</b><span>${esc(meta.join(' · ') || STATUS_WORD[s.status])}</span>${badges ? `<span class="badges">${badges}</span>` : ''}</span>
  </button>`;
}

function journey(it: IntentView): string {
  const hidden = it.stages.filter((s) => s.status === 'excluded').length;
  const cols = it.phases
    .filter((p) => ui.showExcluded || p.planned > 0)
    .map((p) => {
      const stages = p.stages.map((s) => stageOf(it, s)!).filter((s) => ui.showExcluded || s.status !== 'excluded');
      // Setting up is three short steps; once done it gets out of the way.
      const slim = p.id === 'initialization' && p.done === p.planned;
      return `<div class="lane${slim ? ' slim' : ''}"><div class="lane-head"><b>${esc(p.name)}</b><span>${p.done}/${p.planned}</span></div>
        <div class="meter"><i data-p="${p.planned ? p.done / p.planned : 0}"></i></div>
        ${stages.map((s) => (slim ? `<button class="row st-${s.status}" ${act('stage', { stage: s.slug })}>${statusIcon(s.status)}<span class="row-body"><span>${esc(s.name)}</span></span></button>` : stageCard(it, s))).join('')}</div>`;
    })
    .join('');
  const units = it.units.length
    ? `<section class="card"><h3>Units</h3><table class="units"><tr><th>Unit</th><th>Owner</th>${it.units[0].cells.map((c) => `<th>${esc(stageOf(it, c.stage)?.name ?? c.stage)}</th>`).join('')}</tr>
        ${it.units.map((u) => `<tr><td><b>${esc(u.unit)}</b></td><td>${esc(u.owner ?? '')}</td>${u.cells.map((c) => `<td title="${esc(STATUS_WORD[c.status])}">${statusIcon(c.status)}<span class="sr">${esc(STATUS_WORD[c.status])}</span></td>`).join('')}</tr>`).join('')}</table></section>`
    : '';
  return `<div class="toolbar"><div class="legend">${(['done', 'active', 'awaiting', 'revising', 'pending', 'skipped'] as StageStatus[]).map((s) => `<span>${statusIcon(s)} ${STATUS_WORD[s]}</span>`).join('')}</div>
    ${hidden ? `<label class="toggle"><input type="checkbox" data-toggle="showExcluded" ${ui.showExcluded ? 'checked' : ''}> Show ${hidden} stages not in this plan</label>` : ''}</div>
    <div class="lanes">${cols}</div>${units}`;
}

function timeline(it: IntentView): string {
  const rows = it.stages.filter((s) => s.segments.length && s.workMs + s.waitMs + s.idleMs > 0);
  if (!rows.length) return `<div class="empty"><h2>No timings yet</h2><p>Timings come from the audit trail, which fills in as stages run.</p></div>`;
  const scale = timeScale(rows.flatMap((s) => axisSpans(s.segments)), -new Date().getTimezoneOffset());
  const days = scale.blocks.length && day(scale.blocks[0].from) !== day(scale.blocks[scale.blocks.length - 1].to);
  const label = (t: number) => (days ? `${new Date(t).toLocaleDateString([], { weekday: 'short' })} ${clock(t)}` : clock(t));
  const longest = rows.flatMap((s) => s.segments.filter((g) => g.kind === 'wait').map((g) => ({ s, g }))).sort((a, b) => b.g.to - b.g.from - (a.g.to - a.g.from))[0];
  const axis = `<div class="tl-row tl-axis" aria-hidden="true"><span></span><span class="tl-bar">${scale.ticks.map((t) => `<em class="tick" data-x="${t.x}">${esc(label(t.at))}</em>`).join('')}${scale.gaps.map((g) => `<em class="gap" data-x="${g.x}" title="${esc(`${dur(g.ms)} is left out here`)}">≈</em>`).join('')}</span><span></span></div>`;
  return `<section class="card">${split(it)}
      ${longest ? `<p class="longest">Longest wait for a person: <b>${dur(longest.g.to - longest.g.from)}</b> on <button class="link" ${act('stage', { stage: longest.s.slug })}>${esc(longest.s.name)}</button>${longest.g.open ? ', and still waiting' : `, from ${esc(label(longest.g.from))}`}.</p>` : ''}</section>
    <section class="card tl">${axis}${rows
      .map((s) => {
        const bars = s.segments
          .filter((g) => g.to > g.from && g.kind !== 'idle')
          .map((g) => `<i class="seg-${g.kind}${g.open ? ' open' : ''}" data-x="${scale.x(g.from)}" data-p="${scale.x(g.to) - scale.x(g.from)}" title="${esc(`${g.kind === 'work' ? 'AI working' : 'Waiting on people'}: ${dur(g.to - g.from)} (${clock(g.from)} to ${g.open ? 'now' : clock(g.to)})`)}"></i>`)
          .join('');
        return `<button class="tl-row" ${act('stage', { stage: s.slug })}>
          <span class="tl-name">${statusIcon(look(it, s))}<b>${esc(s.name)}</b></span>
          <span class="tl-bar">${bars}</span>
          <span class="tl-num">${dur(s.workMs)}${s.waitMs ? ` <em>+ ${dur(s.waitMs)}</em>` : ''}</span>
        </button>`;
      })
      .join('')}</section>
    <p class="muted small">Times come from the audit trail. Time after the AI's session ended, or more than 30 minutes with nothing recorded, is not counted as work.${scale.gaps.length ? ' ≈ marks a long stretch, such as overnight, that is left off the axis.' : ''}</p>
    ${tokens(it)}`;
}

/** 950, 47.6k, 4.1M */
const amount = (n: number) => (n < 1000 ? String(n) : n < 999_500 ? `${(n / 1000).toFixed(n < 99_950 ? 1 : 0)}k` : `${(n / 1e6).toFixed(1)}M`);
const money = (usd: number) => (usd < 0.01 ? 'under $0.01' : `$${usd.toFixed(2)}`);

/** What the workflow has used, by stage and by agent, from AI-DLC's own ledger. */
function tokens(it: IntentView): string {
  const u = it.usage;
  if (!u) return '';
  const priced = u.total.usd !== undefined;
  const table = (label: string, rows: (TokenCount & { name: string })[]) => {
    const most = Math.max(...rows.map((r) => r.wrote), 1);
    return `<table class="units use"><thead><tr><th>${label}</th><th class="n">Written</th><th class="n">Read</th><th class="n">Re-read</th>${priced ? '<th class="n">About</th>' : ''}</tr></thead><tbody>${rows
      .map((r) => `<tr><td><b>${esc(r.name)}</b><span class="use-bar"><i data-p="${r.wrote / most}"></i></span></td><td class="n">${amount(r.wrote)}</td><td class="n">${amount(r.read)}</td><td class="n">${amount(r.reread)}</td>${priced ? `<td class="n">${r.usd ? money(r.usd) : '–'}</td>` : ''}</tr>`)
      .join('')}</tbody></table>`;
  };
  const stages = it.stages.filter((s) => u.stages[s.slug]).map((s) => ({ name: s.name, ...u.stages[s.slug] }));
  return `<section class="card used"><h3>What the AI has used</h3>
    <p class="use-total"><b>${amount(u.total.wrote)}</b> tokens written, <b>${amount(u.total.read)}</b> read${u.total.reread ? `, and ${amount(u.total.reread)} re-read from its cache` : ''}${priced ? `. About <b>${money(u.total.usd!)}</b>` : ''}.</p>
    <div class="uses">${stages.length ? table('Stage', stages) : ''}${u.agents.length ? table('Agent', u.agents) : ''}</div>
    <p class="muted small">A token is roughly three-quarters of a word. ${
      priced ? `Costs are AI-DLC's estimates at list prices${u.unpriced.length ? `, and leave out ${esc(u.unpriced.join(', '))}, which it has no price for` : ''}. Your bill may differ.` : `No cost is shown because AI-DLC has no price for ${esc(u.unpriced.join(', ') || 'this model')}.`
    }</p></section>`;
}

const FEED_ICON: Record<string, string> = { approved: 'done', rejected: 'revising', question: 'question', decision: 'star', skipped: 'skipped', review: 'file', parked: 'pause', workflow: 'pending', stage: 'active', unit: 'pending' };

/** Approval comments that add nothing to the word "approved". */
const NOTHING_TO_ADD = /^\s*(approve|approved|good|looks (good|right|correct|fine)|ok|okay|yes|lgtm)[.!]?\s*$/i;

function feedRow(x: FeedItem): string {
  const detail = x.kind === 'approved' && NOTHING_TO_ADD.test(x.detail ?? '') ? '' : x.detail;
  const others = notChosen(x);
  return `<div class="feed-row fk-${x.kind}">
    <span class="feed-time">${esc(clock(x.at))}</span>
    ${icon(FEED_ICON[x.kind] ?? 'pending', x.kind === 'stage' ? 'still' : '')}
    <div class="feed-body"><b>${esc(x.title)}</b>${x.who ? ` <span class="who">${esc(x.who)}</span>` : ''}
      ${detail ? `<p>${esc(detail)}</p>` : ''}
      ${others.length ? `<p class="others">Not chosen: ${others.map((o) => `<s>${esc(o)}</s>`).join(' ')}</p>` : ''}</div>
  </div>`;
}

function decisions(it: IntentView): string {
  const filters: [string, string, (x: FeedItem) => boolean][] = [
    ['all', 'Decisions', isDecision],
    ['question', 'Answers', (x) => isDecision(x) && x.kind === 'question'],
    ['decision', 'Choices', (x) => isDecision(x) && x.kind === 'decision'],
    ['approved', 'Approvals', (x) => x.kind === 'approved'],
    ['rejected', 'Sent back', (x) => x.kind === 'rejected'],
    ['everything', 'Everything', () => true],
  ];
  const active = filters.find((f) => f[0] === ui.filter) ?? filters[0];
  const items = it.feed.filter(active[2]).reverse();
  let last = '';
  const body = items
    .map((x) => {
      const where = `${stageOf(it, x.stage)?.name ?? 'Workflow'} · ${day(x.at)}`;
      const head = where !== last ? `<h4 class="day">${esc(where)}</h4>` : '';
      last = where;
      return head + feedRow(x);
    })
    .join('');
  return `<div class="toolbar"><div class="chips">${filters.map(([id, label, fn]) => `<button class="chipbtn${active[0] === id ? ' on' : ''}" aria-pressed="${active[0] === id}" ${act('filter', { filter: id })}>${esc(label)} <i>${it.feed.filter(fn).length}</i></button>`).join('')}</div>
    <button class="btn" ${act('command', { id: 'aidlcLens.copyDecisions' })}>Copy as Markdown</button></div>
    <div class="legend keys">${([['approved', 'Approved'], ['rejected', 'Sent back'], ['question', 'Answer'], ['decision', 'Choice']] as const).map(([k, label]) => `<span class="fk-${k}">${icon(FEED_ICON[k])} ${label}</span>`).join('')}</div>
    <section class="card">${body ? `<div class="feed">${body}</div>` : '<p class="muted">Nothing here yet. Answers, choices and approvals appear as the workflow records them.</p>'}</section>`;
}

const KIND_LABEL: Record<string, string> = { key: 'Read this first', output: 'Output', questions: 'Questions', review: 'AI review', notes: 'Stage notes', check: 'Phase check', other: 'Other' };

function fileRow(a: Artifact, showStage = false, it?: IntentView): string {
  const q = a.questions ? ` · ${a.questions.open ? `${a.questions.open} unanswered` : `${a.questions.total} answered`}` : '';
  return `<button class="row file k-${a.kind}" ${act('open', { path: a.path, line: a.questions?.firstOpenLine })} title="${esc(a.rel)}">
    ${icon(a.kind === 'key' ? 'star' : a.kind === 'questions' ? 'question' : 'file')}
    <span class="row-body"><b>${esc(a.name)}</b><span>${esc([showStage && it ? stageOf(it, a.stage)?.name : '', a.unit ? `Unit ${a.unit}` : '', KIND_LABEL[a.kind], `changed ${ago(a.mtime)}`].filter(Boolean).join(' · '))}${esc(q)}</span></span>
    ${icon('open', 'dim')}
  </button>`;
}

/** One line per file. Selecting it shows the text beside the list. */
function outputRow(a: Artifact): string {
  const note = [a.unit && `unit ${a.unit}`, a.questions?.open ? `${a.questions.open} unanswered` : a.kind !== 'output' && a.kind !== 'key' ? KIND_LABEL[a.kind].toLowerCase() : ''].filter(Boolean).join(' · ');
  const on = ui.file === a.path;
  return `<button class="line file k-${a.kind}${on ? ' on' : ''}" ${act('file', { path: a.path, line: a.questions?.firstOpenLine })} aria-pressed="${on}" title="${esc(a.rel)}">
    ${icon(a.kind === 'key' ? 'star' : a.kind === 'questions' ? 'question' : 'file')}<b>${esc(a.name)}</b>${note ? `<span>${esc(note)}</span>` : ''}</button>`;
}

function preview(it: IntentView, a?: Artifact): string {
  if (!a) return '<section class="card preview"><p class="muted">Choose an output to read it here.</p></section>';
  const p = previews.get(a.path);
  const stage = stageOf(it, a.stage);
  const diagram = (source: string) => {
    const failed = drawingOf(source);
    if (failed && !failed.el) return `<p class="note warn">This diagram can't be drawn: ${esc(failed.error)}</p><pre><code>${esc(source)}</code></pre>`;
    const d = a.diagrams?.find((x) => x.source === source);
    return d ? figure({ d, a, stage }, 'inline', false) : `<span class="figure inline"><span class="frame">${slot(source)}</span></span>`;
  };
  const body = !p ? '<p class="muted">Loading…</p>' : p.error ? `<p class="muted">${esc(p.error)}</p>` : /\.(md|markdown)$/i.test(a.name) ? renderMarkdown(p.text ?? '', diagram) : `<pre><code>${esc(p.text)}</code></pre>`;
  return `<section class="card preview" aria-label="Preview of ${esc(a.name)}">
    <header><div><b>${esc(a.name)}</b>${reading?.path === a.path ? `<button class="link" ${act('back')}>Back to results for “${esc(reading.q)}”</button>` : ''}<span class="muted">${esc([stageOf(it, a.stage)?.name, a.kind === 'key' ? 'read this first' : '', `changed ${ago(a.mtime)}`].filter(Boolean).join(' · '))}</span></div>
      <button class="btn primary" ${act('open', { path: a.path, line: a.questions?.firstOpenLine })}>${icon('open')} Open</button></header>
    <div class="md" data-keep="${esc(a.path)}">${body}${p?.clipped ? '<p class="muted">This is the start of a long file. Open it to read the rest.</p>' : ''}</div></section>`;
}

/** Asks the extension for a file's text, once for each version of the file. */
function wantPreview(a?: Artifact) {
  if (!a || asked.get(a.path) === a.mtime) return;
  asked.set(a.path, a.mtime);
  vscode.postMessage({ type: 'preview', path: a.path });
}

function outputs(it: IntentView): string {
  const q = ui.query.trim().toLowerCase();
  const groups = it.stages
    .map((s) => ({ id: s.slug, name: s.name, status: s.status as StageStatus | undefined, files: s.artifacts.filter((a) => (ui.showSupporting || readable(a) || (a.questions?.open ?? 0) > 0) && (!q || a.name.toLowerCase().includes(q) || s.name.toLowerCase().includes(q) || (a.unit ?? '').toLowerCase().includes(q))) }))
    .filter((g) => g.files.length)
    .reverse();
  const loose = ui.showSupporting ? it.looseArtifacts.filter((a) => !q || a.name.toLowerCase().includes(q)) : [];
  if (loose.length) groups.push({ id: '(checks)', name: 'Phase checks', status: undefined, files: loose });
  const supporting = it.stages.reduce((n, s) => n + s.artifacts.filter((a) => !readable(a)).length, 0) + it.looseArtifacts.length;
  // Finished stages start closed, so what is happening now is not buried. The newest is open if nothing is live.
  const live = groups.some((g) => g.status && g.status !== 'done' && g.status !== 'skipped');
  const isOpen = (g: (typeof groups)[number], i: number) => !!q || (ui.groups[g.id] ?? (live ? !!g.status && g.status !== 'done' && g.status !== 'skipped' : i === 0));
  const shown = groups.flatMap((g, i) => (isOpen(g, i) ? g.files : []));
  const all = groups.flatMap((g) => g.files);
  const picked = all.find((a) => a.path === ui.file) ?? firstToRead(shown) ?? shown[0];
  ui.file = picked?.path;
  if (wide.matches) wantPreview(picked);
  return `<div class="toolbar"><input class="search" type="search" placeholder="Filter outputs" value="${esc(ui.query)}" data-input="query" aria-label="Filter outputs">
    <label class="toggle"><input type="checkbox" data-toggle="showSupporting" ${ui.showSupporting ? 'checked' : ''}> Show ${supporting} supporting files</label></div>
    ${
      groups.length
        ? `<div class="reader"><section class="card list">${groups
            .map((g, i) => {
              const o = isOpen(g, i);
              return `<button class="group" ${act('group', { group: g.id, open: o ? 1 : 0 })} aria-expanded="${o}">${icon('chevron', o ? 'turn' : '')}${g.status ? statusIcon(g.status) : icon('file')}<b>${esc(g.name)}</b><span>${g.files.length}</span></button>${o ? `<div class="lines">${g.files.map(outputRow).join('')}</div>` : ''}`;
            })
            .join('')}</section>${preview(it, picked)}</div>`
        : `<div class="empty"><h2>${q ? 'No outputs match' : 'No outputs yet'}</h2><p>Documents appear here as each stage writes them.</p></div>`
    }`;
}

/* ---------- search ---------- */

/** Asks the extension to look through the documents, once typing pauses. */
function wantSearch(wait = 180) {
  clearTimeout(searchTimer);
  const q = ui.search.trim();
  if (q.length >= 2) searchTimer = setTimeout(() => vscode.postMessage({ type: 'search', q }), wait);
}

function results(it: IntentView): string {
  const q = ui.search.trim();
  const words = q.toLowerCase().split(/\s+/);
  const has = (...text: (string | undefined)[]) => {
    const all = text.filter(Boolean).join(' ').toLowerCase();
    return words.every((w) => all.includes(w));
  };
  const decided = it.feed.filter((x) => isDecision(x) && has(x.title, x.detail, x.who, ...(x.options ?? []))).reverse();
  const stages = it.stages.filter((s) => s.status !== 'excluded' && has(s.name, s.plain, s.agent));
  const files = new Map([...it.stages.flatMap((s) => s.artifacts), ...it.looseArtifacts].map((a) => [a.path, a]));
  const ready = found?.q === q;
  const docs = ready ? found!.hits.filter((h) => files.has(h.path)) : [];
  const none = ready && !decided.length && !stages.length && !docs.length;
  const n = docs.reduce((sum, d) => sum + d.total, 0);
  return `<div class="results">
    ${none ? `<div class="empty"><h2>Nothing found for “${esc(q)}”</h2><p>Search looks through this intent's documents, decisions and stages.</p></div>` : ''}
    ${decided.length ? `<section class="card"><h3>Decisions and answers <span class="muted">${decided.length}</span></h3><div class="feed compact">${decided.slice(0, 12).map(feedRow).join('')}</div></section>` : ''}
    ${
      !ready
        ? '<section class="card"><h3>Documents</h3><p class="muted">Searching…</p></section>'
        : docs.length
          ? `<section class="card"><h3>Documents <span class="muted">${n} line${n === 1 ? '' : 's'} in ${docs.length} file${docs.length === 1 ? '' : 's'}</span></h3>${docs
              .map((d) => {
                const a = files.get(d.path)!;
                return `<div class="hit"><p>${icon(a.kind === 'key' ? 'star' : a.kind === 'questions' ? 'question' : 'file')}<b>${esc(a.name)}</b> <span class="muted">${esc([stageOf(it, a.stage)?.name, a.unit && `unit ${a.unit}`].filter(Boolean).join(' · '))}</span></p>
                  ${d.matches.map((m) => `<button class="hit-line" ${act('hit', { path: d.path, line: m.line, text: m.text })}>${marked(m.text, q)}</button>`).join('')}
                  ${d.total > d.matches.length ? `<span class="muted hit-more">and ${d.total - d.matches.length} more in this file</span>` : ''}</div>`;
              })
              .join('')}</section>`
          : ''
    }
    ${stages.length ? `<section class="card"><h3>Stages <span class="muted">${stages.length}</span></h3>${stages.map((s) => `<button class="row" ${act('stage', { stage: s.slug })}>${statusIcon(look(it, s))}<span class="row-body"><b>${esc(s.name)}</b><span>${esc(s.plain ?? '')}</span></span></button>`).join('')}</section>` : ''}
  </div>`;
}

/** Opens a document at a search result: beside the list if there is room, else in the editor. */
function openHit(path: string, line: number, text: string) {
  const it = snap?.intent;
  const a = it && [...it.stages.flatMap((s) => s.artifacts), ...it.looseArtifacts].find((x) => x.path === path);
  if (!a || !wide.matches) return vscode.postMessage({ type: 'open', path, line });
  reading = { path, q: ui.search.trim(), text, scrolled: false };
  ui.search = '';
  ui.query = '';
  ui.tab = 'outputs';
  ui.file = path;
  if (!readable(a) && !a.questions?.open) ui.showSupporting = true;
  ui.groups[a.stage ?? '(checks)'] = true;
  render();
}

/* ---------- guide ---------- */

function guide(it: IntentView): string {
  const terms: [string, string][] = [
    ['Intent', 'One piece of work you asked for, such as a feature or a fix. Each intent has its own plan, outputs and history.'],
    ['Plan', 'The set of stages chosen for this intent. A small fix runs a few stages; a new product runs most of them.'],
    ['Stage', 'One step of the plan. An AI agent does the work and writes documents.'],
    ['Approval', 'At the end of most stages the AI stops. Someone reads the output, then approves it or sends it back with feedback.'],
    ['Agent', 'The AI playing a role for a stage, such as Product, Architect or Developer.'],
    ['Unit', 'A part of the system that can be designed and built on its own. Construction stages run once for each unit.'],
    ['Diagram', 'A picture AI-DLC draws inside a document. Click one to fill the screen, then click a box to see what it connects to.'],
    ['Audit trail', 'The record of everything that happened: questions, answers, approvals and timings. Lens reads its history from here.'],
  ];
  return `<div class="grid2 even">
    <section class="card prose"><h3>How AI-DLC works</h3>
      <p>The AI drafts, asks questions and proposes. People answer, challenge and decide.</p>
      <ol><li>You describe what you want in the AI chat with <code>/aidlc</code>.</li><li>The AI proposes a plan: the stages it will run.</li><li>For each stage it does the work, asking questions when it is unsure.</li><li>It stops and waits for your approval before moving on.</li></ol>
      <p class="muted">This page only watches. You answer and approve in the AI chat.</p></section>
    <section class="card"><h3>What the symbols mean</h3>
      ${(['done', 'active', 'awaiting', 'revising', 'pending', 'skipped'] as StageStatus[]).map((s) => `<div class="row static">${statusIcon(s)}<span class="row-body"><b>${STATUS_WORD[s]}</b><span>${esc({ done: 'Approved and finished.', active: 'The AI is working on it now.', awaiting: 'The AI has stopped. It needs a person to approve or send back.', revising: 'It was sent back, and the AI is changing it.', pending: 'In the plan, not reached yet.', skipped: 'In the plan, but passed over.' }[s as 'done'])}</span></span></div>`).join('')}</section>
  </div>
  <section class="card"><h3>Words you will hear</h3><dl class="terms">${terms.map(([t, d]) => `<div><dt>${esc(t)}</dt><dd>${esc(d)}</dd></div>`).join('')}</dl></section>
  ${it.phases
    .filter((p) => p.planned > 0)
    .map((p) => `<section class="card"><h3>${esc(p.name)} <span class="muted">${esc(PHASES.find((x) => x.id === p.id)?.plain ?? '')}</span></h3>
      ${p.stages.map((s) => stageOf(it, s)!).filter((s) => s.status !== 'excluded').map((s) => `<button class="row" ${act('stage', { stage: s.slug })}>${statusIcon(s.status)}<span class="row-body"><b>${esc(s.name)}</b><span>${esc(s.plain ?? '')}</span></span><span class="muted">${esc(s.agent ?? '')}</span></button>`).join('')}</section>`)
    .join('')}`;
}

function qa(s: StageView): string {
  const items = s.artifacts.filter((a) => a.questions).flatMap((a) => a.questions!.items.filter((i) => i.q).map((i) => ({ ...i, path: a.path, unit: a.unit })));
  if (!items.length) return '';
  items.sort((x, y) => Number(!!x.a) - Number(!!y.a));
  return `<h4>Questions the AI asked</h4>${items
    .map((i) => `<button class="qa${i.a ? '' : ' open'}" ${act('open', { path: i.path, line: i.line })}><b>${esc(i.q)}</b><span>${i.a ? esc(i.a) : 'Not answered yet'}</span></button>`)
    .join('')}`;
}

/* ---------- stage drawer ---------- */

function drawer(it: IntentView): string {
  const s = stageOf(it, ui.stage);
  if (!s) return '';
  const name = (slug: string) => stageOf(it, slug)?.name ?? slug;
  const feeds = it.stages.filter((o) => o.requires.includes(s.slug) && o.status !== 'excluded');
  const needsList = s.requires.filter((r) => stageOf(it, r) && stageOf(it, r)!.status !== 'excluded');
  const have = new Set(s.artifacts.map((a) => a.name.replace(/\.[^.]+$/, '')));
  const toCome = ['pending', 'active', 'revising'].includes(s.status) ? s.produces.filter((p) => !have.has(p) && !/-questions$|-timestamp$/.test(p)) : [];
  const group = (label: string, list: Artifact[]) => (list.length ? `<h4>${esc(label)}</h4>${list.map((a) => fileRow(a)).join('')}` : '');
  const history = it.feed.filter((x) => x.stage === s.slug && x.kind !== 'stage');
  const link = (slug: string) => `<button class="link" ${act('stage', { stage: slug })}>${esc(name(slug))}</button>`;
  const fact = (k: string, v?: string) => (v ? `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>` : '');
  return `<aside class="drawer" role="dialog" aria-label="${esc(s.name)}">
    <header><span class="eyebrow">${esc(s.phase)}${s.number ? ` · stage ${esc(s.number)}` : ''}${s.plugin ? ` · plugin ${esc(s.plugin)}` : ''}</span>
      <button class="x" ${act('close')} aria-label="Close">${icon('close')}</button>
      <h2>${esc(s.name)}</h2>
      <span class="state st-${look(it, s)}">${statusIcon(look(it, s))} ${esc(wordFor(it, s))}${s.status === 'awaiting' && s.waitingSince ? ` for ${dur(Math.max(0, now() - s.waitingSince))}` : ''}</span>
    </header>
    ${s.plain ? `<p class="lead">${esc(s.plain)}</p>` : ''}
    ${s.skipReason ? `<p class="note">Not in this plan: ${esc(s.skipReason)}</p>` : ''}
    ${s.lastFeedback ? `<p class="note warn"><b>Last feedback</b><br>${esc(s.lastFeedback)}</p>` : ''}
    ${group('Read these', s.artifacts.filter(readable))}
    ${figures(it).filter((f) => f.stage === s).length ? `<h4>Diagrams</h4><div class="gallery narrow">${figures(it).filter((f) => f.stage === s).map((f) => figure(f, 'small')).join('')}</div>` : ''}
    ${toCome.length ? `<h4>Still to come</h4><p class="muted">${toCome.map((p) => esc(p)).join(', ')}</p>` : ''}
    ${qa(s)}
    ${group('Question files', s.artifacts.filter((a) => a.kind === 'questions'))}
    <h4>About this stage</h4>
    <dl class="facts">
      ${fact('Led by', esc(s.agent ?? ''))}
      ${fact('Helped by', esc(s.support.map((a) => agentLabel(a)).join(', ')))}
      ${fact('Checked by', s.reviewer ? `${esc(agentLabel(s.reviewer))}${s.review ? ` · ${s.review.verdict === 'READY' ? 'ready' : s.review.verdict === 'NOT-READY' ? 'not ready' : esc(s.review.verdict.toLowerCase())} (round ${esc(s.review.iteration)})` : ''}` : '')}
      ${fact('Started', s.startedAt ? `${esc(new Date(s.startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}` : '')}
      ${fact('AI working', s.workMs ? dur(s.workMs) : '')}
      ${fact('Waiting on people', s.waitMs ? dur(s.waitMs) : '')}
      ${fact('Not running', s.idleMs >= 60_000 ? dur(s.idleMs) : '')}
      ${fact('Tokens', it.usage?.stages[s.slug] ? `${amount(it.usage.stages[s.slug].wrote)} written, ${amount(it.usage.stages[s.slug].read)} read${it.usage.stages[s.slug].usd ? `, about ${money(it.usage.stages[s.slug].usd!)}` : ''}` : '')}
      ${fact('Sent back', s.revisions ? `${s.revisions}×` : '')}
      ${fact('Automatic checks', s.checks ? `${s.checks.passed} passed${s.checks.failed ? `, ${s.checks.failed} failed` : ''}` : '')}
      ${fact('Builds on', needsList.map(link).join(', '))}
      ${fact('Feeds into', feeds.map((o) => link(o.slug)).join(', '))}
      ${fact('Runs', s.perUnit ? 'once for each unit of work' : '')}
    </dl>
    ${group('AI reviews', s.artifacts.filter((a) => a.kind === 'review'))}
    ${group('Notes and other files', s.artifacts.filter((a) => a.kind === 'notes' || a.kind === 'other'))}
    ${history.length ? `<h4>What happened</h4><div class="feed compact">${history.map(feedRow).join('')}</div>` : ''}
    ${!s.artifacts.length && !history.length && !toCome.length ? '<p class="muted">Nothing written for this stage yet.</p>' : ''}
  </aside>`;
}

/* ---------- the diagram gallery and full-screen viewer ---------- */

function diagrams(it: IntentView): string {
  const all = figures(it);
  if (!all.length) return `<div class="empty"><h2>No diagrams yet</h2><p>AI-DLC draws them in its architecture, component and design documents. Each one appears here as soon as it is written.</p></div>`;
  return `<div class="gallery">${all.map((f) => figure(f, isWide(f) ? 'wide' : '')).join('')}</div>`;
}

/** The figure being viewed, or the first one in the same file if its heading has since changed. */
function viewed(all: Figure[]): number {
  const v = ui.viewer;
  if (!v) return -1;
  const exact = all.findIndex((f) => f.a.path === v.path && f.d.title === v.title);
  return exact >= 0 ? exact : all.findIndex((f) => f.a.path === v.path);
}

function changeSummary(c: Changes | undefined): string {
  if (!c) return 'Comparing with the version people last saw…';
  const list = (n: string[]) => n.slice(0, 4).join(', ') + (n.length > 4 ? ` and ${n.length - 4} more` : '');
  const links = (n: number, what: string) => (n ? `${n} connection${n === 1 ? '' : 's'} ${what}` : '');
  const said = [c.added.length ? `Added: ${list(c.added)}` : '', c.gone.length ? `Removed: ${list(c.gone)}` : '', links(c.linksAdded, 'added'), links(c.linksGone, 'removed')].filter(Boolean);
  return said.length ? said.join(' · ') : 'Same boxes and connections. Only the wording or layout changed.';
}

function viewer(it: IntentView): string {
  const all = figures(it);
  const at = viewed(all);
  if (at < 0) {
    ui.viewer = undefined;
    return '';
  }
  const f = all[at];
  const was = f.d.previous;
  const before = !!was && ui.viewer!.before;
  const shown = before ? was! : f.d.source;
  const drawing = drawingOf(shown);
  const tool = (label: string, name: string, data: Record<string, string | number>, extra = '') => `<button class="btn" ${act(name, data)} ${extra}>${label}</button>`;
  return `<div class="viewer" role="dialog" aria-modal="true" aria-label="${esc(f.d.title)}">
    <header>
      <div class="viewer-title"><b>${esc(f.d.title)}</b><span class="muted">${esc([f.stage?.name, f.a.name].filter(Boolean).join(' · '))} · ${at + 1} of ${all.length}</span></div>
      <div class="viewer-tools">
        ${was ? `<span class="switch" role="group" aria-label="Version"><button ${act('before', { on: 1 })} aria-pressed="${before}">Before</button><button ${act('before', { on: 0 })} aria-pressed="${!before}">Now</button></span>` : ''}
        ${all.length > 1 ? tool('‹', 'step', { dir: -1 }, 'aria-label="Previous diagram" title="Previous (←)"') + tool('›', 'step', { dir: 1 }, 'aria-label="Next diagram" title="Next (→)"') : ''}
        ${tool('−', 'zoom', { by: 'out' }, 'aria-label="Zoom out"')}<span class="pct" data-zoom></span>${tool('+', 'zoom', { by: 'in' }, 'aria-label="Zoom in"')}${tool('Fit', 'zoom', { by: 'fit' }, 'title="Fit to screen (0)"')}
        ${tool('Copy source', 'copy', {})}
        ${tool(`${icon('open')} Open file`, 'open', { path: f.a.path, line: f.d.line })}
        ${tool(icon('close'), 'shut', {}, 'aria-label="Close" title="Close (Esc)"')}
      </div>
    </header>
    ${was ? `<p class="viewer-changes${before ? ' before' : ''}">${esc(changeSummary(changes(was, f.d.source)))}</p>` : ''}
    ${
      drawing && !drawing.el
        ? `<div class="viewer-broken"><h2>This diagram can't be drawn</h2><p>${esc(drawing.error)}${drawing.errorLine ? ` (line ${drawing.errorLine} of the diagram)` : ''}</p>${f.d.alt ? `<p class="lead">${esc(f.d.alt)}</p>` : ''}<pre><code>${esc(shown)}</code></pre></div>`
        : `<div class="canvas">${slot(shown)}</div>`
    }
    ${was ? `<span hidden>${slot(before ? f.d.source : was)}</span>` : ''}
    <footer><span data-said aria-live="polite"></span>
      ${drawing?.tidied.length ? `<span class="muted">Punctuation tidied on line ${drawing.tidied.join(', ')} so it could be drawn. The file is unchanged.</span>` : ''}
      ${f.d.alt && drawing?.el ? `<details><summary>In words</summary><p>${esc(f.d.alt)}</p></details>` : ''}</footer>
  </div>`;
}

/* ---------- shell ---------- */

function dashboard(s: Snapshot): string {
  const it = s.intent;
  if (!it) return banner(s) + empty(s);
  const side = (ui.stage ? `<div class="scrim" ${act('close')}></div>${drawer(it)}` : '') + (ui.viewer ? viewer(it) : '');
  if (ui.presenter) return presenter(s, it) + side;
  const tabs: [Tab, string, number?][] = [
    ['overview', 'Now', it.attention.length || undefined],
    ['journey', 'Journey'],
    ['diagrams', 'Diagrams', figures(it).length || undefined],
    ['timeline', 'Timeline'],
    ['decisions', 'Decisions', it.totals.decisions || undefined],
    ['outputs', 'Outputs', it.totals.outputs || undefined],
    ['guide', 'Guide'],
  ];
  const searching = ui.search.trim().length >= 2;
  const body = searching ? results(it) : ({ overview, journey, diagrams, timeline, decisions, outputs, guide }[ui.tab] ?? overview)(it);
  return `${banner(s)}
  <header class="top">
    <div class="top-title">
      <span class="eyebrow">${esc(s.rootName)}${s.spaces.length > 1 ? ` · space ${esc(s.space)}` : ''}</span>
      <h1>${esc(it.label)}</h1>
      ${it.request ? `<p class="request" title="${esc(it.request)}">${esc(it.request)}</p>` : ''}
      <div class="chips">${chip(it.scope && `${titleFromSlug(it.scope).replace(/ plan$/i, '')} plan`)}${chip(it.projectType)}${chip(it.depth && `${it.depth} depth`)}${chip(it.startedAt ? `Started ${ago(it.startedAt)}` : '')}${chip(`${it.done} of ${it.planned} stages`)}</div>
    </div>
    <div class="top-actions">
      <label class="find">${icon('search')}<input class="search" type="search" placeholder="Search everything" value="${esc(ui.search)}" data-input="search" aria-label="Search documents, decisions and stages" title="Search (press /)"></label>
      ${s.intents.length > 1 ? `<select data-select="intent" aria-label="Intent">${s.intents.map((i) => `<option value="${esc(i.dirName)}" ${i.dirName === it.dirName ? 'selected' : ''}>${esc(i.label)}${i.active ? ' (active)' : ''} · ${esc(i.waiting ? 'waiting' : i.quiet ? 'stopped' : i.status)}</option>`).join('')}</select>` : ''}
      <button class="btn" ${act('presenter')} title="One big screen for the room">${icon('screen')} Presenter</button>
    </div>
  </header>
  <nav class="tabs" role="tablist">${tabs.map(([id, label, n]) => `<button role="tab" aria-selected="${!searching && ui.tab === id}" class="tab${!searching && ui.tab === id ? ' on' : ''}" ${act('tab', { tab: id })}>${esc(label)}${n ? `<i${id === 'overview' ? ' class="hot"' : ''}>${n}</i>` : ''}</button>`).join('')}</nav>
  <main class="tabbody tab-${searching ? 'results' : ui.tab}">${body}</main>
  ${side}`;
}

const signature = (el: HTMLElement) => ['act', 'tab', 'stage', 'path', 'title', 'group', 'filter', 'id', 'dir', 'by', 'on'].map((k) => el.dataset[k] ?? '').join('|');
const buttonFor = (sig: string) => Array.from(root.querySelectorAll<HTMLElement>('button[data-act]')).find((el) => signature(el) === sig);
/** The button that opened the viewer, so focus can go back to it. */
let opener: string | undefined;

function render(keepFocus = false) {
  if (!snap) return;
  document.documentElement.classList.toggle('presenter', mode === 'dashboard' && ui.presenter && !!snap.intent);
  const scroll = document.scrollingElement?.scrollTop ?? 0;
  const drawerScroll = root.querySelector('.drawer')?.scrollTop ?? 0;
  const kept = root.querySelector<HTMLElement>('[data-keep]');
  const keep = kept && { id: kept.dataset.keep, top: kept.scrollTop };
  // The page is rebuilt on every change, so find the focused button again for keyboard users.
  const was = document.activeElement instanceof HTMLButtonElement ? signature(document.activeElement) : undefined;
  const focused = keepFocus ? (document.activeElement as HTMLInputElement | null) : null;
  const caret = focused?.selectionStart ?? null;
  root.innerHTML = mode === 'sidebar' ? sidebar(snap) : dashboard(snap);
  // Sizes are applied through the DOM so the page needs no inline styles.
  root.querySelectorAll<HTMLElement>('[data-p]').forEach((el) => el.style.setProperty('--p', el.dataset.p ?? '0'));
  root.querySelectorAll<HTMLElement>('[data-x]').forEach((el) => el.style.setProperty('--x', el.dataset.x ?? '0'));
  mount(root, () => render(true));
  if (ui.viewer && snap.intent) {
    const all = figures(snap.intent);
    const d = all[viewed(all)]?.d;
    const before = !!d?.previous && ui.viewer.before;
    mountViewer(root, `${ui.viewer.path}|${ui.viewer.title}`, d?.previous ? (before ? d.source : d.previous) : undefined, before);
  }
  if (document.scrollingElement) document.scrollingElement.scrollTop = scroll;
  const d = root.querySelector('.drawer');
  if (d) d.scrollTop = drawerScroll;
  const pane = root.querySelector<HTMLElement>('[data-keep]');
  if (pane && keep && pane.dataset.keep === keep.id) pane.scrollTop = keep.top;
  if (pane && reading?.path === pane.dataset.keep && previews.has(reading!.path)) {
    const hit = markIn(pane, reading!.q, reading!.text);
    hit?.classList.add('found');
    if (hit && !reading!.scrolled) hit.scrollIntoView({ block: 'center' });
    reading!.scrolled = true;
  }
  if (was) buttonFor(was)?.focus({ preventScroll: true });
  if (ui.viewer && !root.querySelector('.viewer')?.contains(document.activeElement)) root.querySelector<HTMLElement>('.viewer [data-act="shut"]')?.focus({ preventScroll: true });
  if (focused?.dataset.input) {
    const again = root.querySelector<HTMLInputElement>(`[data-input="${focused.dataset.input}"]`);
    again?.focus();
    if (again && caret !== null) again.setSelectionRange(caret, caret);
  }
  vscode.setState(ui);
}

root.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!el) return;
  const d = el.dataset;
  switch (d.act) {
    case 'tab':
      ui.tab = d.tab as Tab;
      if (d.filter) ui.filter = d.filter;
      ui.stage = undefined;
      ui.search = '';
      reading = undefined;
      break;
    case 'stage':
      if (!d.stage) return;
      if (mode === 'sidebar') return vscode.postMessage({ type: 'stage', stage: d.stage });
      ui.stage = d.stage;
      break;
    case 'close':
      ui.stage = undefined;
      break;
    case 'filter':
      ui.filter = d.filter ?? 'all';
      break;
    case 'presenter':
      ui.presenter = !ui.presenter;
      break;
    case 'asking':
      return moveAsk(Number(d.by));
    case 'diagram':
      opener = signature(el);
      ui.viewer = { path: d.path!, title: d.title ?? '', before: false };
      break;
    case 'shut':
      return shut();
    case 'step':
      return step(Number(d.dir));
    case 'before':
      if (ui.viewer) ui.viewer.before = d.on === '1';
      break;
    case 'zoom':
      return zoom(root, d.by === 'fit' ? 'fit' : d.by === 'in' ? 1.25 : 0.8);
    case 'copy': {
      const all = snap?.intent ? figures(snap.intent) : [];
      const fig = all[viewed(all)];
      return fig && vscode.postMessage({ type: 'copy', text: ui.viewer?.before ? fig.d.previous : fig.d.source });
    }
    case 'group':
      ui.groups[d.group!] = d.open !== '1';
      break;
    case 'file':
      if (!wide.matches) return vscode.postMessage({ type: 'open', path: d.path, line: d.line ? Number(d.line) : undefined });
      ui.file = d.path;
      reading = undefined;
      break;
    case 'hit':
      return openHit(d.path!, Number(d.line), d.text ?? '');
    case 'back':
      ui.search = reading?.q ?? '';
      reading = undefined;
      wantSearch(0);
      break;
    case 'open':
      return vscode.postMessage({ type: 'open', path: d.path, line: d.line ? Number(d.line) : undefined });
    case 'command':
      return vscode.postMessage({ type: 'command', id: d.id });
    case 'view':
      return vscode.postMessage({ type: 'view', intent: d.intent });
  }
  render();
});
root.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement | HTMLSelectElement;
  if (el.dataset.toggle) {
    (ui as unknown as Record<string, boolean>)[el.dataset.toggle] = (el as HTMLInputElement).checked;
    render();
  } else if (el.dataset.select === 'intent') {
    vscode.postMessage({ type: 'view', intent: el.value });
  }
});
root.addEventListener('input', (e) => {
  const el = e.target as HTMLInputElement;
  if (el.dataset.input === 'query') {
    ui.query = el.value;
    render(true);
  } else if (el.dataset.input === 'search') {
    ui.search = el.value;
    ui.stage = undefined;
    reading = undefined;
    wantSearch();
    render(true);
  }
});
function shut() {
  ui.viewer = undefined;
  render();
  if (opener) buttonFor(opener)?.focus({ preventScroll: true });
}

function step(by: number) {
  if (!snap?.intent || !ui.viewer) return;
  const all = figures(snap.intent);
  const next = all[(viewed(all) + by + all.length) % all.length];
  ui.viewer = { path: next.a.path, title: next.d.title, before: false };
  render();
}

/** Moves to the next or previous waiting question, stopping at either end. */
function moveAsk(by: number) {
  const n = (snap?.intent && splitAttention(snap.intent).lead?.questions?.length) ?? 0;
  if (!n) return;
  ui.asking = Math.min(n - 1, Math.max(0, Math.min(ui.asking, n - 1) + by));
  render();
}

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
  if (e.key === 'Escape') {
    if (ui.viewer) return shut();
    if (!ui.stage && !ui.presenter && !ui.search) return;
    if (ui.stage) ui.stage = undefined;
    else if (ui.search) ui.search = '';
    else ui.presenter = false;
    render();
  } else if (typing) return;
  else if (e.key === '/' && !ui.viewer && !ui.presenter && mode === 'dashboard') {
    e.preventDefault();
    root.querySelector<HTMLInputElement>('[data-input="search"]')?.focus();
  }
  else if (ui.viewer) {
    if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === '+' || e.key === '=') zoom(root, 1.25);
    else if (e.key === '-') zoom(root, 0.8);
    else if (e.key === '0') zoom(root, 'fit');
  } else if ((e.key === 'd' || e.key === 'D') && ui.presenter && snap?.intent) {
    const shown = root.querySelector<HTMLElement>('.show-figure .figure');
    const fig = mainFigure(snap.intent, snap.intent.currentStage);
    if (shown) return shown.click();
    if (!fig) return;
    ui.viewer = { path: fig.a.path, title: fig.d.title, before: false };
    render();
  } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && ui.presenter) {
    moveAsk(e.key === 'ArrowRight' ? 1 : -1);
  } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && (e.target as HTMLElement).getAttribute?.('role') === 'tab') {
    const tabs = Array.from(root.querySelectorAll<HTMLElement>('[role="tab"]'));
    const next = tabs[(tabs.indexOf(e.target as HTMLElement) + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    next.click();
    root.querySelector<HTMLElement>(`[role="tab"][data-tab="${next.dataset.tab}"]`)?.focus();
  }
});

listen(root);

window.addEventListener('message', (e: MessageEvent) => {
  const m = e.data as { type: string; snap?: Snapshot; mode?: typeof mode; presenter?: boolean; stage?: string; tab?: Tab; path?: string; text?: string; clipped?: boolean; error?: string; q?: string; hits?: FileHit[] };
  if (m.type === 'snapshot' && m.snap) {
    const first = !snap;
    const changedIntent = snap?.intent?.dirName !== m.snap.intent?.dirName;
    if (!first && !changedIntent && snap?.intent && m.snap.intent) {
      const old = new Map(snap.intent.stages.map((s) => [s.slug, s.status]));
      const moved = m.snap.intent.stages.filter((s) => old.get(s.slug) !== s.status).map((s) => s.slug);
      if (moved.length) {
        flash = new Set(moved);
        flashUntil = Date.now() + 2500;
      }
    }
    const askedAt = (s?: Snapshot) => s?.intent && splitAttention(s.intent).lead?.since;
    if (!first && askedAt(snap) !== askedAt(m.snap)) ui.asking = 0;
    snap = m.snap;
    if (snap.intent) {
      const h = headline(snap.intent, splitAttention(snap.intent).lead);
      const said = `${h.word}: ${h.title}`;
      if (voice.textContent !== said) voice.textContent = said;
    }
    if (m.mode) mode = m.mode;
    if (changedIntent) {
      ui.file = ui.viewer = found = reading = undefined;
      ui.search = '';
    }
    // The documents may have changed under a search that is still on screen.
    if (ui.search) wantSearch();
    if (changedIntent && snap.intent && !stageOf(snap.intent, ui.stage)) ui.stage = undefined;
    // Don't close a dropdown the user has open; the next update will catch up.
    if (!first && document.activeElement instanceof HTMLSelectElement) return;
    render(true);
  } else if (m.type === 'preview' && m.path) {
    previews.set(m.path, { text: m.text, clipped: m.clipped, error: m.error });
    if (ui.tab === 'outputs' && ui.file === m.path) render(true);
  } else if (m.type === 'results' && typeof m.q === 'string') {
    found = { q: m.q, hits: m.hits ?? [] };
    if (ui.search.trim() === m.q) render(true);
  } else if (m.type === 'show') {
    if (m.presenter !== undefined) ui.presenter = m.presenter;
    if (m.tab) ui.tab = m.tab;
    if (m.stage) {
      ui.stage = m.stage;
      if (ui.tab === 'overview') ui.tab = 'journey';
    }
    render();
  }
});

// Clocks tick in place, without rebuilding the page.
setInterval(() => {
  if (snap && !snap.demo) root.querySelectorAll<HTMLElement>('[data-since]').forEach((el) => (el.textContent = stopwatch(now() - Number(el.dataset.since))));
}, 1000);
wide.addEventListener('change', () => render(true));

// Keep "12m ago" and live timers moving between file changes.
setInterval(() => {
  const el = document.activeElement;
  if (snap && !snap.demo && !(el instanceof HTMLInputElement) && !(el instanceof HTMLSelectElement)) render();
}, 30_000);

vscode.postMessage({ type: 'ready' });
