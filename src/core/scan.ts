import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { buildIntent, type RawFile, type RawIntent } from './build';
import { BUILT_IN_STAGES, stagesFromGraph } from './catalog';
import { findDiagrams } from './diagrams';
import { countQuestions, openFindings, mergeAudit, parseAudit, parseRegistry, parseState, parseTime, registryMatches, type RegistryEntry } from './parse';
import { parseUsage } from './usage';
import type { Diagram, HealthRow, IntentSummary, IntentView, Snapshot, StageDef } from './types';

/**
 * Everything in this file only reads. The extension changes nothing in the
 * workspace; a test enforces that no file-changing API appears in the source.
 */

const HARNESS_DIRS = ['.claude', '.kiro', '.codex', '.aidlc', '.cursor'];
const SPACE_NAME = /^[a-z][a-z0-9-]*$/;
const MAX_FILES = 3000;
const MAX_TEXT = 4 * 1024 * 1024;

export async function readText(file: string, max = MAX_TEXT): Promise<string | undefined> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > max) return undefined;
    return await fs.readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

const diagramCache = new Map<string, { stamp: string; diagrams: Diagram[] }>();

/** Diagrams in a Markdown file. Each version of a file is read once. */
async function diagramsIn(file: string, stat: { mtimeMs: number; size: number }): Promise<Diagram[] | undefined> {
  if (!file.endsWith('.md') || stat.size > 1024 * 1024) return undefined;
  const stamp = `${stat.mtimeMs}:${stat.size}`;
  let hit = diagramCache.get(file);
  if (hit?.stamp !== stamp) {
    if (diagramCache.size > 5000) diagramCache.clear();
    hit = { stamp, diagrams: findDiagrams((await readText(file)) ?? '') };
    diagramCache.set(file, hit);
  }
  return hit!.diagrams.length ? hit!.diagrams.map((d) => ({ ...d })) : undefined;
}

async function readJson(file: string, max = MAX_TEXT): Promise<unknown> {
  const text = await readText(file, max);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
}

async function dirs(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

const exists = (p: string) => fs.stat(p).then(() => true, () => false);

export interface Harness {
  name: string;
  dir: string;
  version?: string;
  product?: string;
}

export async function findHarness(root: string): Promise<Harness | undefined> {
  for (const dir of HARNESS_DIRS) {
    const manifest = (await readJson(path.join(root, dir, 'tools', 'data', 'harness.json'), 64 * 1024)) as Record<string, unknown> | undefined;
    if (!manifest || typeof manifest.name !== 'string' || !manifest.name) continue;
    const stamp = (await readJson(path.join(root, dir, 'tools', 'data', 'aidlc-stamp.json'), 64 * 1024)) as Record<string, unknown> | undefined;
    return {
      name: manifest.name,
      dir,
      version: typeof stamp?.frameworkVersion === 'string' ? stamp.frameworkVersion : undefined,
      product: typeof manifest.productName === 'string' ? manifest.productName : undefined,
    };
  }
  return undefined;
}

async function loadStages(root: string, harness?: Harness): Promise<{ stages: StageDef[]; source: Snapshot['stageSource'] }> {
  if (harness) {
    const fromProject = stagesFromGraph(await readJson(path.join(root, harness.dir, 'tools', 'data', 'stage-graph.json')));
    if (fromProject) return { stages: fromProject, source: 'project' };
  }
  return { stages: BUILT_IN_STAGES, source: 'built-in' };
}

async function walk(root: string, recordDir: string): Promise<RawFile[]> {
  const out: RawFile[] = [];
  const visit = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6 || out.length >= MAX_FILES) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth === 0 && (e.name === 'audit' || e.name === 'archive')) continue;
        await visit(full, depth + 1);
      } else if (e.isFile()) {
        try {
          const stat = await fs.stat(full);
          const file: RawFile = {
            path: full,
            rec: path.relative(recordDir, full).split(path.sep).join('/'),
            rel: path.relative(root, full).split(path.sep).join('/'),
            mtime: stat.mtimeMs,
            size: stat.size,
            diagrams: await diagramsIn(full, stat),
          };
          if (/-questions\.md$/.test(e.name)) {
            const text = await readText(full, 1024 * 1024);
            if (text !== undefined) file.questions = countQuestions(text);
          }
          if (/\/reviews\/[^/]+\.md$/.test(file.rec)) {
            const text = await readText(full, 1024 * 1024);
            if (text !== undefined) file.findings = openFindings(text);
          }
          out.push(file);
        } catch {
          /* file vanished mid-scan */
        }
      }
    }
  };
  await visit(recordDir, 0);
  return out;
}

