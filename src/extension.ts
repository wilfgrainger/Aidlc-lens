import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { decisionsMarkdown } from './core/build';
import { phaseName } from './core/catalog';
import { DiagramMemory } from './core/diagrams';
import { headline, splitAttention } from './core/lead';
import { loadSnapshot, readText } from './core/scan';
import { type FileHit, searchFiles } from './core/search';
import type { Artifact, IntentSummary, Snapshot, StageStatus, StageView } from './core/types';
import demoFiles from './demo-files.json';
import demoData from './demo.json';

/**
 * AI-DLC Lens: a read-only view of an AI-DLC workflow.
 * It reads the files the framework keeps under aidlc/ and never changes them.
 */

const EMPTY: Snapshot = { state: 'none', root: '', rootName: '', demo: false, now: Date.now(), space: 'default', spaces: [], intents: [], needsPick: false, browsing: false, health: [], stageSource: 'built-in' };
const OWN_COMMANDS = new Set(['aidlcLens.openDashboard', 'aidlcLens.presenter', 'aidlcLens.showDemo', 'aidlcLens.exitDemo', 'aidlcLens.copyDecisions', 'aidlcLens.pickIntent', 'aidlcLens.doctor']);

const STATUS_ICON: Record<StageStatus, [string, string | undefined]> = {
  done: ['pass-filled', 'charts.green'],
  active: ['sync~spin', 'charts.blue'],
  awaiting: ['bell-dot', 'charts.yellow'],
  revising: ['history', 'charts.orange'],
  pending: ['circle-large-outline', undefined],
  skipped: ['debug-step-over', 'descriptionForeground'],
  excluded: ['circle-slash', 'descriptionForeground'],
};
const STATUS_WORD: Record<StageStatus, string> = { pending: 'Not started', active: 'In progress', awaiting: 'Waiting for approval', revising: 'Being reworked', done: 'Done', skipped: 'Skipped', excluded: 'Not in this plan' };
const themeIcon = (id: string, color?: string) => new vscode.ThemeIcon(id, color ? new vscode.ThemeColor(color) : undefined);

