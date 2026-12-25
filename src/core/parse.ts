import type { Finding, QuestionItem, StageStatus } from './types';

/* ---------- aidlc-state.md ---------- */

export interface StateRow {
  slug: string;
  marker: string;
  status: StageStatus;
  phase: string;
  skipReason?: string;
}

export interface ParsedState {
  stub: boolean;
  fields: Map<string, string>;
  rows: StateRow[];
  phaseStatus: Map<string, string>;
  units: { unit: string; owner?: string; cells: { stage: string; status: StageStatus }[] }[];
}

const MARKER: Record<string, StageStatus> = {
  ' ': 'pending',
  '-': 'active',
  '?': 'awaiting',
  R: 'revising',
  x: 'done',
  X: 'done',
  S: 'skipped',
};

const FIELD = /^\s*- \*\*([^*]+)\*\*:[ \t]*(.*)$/;
// The framework writes an em dash; accept an en dash or hyphen too in case a file was hand-edited.
const ROW = /^- \[([ xXSR?-])\] (\S+)\s*(?:—|–|-)\s*(.*)$/;

export function parseState(text: string): ParsedState {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const fields = new Map<string, string>();
  const rows: StateRow[] = [];
  const phaseStatus = new Map<string, string>();
  const units: ParsedState['units'] = [];
  let section = '';
  let phase = '';
  let unitHeader: string[] | null = null;

  for (const line of lines) {
    const h2 = /^## (.+?)\s*$/.exec(line);
    if (h2) {
      section = h2[1].toLowerCase();
      unitHeader = null;
      continue;
    }
    const h3 = /^### (.+?)\s*$/.exec(line);
    if (h3) {
      phase = h3[1].replace(/\s*PHASE\s*$/i, '').trim().toLowerCase();
      continue;
    }
    if (section === 'stage progress') {
      const m = ROW.exec(line);
      if (m) {
        const [, marker, slug, rest] = m;
        const skip = /^SKIP\b[:\s]*(.*)$/i.exec(rest.trim());
        let status = MARKER[marker] ?? 'pending';
        if (skip && status === 'pending') status = 'excluded';
        rows.push({ slug, marker, status, phase, skipReason: skip?.[1]?.trim() || undefined });
        continue;
      }
    }
    if (section === 'unit progress' && line.trim().startsWith('|')) {
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (!unitHeader) {
        unitHeader = cells.map((c) => c.toLowerCase());
      } else if (!cells.every((c) => /^:?-+:?$/.test(c))) {
        const row: ParsedState['units'][number] = { unit: cells[0] ?? '', cells: [] };
        unitHeader.forEach((head, i) => {
          if (i === 0) return;
          const value = cells[i] ?? '';
          if (head === 'owner') row.owner = value && value !== '-' ? value : undefined;
          else if (head !== 'gate' && head !== 'merged') {
            const mk = /\[([ xXSR?-])\]/.exec(value)?.[1] ?? (value.length === 1 ? value : undefined);
            if (mk !== undefined && MARKER[mk]) row.cells.push({ stage: head, status: MARKER[mk] });
          }
        });
        if (row.unit) units.push(row);
      }
      continue;
    }
    const f = FIELD.exec(line);
    if (f) {
      const key = f[1].trim();
      const value = f[2].trim();
      if (section === 'phase progress') phaseStatus.set(key.toLowerCase(), value);
      else if (!fields.has(key)) fields.set(key, value);
    }
  }

  const meaningful = lines.filter((l) => l.trim() && !l.startsWith('# '));
  return { stub: meaningful.length === 0, fields, rows, phaseStatus, units };
}

/* ---------- audit shards ---------- */

export interface AuditEvent {
  at: number;
  event: string;
  fields: Record<string, string>;
  shard: string;
  pos: number;
}

const AUDIT_FIELD = /^\*\*([^*]+)\*\*:[ \t]?(.*)$/;

export function parseTime(value?: string): number | undefined {
  if (!value) return undefined;
  const t = Date.parse(value.trim());
  return Number.isNaN(t) ? undefined : t;
}

/** The framework stores newlines inside a value as the two characters "\n". */
export function unescapeValue(v: string): string {
  return v.replace(/\\n/g, '\n').trim();
}