async function readAudit(recordDir: string) {
  const lists = [];
  let shards = 0;
  for (const dir of [path.join(recordDir, 'audit'), path.join(recordDir, '.aidlc-engine', 'audit')]) {
    let names: string[] = [];
    try {
      names = (await fs.readdir(dir)).filter((n) => n.endsWith('.md'));
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      const text = await readText(path.join(dir, name), 16 * 1024 * 1024);
      if (text === undefined) continue;
      shards++;
      lists.push(parseAudit(text, name));
    }
  }
  return { events: mergeAudit(lists), shards };
}

/**
 * When the framework's hooks last ran for this intent. Each one writes the time into a small file, so this holds
 * even if the project has been copied. `session-end` is left out: it marks the AI stopping, not working.
 */
async function lastHeartbeat(recordDir: string): Promise<number | undefined> {
  const engine = path.join(recordDir, '.aidlc-engine');
  const beats = path.join(engine, 'hooks-health');
  let names: string[] = [];
  try {
    names = (await fs.readdir(beats)).filter((n) => n.endsWith('.last') && n !== 'session-end.last');
  } catch {
    /* not every version or harness keeps these */
  }
  const texts = await Promise.all([path.join(engine, 'engine-touch'), ...names.map((n) => path.join(beats, n))].map((f) => readText(f, 1024)));
  const times = texts.map((t) => parseTime(t?.trim())).filter((t): t is number => t !== undefined);
  return times.length ? Math.max(...times) : undefined;
}

async function codeKnowledge(root: string, spaceDir: string): Promise<RawFile[]> {
  const out: RawFile[] = [];
  const base = path.join(spaceDir, 'codekb');
  for (const repo of await dirs(base)) {
    let names: string[] = [];
    try {
      names = await fs.readdir(path.join(base, repo));
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.md') || /-timestamp\.md$/.test(name)) continue;
      const full = path.join(base, repo, name);
      try {
        const stat = await fs.stat(full);
        out.push({ path: full, rec: `codekb/${repo}/${name}`, rel: path.relative(root, full).split(path.sep).join('/'), mtime: stat.mtimeMs, size: stat.size, diagrams: await diagramsIn(full, stat), stage: 'reverse-engineering' });
      } catch {
        /* ignore */
      }
    }
  }
  return out;
}

export interface LoadOptions {
  /** Intent folder name the user chose to view. Falls back to the framework's active intent. */
  viewIntent?: string;
  now?: number;
}