function dur(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

type Node =
  | { t: 'phase'; id: string }
  | { t: 'stage'; stage: StageView }
  | { t: 'file'; file: Artifact; showStage?: boolean }
  | { t: 'intent'; intent: IntentSummary }
  | { t: 'health'; label: string; value: string; level: string; path?: string }
  | { t: 'info'; label: string };

/** Enough for any document a person would read; longer files are cut and opened in the editor instead. */
const PREVIEW_CHARS = 200_000;
const PREVIEW_BYTES = 5_000_000;

const readable = (a: Artifact) => a.kind === 'key' || a.kind === 'output';

class Lens implements vscode.Disposable {
  snap: Snapshot = EMPTY;
  private demo = false;
  private root?: string;
  private timer?: NodeJS.Timeout;
  private busy = false;
  private again = false;
  private watchers: vscode.Disposable[] = [];
  private panel?: vscode.WebviewPanel;
  private side?: vscode.WebviewView;
  private seenGates?: Set<string>;
  private gatesFor?: string;
  private memory = new DiagramMemory();
  private remembered = '';
  private readonly log = vscode.window.createOutputChannel('AI-DLC Lens');
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onChange = this.changed.event;

  constructor(private readonly ctx: vscode.ExtensionContext) {
    this.status.name = 'AI-DLC Lens';
    ctx.subscriptions.push(
      this,
      this.status,
      this.log,
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.pickRoot().then(() => this.refresh())),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('aidlcLens') && this.publish()),
    );
    // Keeps live timers and the status bar honest between file changes.
    const tick = setInterval(() => this.snap.intent?.status === 'running' && !this.demo && this.refresh(), 60_000);
    ctx.subscriptions.push({ dispose: () => clearInterval(tick) });
  }

  dispose() {
    this.watchers.forEach((w) => w.dispose());
    if (this.timer) clearTimeout(this.timer);
  }

  /** What people last saw of each diagram, kept in VS Code's own storage and never in the project. */
  private get diagramKey() {
    return `diagrams:${this.root ?? ''}`;
  }

  private get viewKey() {
    return `view:${this.root ?? ''}`;
  }

  async start() {
    await this.pickRoot();
    await this.refresh();
  }

  private folders(): string[] {
    return (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
  }

  /** Use the folder the user chose, else the first one that has AI-DLC in it. */
  async pickRoot(explicit?: string) {
    const folders = this.folders();
    let root = explicit ?? this.ctx.workspaceState.get<string>('root');
    if (!root || !folders.includes(root)) {
      root = undefined;
      for (const f of folders) {
        if ((await loadSnapshot(f)).state !== 'none') {
          root = f;
          break;
        }
      }
      root ??= folders[0];
    }
    if (explicit) await this.ctx.workspaceState.update('root', explicit);
    if (root === this.root) return;
    this.root = root;
    this.seenGates = undefined;
    this.memory = new DiagramMemory(this.ctx.workspaceState.get(this.diagramKey));
    this.remembered = JSON.stringify(this.memory.save());
    this.watchers.forEach((w) => w.dispose());
    this.watchers = [];
    if (!root) return;
    for (const glob of ['aidlc/**', '{.claude,.kiro,.codex,.aidlc,.cursor}/tools/data/*.json', '.aidlc-version']) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, glob));
      // The engine rewrites its private scratch files constantly; only its audit copies matter here.
      const hit = (uri: vscode.Uri) => {
        const p = uri.path;
        if (p.includes('/.aidlc-engine/') && !p.includes('/audit/')) return;
        this.refreshSoon();
      };
      this.watchers.push(w, w.onDidChange(hit), w.onDidCreate(hit), w.onDidDelete(hit));
    }
  }

  refreshSoon() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), 250);
  }

  async refresh() {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    try {
      if (this.demo) this.snap = demoData as unknown as Snapshot;
      else if (!this.root) this.snap = EMPTY;
      else this.snap = await loadSnapshot(this.root, { viewIntent: this.ctx.workspaceState.get<string>(this.viewKey) });
      if (!this.demo && this.root) {
        this.memory.apply(this.snap.intent);
        const kept = this.memory.save();
        const text = JSON.stringify(kept);
        if (text !== this.remembered) {
          this.remembered = text;
          await this.ctx.workspaceState.update(this.diagramKey, kept);
        }
      }
    } catch (err) {
      this.log.appendLine(`${new Date().toISOString()} Could not read the workspace: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    } finally {
      this.busy = false;
    }
    this.publish();
    if (this.again) {
      this.again = false;
      this.refreshSoon();
    }
  }

  private publish() {
    void vscode.commands.executeCommand('setContext', 'aidlcLens.state', this.snap.state);
    void vscode.commands.executeCommand('setContext', 'aidlcLens.demo', this.demo);
    this.changed.fire();
    this.post(this.side?.webview, 'sidebar');
    this.post(this.panel?.webview, 'dashboard');
    if (this.panel) this.panel.title = this.snap.intent ? `AI-DLC: ${this.snap.intent.label}` : 'AI-DLC Lens';
    this.updateStatus();
    this.announce();
  }

  private post(webview: vscode.Webview | undefined, mode: 'sidebar' | 'dashboard') {
    void webview?.postMessage({ type: 'snapshot', snap: this.snap, mode });
  }

  private updateStatus() {
    const it = this.snap.intent;
    const on = vscode.workspace.getConfiguration('aidlcLens').get<boolean>('showStatusBar', true);
    if (!it || !on || it.status === 'archived') return this.status.hide();
    const cur = it.stages.find((s) => s.slug === it.currentStage);
    const gate = it.attention.find((a) => a.kind === 'approval');
    const ask = it.attention.find((a) => a.kind === 'ask');
    this.status.backgroundColor = undefined;
    this.status.command = 'aidlcLens.openDashboard';
    if (gate) {
      this.status.text = `$(bell-dot) AI-DLC: ${gate.title}`;
      this.status.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      this.status.command = 'aidlcLens.openWaiting';
    } else if (ask) {
      this.status.text = `$(question) AI-DLC: waiting for your answer`;
      this.status.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else if (it.status === 'complete') this.status.text = `$(pass-filled) AI-DLC: ${it.label} complete`;
    else if (it.status === 'parked') this.status.text = `$(debug-pause) AI-DLC: ${it.label} parked`;
    else if (it.quiet) this.status.text = `$(debug-pause) AI-DLC: ${cur?.name ?? it.label}, ${it.quiet.ended ? 'stopped' : 'no activity'}`;
    else this.status.text = `$(sync~spin) AI-DLC: ${cur?.name ?? it.label}`;
    this.status.tooltip = `${headline(it, splitAttention(it).lead).word}\n${it.label}\n${it.done} of ${it.planned} stages done${cur?.agent ? `\n${cur.agent}` : ''}${this.demo ? '\n(demo data)' : ''}`;
    this.status.show();
  }

  /** Tell the user once when a new approval starts waiting. */
  private announce() {
    const it = this.snap.intent;
    const wants = (a: { kind: string }) => a.kind === 'approval' || a.kind === 'ask';
    const keyOf = (a: { kind: string; stage?: string; unit?: string; since?: number }) => `${it!.dirName}|${a.kind}|${a.stage}|${a.unit ?? ''}|${a.kind === 'ask' ? a.since : ''}`;
    const gates = new Set((it?.attention ?? []).filter(wants).map(keyOf));
    const before = this.gatesFor === it?.dirName ? this.seenGates : undefined;
    this.seenGates = gates;
    this.gatesFor = it?.dirName;
    if (!before || this.demo || !it || !vscode.workspace.getConfiguration('aidlcLens').get<boolean>('notifyOnApproval', true)) return;
    for (const a of it.attention) {
      if (!wants(a) || before.has(keyOf(a))) continue;
      const open = a.path ? 'Open output' : undefined;
      void vscode.window.showInformationMessage(a.kind === 'ask' ? `AI-DLC is asking: ${a.title}` : `AI-DLC is waiting for you: ${a.title}`, ...(open ? [open, 'Dashboard'] : ['Dashboard'])).then((pick) => {
        if (pick === 'Open output' && a.path) void this.open(a.path);
        else if (pick === 'Dashboard') this.openDashboard({ stage: a.stage });
      });
    }
  }

  /**
   * The real path of a file, or undefined if it is missing or outside the workspace folder.
   * Links are resolved first, so a link inside the workspace cannot point at a file outside it.
   */
  private async inside(file: string): Promise<{ full?: string; missing?: boolean }> {
    if (!this.root) return {};
    try {
      const [full, home] = await Promise.all([fs.realpath(path.resolve(file)), fs.realpath(this.root)]);
      return (full + path.sep).startsWith(home + path.sep) ? { full } : {};
    } catch {
      return { missing: true };
    }
  }

  /** The text of an output, for the preview pane. */
  async preview(file: string): Promise<{ text?: string; clipped?: boolean; error?: string }> {
    if (this.demo) {
      const text = (demoFiles as Record<string, string>)[file];
      return text === undefined ? { error: 'There is no demo text for this file.' } : { text };
    }
    const { full } = await this.inside(file);
    if (!full) return { error: 'This file could not be read. It may have been moved.' };
    try {
      if ((await fs.stat(full)).size > PREVIEW_BYTES) return { error: 'This file is too large to preview. Open it to read it.' };
      const text = await fs.readFile(full, 'utf8');
      if (text.includes('\0')) return { error: 'This file is not text, so it cannot be previewed.' };
      return { text: text.slice(0, PREVIEW_CHARS), clipped: text.length > PREVIEW_CHARS };
    } catch {
      return { error: 'This file could not be read. It may have been moved.' };
    }
  }

  /** Looks for text in the documents of the intent on screen: what people read first, then supporting files. */
  async search(query: string): Promise<FileHit[]> {
    const it = this.snap.intent;
    if (!it || query.trim().length < 2) return [];
    const files = [...[...it.stages].reverse().flatMap((s) => s.artifacts), ...it.looseArtifacts].filter((a) => /\.(md|markdown|txt|json|ya?ml|csv)$/i.test(a.name));
    files.sort((a, b) => Number(readable(b)) - Number(readable(a)));
    return searchFiles(
      files.map((a) => a.path),
      query.slice(0, 200),
      async (file) => {
        if (this.demo) return (demoFiles as Record<string, string>)[file];
        const { full } = await this.inside(file);
        return full ? readText(full, 1024 * 1024) : undefined;
      },
    );
  }

  /** Open a file from the workspace. Paths from the webview are checked against the workspace folder first. */
  async open(file: string, line?: number, asText = false) {
    if (this.demo) return void vscode.window.showInformationMessage('This is demo data, so there is no file to open.');
    const { full, missing } = await this.inside(file);
    if (missing) return void vscode.window.showWarningMessage(`Could not open ${path.basename(file)}. It may have been moved.`);
    if (!full) return;
    const uri = vscode.Uri.file(full);
    const preview = vscode.workspace.getConfiguration('aidlcLens').get<string>('openMarkdownAs', 'preview') === 'preview';
    try {
      if (/\.md$/i.test(full) && preview && !line && !asText) return void (await vscode.commands.executeCommand('markdown.showPreview', uri));
      const at = line ? new vscode.Range(line - 1, 0, line - 1, 0) : undefined;
      await vscode.window.showTextDocument(uri, { preview: true, selection: at });
    } catch {
      void vscode.window.showWarningMessage(`Could not open ${path.basename(full)}. It may have been moved.`);
    }
  }

  async viewIntent(dirName?: string) {
    if (this.demo || !dirName) return;
    const isActive = this.snap.intents.find((i) => i.dirName === dirName)?.active;
    await this.ctx.workspaceState.update(this.viewKey, isActive ? undefined : dirName);
    await this.refresh();
  }

  async setDemo(on: boolean) {
    this.demo = on;
    this.seenGates = undefined;
    await this.refresh();
    if (on) this.openDashboard();
  }

  private html(webview: vscode.Webview, mode: 'sidebar' | 'dashboard'): string {
    const nonce = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
    const asset = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'dist', name));
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${asset('ui.css')}"><title>AI-DLC Lens</title></head>
<body data-mode="${mode}" data-mermaid="${asset('mermaid.js')}"><div id="app"></div><script nonce="${nonce}" src="${asset('ui.js')}"></script></body></html>`;
  }

  private wire(webview: vscode.Webview, mode: 'sidebar' | 'dashboard', pending?: () => unknown) {
    webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.ctx.extensionUri, 'dist')] };
    webview.onDidReceiveMessage((m: { type?: string; q?: string; text?: string; path?: string; line?: number; id?: string; intent?: string; stage?: string }) => {
      switch (m?.type) {
        case 'ready': {
          this.post(webview, mode);
          const show = pending?.();
          if (show) void webview.postMessage(show);
          break;
        }
        case 'open':
          if (typeof m.path === 'string') void this.open(m.path, typeof m.line === 'number' ? m.line : undefined);
          break;
        case 'preview': {
          const file = m.path;
          if (typeof file === 'string') void this.preview(file).then((p) => webview.postMessage({ type: 'preview', path: file, ...p }));
          break;
        }
        case 'search': {
          const q = m.q;
          if (typeof q === 'string') void this.search(q).then((hits) => webview.postMessage({ type: 'results', q, hits }));
          break;
        }
        case 'copy':
          if (typeof m.text === 'string') void vscode.env.clipboard.writeText(m.text.slice(0, 100_000)).then(() => vscode.window.setStatusBarMessage('Diagram source copied', 3000));
          break;
        case 'command':
          if (typeof m.id === 'string' && OWN_COMMANDS.has(m.id)) void vscode.commands.executeCommand(m.id);
          break;
        case 'view':
          void this.viewIntent(m.intent);
          break;
        case 'stage':
          this.openDashboard({ stage: m.stage });
          break;
      }
    });
    webview.html = this.html(webview, mode);
  }

  resolveSidebar(view: vscode.WebviewView) {
    this.side = view;
    this.wire(view.webview, 'sidebar');
    view.onDidDispose(() => (this.side = undefined));
  }

  openDashboard(show: { stage?: string; presenter?: boolean } = {}) {
    const message = Object.keys(show).length ? { type: 'show', ...show } : undefined;
    if (this.panel) {
      this.panel.reveal(undefined, true);
      if (message) void this.panel.webview.postMessage(message);
      return;
    }
    let pending = message;
    this.panel = vscode.window.createWebviewPanel('aidlcLens.dashboard', 'AI-DLC Lens', vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
    this.panel.iconPath = vscode.Uri.joinPath(this.ctx.extensionUri, 'media', 'activity.svg');
    this.panel.onDidDispose(() => (this.panel = undefined));
    this.wire(this.panel.webview, 'dashboard', () => {
      const m = pending;
      pending = undefined;
      return m;
    });
    this.publish();
  }

  runDoctor() {
    if (!this.root) return;
    void vscode.window
      .showInformationMessage('Run the AI-DLC health check in a terminal?', { modal: true, detail: 'This runs "aidlc doctor". The framework may add a line to its audit log to record the check. AI-DLC Lens itself changes nothing.' }, 'Run health check')
      .then((ok) => {
        if (!ok || !this.root) return;
        const term = vscode.window.createTerminal({ name: 'AI-DLC health check', cwd: this.root });
        term.show();
        term.sendText('aidlc doctor');
      });
  }
}