export function parseAudit(text: string, shard: string): AuditEvent[] {
  const out: AuditEvent[] = [];
  const blocks = text.replace(/\r\n/g, '\n').split(/\n---\n/);
  blocks.forEach((block, pos) => {
    const fields: Record<string, string> = {};
    for (const line of block.split('\n')) {
      const m = AUDIT_FIELD.exec(line.trim());
      if (m && !(m[1] in fields)) fields[m[1].trim()] = unescapeValue(m[2]);
    }
    const at = parseTime(fields['Timestamp']);
    if (!fields['Event'] || at === undefined) return;
    out.push({ at, event: fields['Event'].trim(), fields, shard, pos });
  });
  return out;
}

/** Merge shards into one ordered history, dropping rows that were copied between shards. */
export function mergeAudit(lists: AuditEvent[][]): AuditEvent[] {
  const all = lists.flat();
  all.sort((a, b) => a.at - b.at || a.shard.localeCompare(b.shard) || a.pos - b.pos);
  const seen = new Set<string>();
  return all.filter((e) => {
    const key = `${e.at}|${e.event}|${JSON.stringify(e.fields)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/* ---------- intents.json ---------- */

export interface RegistryEntry {
  uuid?: string;
  slug?: string;
  dirName?: string;
  scope?: string;
  status?: string;
  request?: string;
}

/**
 * Read intents.json the way the framework does: tolerate a BOM, comments,
 * trailing commas and unresolved git conflict markers.
 */
export function parseRegistry(text: string): RegistryEntry[] {
  const pick = (v: unknown): RegistryEntry[] =>
    Array.isArray(v) ? v.filter((x): x is RegistryEntry => !!x && typeof x === 'object') : [];
  const stripped = text.replace(/^\uFEFF/, '');
  try {
    return dedupe(pick(JSON.parse(stripped)));
  } catch {
    /* fall through to the tolerant path */
  }
  const cleaned = stripped
    .split('\n')
    .filter((l) => !/^(<<<<<<<|=======|>>>>>>>|\|\|\|\|\|\|\|)/.test(l))
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/,(\s*[\]}])/g, '$1');
  try {
    return dedupe(pick(JSON.parse(cleaned)));
  } catch {
    /* fall through: recover whatever flat objects we can */
  }
  const found: RegistryEntry[] = [];
  for (const m of cleaned.matchAll(/\{[^{}]*\}/g)) {
    try {
      found.push(JSON.parse(m[0].replace(/,(\s*})/g, '$1')) as RegistryEntry);
    } catch {
      /* skip a damaged row */
    }
  }
  return dedupe(found);
}

function dedupe(rows: RegistryEntry[]): RegistryEntry[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const key = r.uuid ?? r.dirName ?? r.slug ?? JSON.stringify(r);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Does a record folder belong to this registry row? Mirrors the framework's matching rule. */
export function registryMatches(entry: RegistryEntry, dirName: string): boolean {
  if (entry.dirName) return entry.dirName === dirName;
  if (!entry.slug || !entry.uuid) return false;
  const m = new RegExp(`^${entry.slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-([0-9a-f]+)$`).exec(dirName);
  return !!m && entry.uuid.replace(/-/g, '').endsWith(m[1]);
}

/* ---------- question files ---------- */

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function countQuestions(text: string): { total: number; open: number; firstOpenLine?: number; items: QuestionItem[] } {
  let total = 0;
  let open = 0;
  let firstOpenLine: number | undefined;
  let heading = '';
  let n: number | undefined;
  let who: string | undefined;
  let see: string | undefined;
  let fenced = false;
  let options = new Map<string, string>();
  const items: QuestionItem[] = [];
  text.replace(/\r\n/g, '\n').split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) return;
    const h = /^#{2,6}\s+(.+?)\s*$/.exec(line);
    if (h) {
      const parts = /^(?:Q(?:uestion)?\s*(\d+)[.:)]?\s*)?(?:\[([^\]]+)\]\s*)?(.*)$/i.exec(h[1])!;
      n = parts[1] ? Number(parts[1]) : undefined;
      who = parts[2]?.trim();
      heading = parts[3];
      see = undefined;
      options = new Map();
      return;
    }
    see ??= /`(?:[^`]*\/)?([^`/]+\.md)`/.exec(line)?.[1];
    const opt = /^\s*([A-Z])[.)]\s+(.+?)\s*$/.exec(line);
    if (opt) options.set(opt[1], opt[2]);
    // The framework only treats a tag at the start of a line as an answer slot.
    const m = /^\s*\[Answer\]:(.*)$/.exec(line);
    if (!m) return;
    // The sign-off on the summary is asked in the chat and shown as that question, not as a file question.
    if (/summary confirmation/i.test(heading)) return;
    total++;
    let a = m[1].trim();
    if (!a) {
      open++;
      firstOpenLine ??= i + 1;
    } else if (/^[A-Z](\s*,\s*[A-Z])*$/.test(a)) {
      // Answers are stored as option letters; show what was actually chosen.
      a = a.split(/\s*,\s*/).map((k) => (options.has(k) ? `${k}. ${options.get(k)}` : k)).join('; ');
    }
    if (items.length < 60) items.push({ n, who, q: clip(heading, 300), options: [...options].slice(0, 12).map(([key, text]) => ({ key, text: clip(text, 200) })), see, a: clip(a, 400), line: i + 1 });
    heading = '';
  });
  return { total, open, firstOpenLine, items };
}

/**
 * The question numbers in a text such as "Q1-Q11", "Q2 and Q5" or "Q1: which option". The AI often records only
 * this much in the audit trail; the wording is in the questions file.
 */
export function questionNumbers(text: string): number[] | undefined {
  const labelled = /^Q\s*(\d{1,3})\s*[:.]\s+\S/i.exec(text.trim());
  if (labelled) return [Number(labelled[1])];
  if (!/^Q(?:uestions?|s)?\s*\d{1,3}(?:\s*(?:-|–|—|,|&|to|and|,\s*and)\s*Q?\s*\d{1,3})*\.?$/i.test(text.trim())) return undefined;
  const found = new Set<number>();
  for (const m of text.matchAll(/(\d+)(?:\s*(?:-|–|—|to)\s*Q?\s*(\d+))?/gi)) {
    for (let n = Number(m[1]); n <= Number(m[2] ?? m[1]) && found.size < 100; n++) found.add(n);
  }
  return [...found];
}

/** Splits "Q1: B. Many; Q2: A, B" into the answer given to each question. */
export function answersByNumber(text: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const part of text.split(/[;\n]\s*(?=Q\s*\d+\s*[:.=])/i)) {
    const m = /^\s*Q\s*(\d+)\s*[:.=]\s*([\s\S]+?)\s*$/i.exec(part);
    if (m) out.set(Number(m[1]), m[2]);
  }
  return out;
}

/** An answer in words: option letters are replaced by what they stand for. */
export function answerInWords(answer: string, options: QuestionItem['options']): string {
  const m = /^([A-Z](?:\s*(?:,|&|and)\s*[A-Z])*)(?:[.)]\s.*)?$/s.exec(answer.trim());
  const picked = m?.[1].split(/\s*(?:,|&|and)\s*/).map((k) => options.find((o) => o.key === k)?.text);
  return picked?.every((p) => p !== undefined) ? picked.join('; ') : answer.trim();
}

const SEVERITIES = ['critical', 'major', 'minor'];
const severityRank = (s: string) => (SEVERITIES.indexOf(s.toLowerCase()) + SEVERITIES.length + 1) % (SEVERITIES.length + 1);

/** What a reviewer still wants looked at. AI-DLC keeps every point in one table and calls the open ones New or Unresolved. */
export function openFindings(text: string): Finding[] {
  const from = text.search(/^### Findings\s*$/m);
  if (from < 0) return [];
  const section = text.slice(from).split(/\n#{1,3} /)[0];
  const rows = section
    .split(/\r?\n/)
    .filter((l) => /^\s*\|/.test(l))
    .map((l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|')));
  const head = rows[0]?.map((c) => c.toLowerCase()) ?? [];
  const [id, severity, finding, status] = ['id', 'severity', 'finding', 'status'].map((h) => head.indexOf(h));
  if (id < 0 || finding < 0 || status < 0) return [];
  return rows
    .slice(1)
    .filter((r) => /^(new|unresolved)$/i.test(r[status] ?? ''))
    .map((r) => ({ id: r[id], severity: r[severity] ?? '', text: clip(/^.+?[.!?](?=\s+[A-Z"“]|$)/.exec(r[finding])?.[0] ?? r[finding], 200) }))
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
}