export async function loadSnapshot(root: string, opts: LoadOptions = {}): Promise<Snapshot> {
  const now = opts.now ?? Date.now();
  const aidlc = path.join(root, 'aidlc');
  const harness = await findHarness(root);
  const base: Snapshot = {
    state: 'none',
    root,
    rootName: path.basename(root),
    demo: false,
    now,
    harness,
    space: 'default',
    spaces: [],
    intents: [],
    needsPick: false,
    browsing: false,
    health: [],
    stageSource: 'built-in',
  };
  const hasAidlc = await exists(aidlc);
  if (!hasAidlc && !harness) return base;

  const spaces = (await dirs(path.join(aidlc, 'spaces'))).filter((n) => SPACE_NAME.test(n)).sort();
  const wanted = (await readText(path.join(aidlc, 'active-space'), 1024))?.trim();
  const space = wanted && spaces.includes(wanted) ? wanted : 'default';
  const spaceDir = path.join(aidlc, 'spaces', space);
  const intentsDir = path.join(spaceDir, 'intents');

  const registry: RegistryEntry[] = parseRegistry((await readText(path.join(intentsDir, 'intents.json'))) ?? '[]');
  const recordNames: string[] = [];
  for (const name of await dirs(intentsDir)) {
    if (name === 'audit' || name.startsWith('.')) continue;
    if (await exists(path.join(intentsDir, name, 'aidlc-state.md'))) recordNames.push(name);
  }

  const cursor = (await readText(path.join(intentsDir, 'active-intent'), 1024))?.trim();
  const { stages: catalog, source } = await loadStages(root, harness);
  const kb = await codeKnowledge(root, spaceDir);
  // The second is where earlier versions kept it.
  const ledger = (await readJson(path.join(aidlc, '.aidlc-engine', 'sessions', 'usage-ledger.json'))) ?? (await readJson(path.join(aidlc, '.aidlc-sessions', 'usage-ledger.json')));

  const views: IntentView[] = [];
  for (const dirName of recordNames) {
    const recordDir = path.join(intentsDir, dirName);
    const statePath = path.join(recordDir, 'aidlc-state.md');
    const stateText = (await readText(statePath)) ?? '';
    const entry = registry.find((r) => registryMatches(r, dirName));
    const described = await readJson(path.join(recordDir, 'project-description.json'), 256 * 1024);
    const { events, shards } = await readAudit(recordDir);
    const raw: RawIntent = {
      dirName,
      path: recordDir,
      statePath,
      state: parseState(stateText),
      events,
      files: [...(await walk(root, recordDir)), ...kb],
      auditShards: shards,
      // The registry's own `request` field is a question id, not the request text.
      request: typeof described === 'string' && described.trim() ? described.trim() : events.find((e) => e.event === 'WORKFLOW_STARTED')?.fields['Request'] || undefined,
      registryStatus: entry?.status,
      registryScope: entry?.scope,
      touchedAt: await lastHeartbeat(recordDir),
      active: false,
    };
    views.push({ ...buildIntent(raw, catalog, now), usage: parseUsage(ledger, entry?.uuid) });
  }

  // The framework's rule: the cursor if it names a real record, else the only non-archived record.
  const live = views.filter((v) => v.status !== 'archived');
  const activeName = cursor && views.some((v) => v.dirName === cursor) ? cursor : live.length === 1 ? live[0].dirName : undefined;
  for (const v of views) v.active = v.dirName === activeName;
  views.sort((a, b) => Number(b.active) - Number(a.active) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || b.dirName.localeCompare(a.dirName));

  const chosen = views.find((v) => v.dirName === opts.viewIntent) ?? views.find((v) => v.active) ?? (views.length === 1 ? views[0] : undefined);
  const summaries: IntentSummary[] = views.map((v) => ({
    dirName: v.dirName,
    label: v.label,
    request: v.request,
    scope: v.scope,
    status: v.status,
    active: v.active,
    done: v.done,
    planned: v.planned,
    currentStage: v.currentStage,
    waiting: v.waiting,
    quiet: v.quiet,
    updatedAt: v.updatedAt,
  }));

  const pin = (await readText(path.join(root, '.aidlc-version'), 1024))?.trim();
  const health: HealthRow[] = [
    harness
      ? { label: 'Framework', value: `${harness.product ?? harness.name}${harness.version ? ` · v${harness.version}` : ''}`, level: 'ok', path: path.join(root, harness.dir, 'tools', 'data', 'harness.json') }
      : { label: 'Framework', value: 'Not found. Run aidlc config in this folder.', level: 'warn' },
    { label: 'Stage list', value: source === 'project' ? `From this project (${catalog.length} stages)` : 'Built-in list for AI-DLC 2.12', level: source === 'project' ? 'ok' : 'info' },
    { label: 'Space', value: spaces.length > 1 ? `${space} (of ${spaces.length})` : space, level: 'info' },
    { label: 'Intents', value: String(views.length), level: views.length ? 'ok' : 'info' },
  ];
  if (pin) health.push({ label: 'Version pin', value: pin, level: harness?.version && harness.version !== pin ? 'warn' : 'info', path: path.join(root, '.aidlc-version') });
  if (chosen) {
    health.push({ label: 'Audit trail', value: chosen.auditShards ? `${chosen.auditShards} file${chosen.auditShards === 1 ? '' : 's'}` : 'None yet. Timings and decisions need it.', level: chosen.auditShards ? 'ok' : 'warn' });
    health.push({ label: 'State file', value: 'aidlc-state.md', level: 'info', path: chosen.statePath });
  }

  return {
    ...base,
    state: views.length ? 'ready' : 'setup',
    space,
    spaces: spaces.length ? spaces : ['default'],
    intents: summaries,
    intent: chosen,
    needsPick: !chosen && views.length > 1,
    browsing: !!chosen && !chosen.active && views.some((v) => v.active),
    health,
    stageSource: source,
  };
}