class Tree implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  constructor(private readonly lens: Lens, private readonly kind: 'stages' | 'outputs' | 'intents' | 'health') {
    lens.onChange(() => this.emitter.fire());
  }

  getChildren(node?: Node): Node[] {
    const { snap } = this.lens;
    const it = snap.intent;
    if (this.kind === 'health') {
      return node ? [] : snap.state === 'none' && !snap.health.length ? [{ t: 'info', label: 'No AI-DLC project in this workspace' }] : snap.health.map((h) => ({ t: 'health', ...h }));
    }
    if (this.kind === 'intents') return node ? [] : snap.intents.map((intent) => ({ t: 'intent', intent }));
    if (!it) return [];
    if (this.kind === 'outputs') {
      if (node) return [];
      const files = it.stages.flatMap((s) => s.artifacts.filter(readable)).sort((a, b) => b.mtime - a.mtime).slice(0, 200);
      return files.length ? files.map((file) => ({ t: 'file', file, showStage: true })) : [{ t: 'info', label: 'No outputs yet' }];
    }
    if (!node) return it.phases.filter((p) => p.planned > 0).map((p) => ({ t: 'phase', id: p.id }));
    if (node.t === 'phase') return it.stages.filter((s) => s.phase === node.id && s.status !== 'excluded').map((stage) => ({ t: 'stage', stage }));
    if (node.t === 'stage') return node.stage.artifacts.filter((a) => a.kind !== 'notes' && a.kind !== 'other').map((file) => ({ t: 'file', file }));
    return [];
  }

  getTreeItem(node: Node): vscode.TreeItem {
    const { snap } = this.lens;
    const it = snap.intent;
    switch (node.t) {
      case 'phase': {
        const p = it!.phases.find((x) => x.id === node.id)!;
        const stages = it!.stages.filter((s) => s.phase === node.id && s.status !== 'excluded');
        const live = stages.some((s) => ['active', 'awaiting', 'revising'].includes(s.status));
        const item = new vscode.TreeItem(phaseName(node.id), live ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `phase:${it!.dirName}:${node.id}:${live}`;
        item.description = `${p.done}/${p.planned}`;
        item.iconPath = p.done === p.planned ? themeIcon('pass-filled', 'charts.green') : live ? themeIcon('circle-filled', 'charts.blue') : themeIcon('circle-large-outline');
        return item;
      }
      case 'stage': {
        const s = node.stage;
        const kids = s.artifacts.some((a) => a.kind !== 'notes' && a.kind !== 'other');
        const item = new vscode.TreeItem(s.name, kids ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
        item.id = `stage:${it!.dirName}:${s.slug}`;
        // A stage can be "in progress" in the state file while nothing is running: say which.
        const current = s.slug === it!.currentStage && (s.status === 'active' || s.status === 'revising');
        const held = !current ? '' : it!.status === 'parked' ? 'parked' : it!.attention.some((a) => a.kind === 'ask' && a.stage === s.slug) ? 'waiting for your answer' : it!.quiet ? (it!.quiet.ended ? 'stopped' : `no activity for ${dur(Math.max(0, snap.now - it!.quiet.since))}`) : '';
        const [icon, color] = held === 'parked' ? (['debug-pause', 'descriptionForeground'] as const) : held && it!.quiet ? (['debug-pause', 'charts.yellow'] as const) : held ? STATUS_ICON.awaiting : STATUS_ICON[s.status];
        item.iconPath = themeIcon(icon, color);
        const waiting = s.status === 'awaiting' && s.waitingSince ? `waiting ${dur(Math.max(0, snap.now - s.waitingSince))}` : '';
        item.description = [held || waiting || (s.status === 'active' || s.status === 'revising' ? STATUS_WORD[s.status].toLowerCase() : ''), s.status !== 'pending' && s.status !== 'skipped' ? s.agent : '', s.openQuestions ? `${s.openQuestions} unanswered` : ''].filter(Boolean).join(' · ');
        const tip = new vscode.MarkdownString(`**${s.name}**${s.number ? ` (stage ${s.number})` : ''}\n\n${s.plain ?? ''}\n\n${STATUS_WORD[s.status]}`);
        if (s.workMs + s.waitMs > 0) tip.appendMarkdown(`\n\nAI working ${dur(s.workMs)}, waiting on people ${dur(s.waitMs)}`);
        item.tooltip = tip;
        item.contextValue = 'stage';
        if (!kids) item.command = { command: 'aidlcLens.openDashboard', title: 'Open', arguments: [{ stage: s.slug }] };
        return item;
      }
      case 'file': {
        const a = node.file;
        const item = new vscode.TreeItem(a.name);
        item.id = `file:${this.kind}:${a.path}`;
        item.resourceUri = vscode.Uri.file(a.path);
        item.iconPath = a.kind === 'key' ? themeIcon('star-full', 'charts.yellow') : a.kind === 'questions' ? themeIcon('question', a.questions?.open ? 'charts.blue' : undefined) : a.kind === 'review' ? themeIcon('checklist') : vscode.ThemeIcon.File;
        const stage = node.showStage ? it?.stages.find((s) => s.slug === a.stage)?.name : undefined;
        item.description = [stage, a.unit, a.kind === 'key' ? 'read this first' : '', a.questions?.open ? `${a.questions.open} unanswered` : '', node.showStage ? `${dur(Math.max(0, snap.now - a.mtime))} ago` : ''].filter(Boolean).join(' · ');
        item.tooltip = a.rel;
        item.contextValue = 'artifact';
        item.command = { command: 'aidlcLens.open', title: 'Open', arguments: [a.path, a.questions?.firstOpenLine] };
        return item;
      }
      case 'intent': {
        const i = node.intent;
        const item = new vscode.TreeItem(i.label);
        item.id = `intent:${i.dirName}`;
        const viewing = it?.dirName === i.dirName;
        item.description = `${i.waiting ? 'waiting' : i.quiet ? 'stopped' : i.status} · ${i.done}/${i.planned}`;
        item.iconPath = i.waiting ? themeIcon('bell-dot', 'charts.yellow') : i.status === 'complete' ? themeIcon('pass-filled', 'charts.green') : i.status === 'parked' ? themeIcon('debug-pause') : i.status === 'archived' ? themeIcon('archive') : themeIcon(viewing ? 'eye' : 'circle-large-outline', i.active ? 'charts.blue' : undefined);
        item.tooltip = new vscode.MarkdownString(`**${i.label}**${i.active ? ' (active)' : ''}${viewing ? ' (showing)' : ''}${i.scope ? `\n\nPlan: ${i.scope}` : ''}\n\n${i.request ?? ''}\n\n\`${i.dirName}\``);
        item.command = { command: 'aidlcLens.viewIntent', title: 'View', arguments: [i.dirName] };
        return item;
      }
      case 'health': {
        const item = new vscode.TreeItem(node.label);
        item.description = node.value;
        item.tooltip = `${node.label}: ${node.value}`;
        item.iconPath = node.level === 'ok' ? themeIcon('pass', 'charts.green') : node.level === 'warn' ? themeIcon('warning', 'charts.yellow') : themeIcon('info');
        if (node.path) item.command = { command: 'aidlcLens.open', title: 'Open', arguments: [node.path, undefined, true] };
        return item;
      }
      default:
        return new vscode.TreeItem(node.label);
    }
  }
}

export async function activate(ctx: vscode.ExtensionContext) {
  const lens = new Lens(ctx);
  const reg = (id: string, fn: (...args: any[]) => unknown) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));

  ctx.subscriptions.push(
    vscode.window.registerWebviewViewProvider('aidlcLens.now', { resolveWebviewView: (v) => lens.resolveSidebar(v) }, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerTreeDataProvider('aidlcLens.stages', new Tree(lens, 'stages')),
    vscode.window.registerTreeDataProvider('aidlcLens.outputs', new Tree(lens, 'outputs')),
    vscode.window.registerTreeDataProvider('aidlcLens.intents', new Tree(lens, 'intents')),
    vscode.window.registerTreeDataProvider('aidlcLens.health', new Tree(lens, 'health')),
  );

  reg('aidlcLens.openDashboard', (arg?: { stage?: string }) => lens.openDashboard(arg && typeof arg.stage === 'string' ? { stage: arg.stage } : {}));
  reg('aidlcLens.presenter', () => lens.openDashboard({ presenter: true }));
  reg('aidlcLens.refresh', () => lens.refresh());
  reg('aidlcLens.showDemo', () => lens.setDemo(true));
  reg('aidlcLens.exitDemo', () => lens.setDemo(false));
  reg('aidlcLens.open', (file: string, line?: number, asText?: boolean) => lens.open(file, line, asText));
  reg('aidlcLens.openSource', (node?: Node) => node?.t === 'file' && lens.open(node.file.path, undefined, true));
  reg('aidlcLens.viewIntent', (dirName: string) => lens.viewIntent(dirName));
  reg('aidlcLens.doctor', () => lens.runDoctor());
  reg('aidlcLens.openState', () => lens.snap.intent && lens.open(lens.snap.intent.statePath, undefined, true));
  reg('aidlcLens.revealStage', (node?: Node) => {
    const file = node?.t === 'stage' ? node.stage.artifacts[0] : undefined;
    if (file) return vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(path.dirname(file.path)));
    return vscode.window.showInformationMessage('This stage has not written any files yet.');
  });
  reg('aidlcLens.openWaiting', () => {
    const gate = lens.snap.intent?.attention.find((a) => a.kind === 'approval');
    if (gate?.path) return lens.open(gate.path);
    if (gate) return lens.openDashboard({ stage: gate.stage });
    return vscode.window.showInformationMessage('Nothing is waiting for approval.');
  });
  reg('aidlcLens.copyDecisions', async () => {
    const it = lens.snap.intent;
    if (!it) return;
    await vscode.env.clipboard.writeText(decisionsMarkdown(it));
    void vscode.window.showInformationMessage('Decision log copied. Paste it into your notes.');
  });
  reg('aidlcLens.pickIntent', async () => {
    const pick = await vscode.window.showQuickPick(
      lens.snap.intents.map((i) => ({ label: i.label, description: [i.active ? 'active' : '', i.scope, i.waiting ? 'waiting for you' : i.quiet ? 'stopped' : i.status].filter(Boolean).join(' · '), detail: i.request, dirName: i.dirName })),
      { placeHolder: 'Choose an intent to view. This does not change which one the framework is working on.' },
    );
    if (pick) await lens.viewIntent(pick.dirName);
  });
  reg('aidlcLens.pickFolder', async () => {
    const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file');
    const pick = await vscode.window.showQuickPick(folders.map((f) => ({ label: f.name, description: f.uri.fsPath })), { placeHolder: 'Which folder should AI-DLC Lens show?' });
    if (pick?.description) {
      await lens.pickRoot(pick.description);
      await lens.refresh();
    }
  });

  await lens.start();
  // Read-only handle for other extensions and for the end-to-end test.
  return { snapshot: () => lens.snap, refresh: () => lens.refresh(), preview: (file: string) => lens.preview(file), search: (q: string) => lens.search(q) };
}

export function deactivate() {}
