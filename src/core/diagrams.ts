import type { Diagram, IntentView } from './types';

/* Finding, tidying, remembering and comparing the Mermaid diagrams that AI-DLC writes into its documents. */

const MAX_SOURCE = 20_000;
const MAX_PER_FILE = 40;

const KINDS: [RegExp, string][] = [
  [/^(flowchart|graph)\b/, 'Flow'],
  [/^sequenceDiagram\b/, 'Sequence'],
  [/^erDiagram\b/, 'Data model'],
  [/^stateDiagram/, 'States'],
  [/^classDiagram/, 'Classes'],
  [/^C4/, 'C4'],
  [/^architecture/, 'Architecture'],
  [/^journey\b/, 'User journey'],
  [/^gantt\b/, 'Schedule'],
  [/^mindmap\b/, 'Mind map'],
  [/^timeline\b/, 'Timeline'],
  [/^block/, 'Blocks'],
];

/** The line that names the diagram type, skipping front matter, directives and comments. */
function header(source: string): string {
  const body = source.replace(/^\s*---\n[\s\S]*?\n---\n/, '').replace(/%%\{[\s\S]*?\}%%/g, '');
  return body.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('%%')) ?? '';
}

export function diagramKind(source: string): string {
  const h = header(source);
  return KINDS.find(([re]) => re.test(h))?.[1] ?? 'Diagram';
}

const plain = (s: string) => s.replace(/[*_`]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();

/** The "Text fallback: ..." note under a diagram, written either as a comment or as a paragraph. */
function textFallback(lines: string[], from: number): string | undefined {
  let i = from;
  while (i < lines.length && !lines[i].trim()) i++;
  const m = /^\s*(<!--\s*)?[*_]*text fallback[*_]*\s*:[*_]*\s*(.*)$/i.exec(lines[i] ?? '');
  if (!m) return undefined;
  const said = [m[2]];
  while (!(m[1] ? said[said.length - 1].includes('-->') : !lines[i + 1]?.trim()) && ++i < lines.length) said.push(lines[i]);
  return plain(said.join(' ').replace(/-->[\s\S]*$/, '')).replace(/\s+/g, ' ').slice(0, 1200) || undefined;
}

/** Every ```mermaid block in a Markdown file, titled by the heading it sits under. */
export function findDiagrams(text: string): Diagram[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: Diagram[] = [];
  const used = new Map<string, number>();
  let heading = '';
  for (let i = 0; i < lines.length && out.length < MAX_PER_FILE; i++) {
    const h = /^#{1,6}\s+(.+?)\s*#*$/.exec(lines[i]);
    if (h) {
      heading = plain(h[1]);
      continue;
    }
    const fence = /^\s*(`{3,}|~{3,})\s*([\w-]*)/.exec(lines[i]);
    if (!fence) continue;
    const start = i + 1;
    let end = start;
    while (end < lines.length && !(lines[end].trim().startsWith(fence[1]) && !lines[end].trim().slice(fence[1].length).trim())) end++;
    i = end;
    // An unfinished block is still being written.
    if (fence[2].toLowerCase() !== 'mermaid' || end >= lines.length) continue;
    const source = lines.slice(start, end).join('\n').trim();
    if (!source || source.length > MAX_SOURCE) continue;
    const base = heading || diagramKind(source);
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    out.push({ title: n > 1 ? `${base} (${n})` : base, line: start + 1, source, alt: textFallback(lines, end + 1) });
  }
  return out;
}

/* ---------- drawing, with a second chance for common slips ---------- */

const quote = (label: string) => `"${label.trim().replace(/"/g, "'")}"`;
const SPECIAL = /[^\w\s.,'-]/;

/**
 * Fixes the punctuation on one line that most often stops an AI-written flowchart from drawing: labels that need
 * quotes, and `end` used as a box name. Returns undefined if there is nothing it knows how to fix.
 */
export function tidyLine(source: string, line: number): string | undefined {
  if (!/^(flowchart|graph)\b/.test(header(source))) return undefined;
  const lines = source.split('\n');
  const was = lines[line - 1];
  if (was === undefined) return undefined;
  const now = was
    .replace(/\|([^|"]+)\|/g, (all, label: string) => (SPECIAL.test(label) ? `|${quote(label)}|` : all))
    .replace(/([\w-]+)\[(?![[(/\\"])([^\]"]+)\]/g, (all, id: string, label: string) => (SPECIAL.test(label) ? `${id}[${quote(label)}]` : all))
    .replace(/([\w-]+)\{(?![{"])([^{}"]+)\}/g, (all, id: string, label: string) => (SPECIAL.test(label) ? `${id}{${quote(label)}}` : all))
    .replace(/([\w-]+)\((?![(["])((?:[^()"]|\([^()"]*\))+)\)(?=\s*($|[-=<&;~]|:::))/g, (all, id: string, label: string) => (SPECIAL.test(label) ? `${id}(${quote(label)})` : all))
    .replace(/(^\s*|[>|&-]\s*)end(?=\s*(?:-|=|&|\[|\(|\{|$))/g, (all, before: string) => (was.trim() === 'end' ? all : `${before}End`));
  if (now === was) return undefined;
  lines[line - 1] = now;
  return lines.join('\n');
}

export interface Drawing {
  svg?: string;
  width?: number;
  height?: number;
  /** Lines of the diagram whose punctuation had to be tidied before it would draw. */
  tidied: number[];
  /** Why it could not be drawn, in one sentence. */
  error?: string;
  errorLine?: number;
}

/** Draws a diagram, tidying one line at a time if it has a syntax slip. The file itself is never changed. */
export async function drawDiagram(render: (source: string) => Promise<{ svg: string; width: number; height: number }>, source: string): Promise<Drawing> {
  const tidied: number[] = [];
  let text = source;
  for (;;) {
    try {
      const { svg, width, height } = await render(text);
      return { svg, width, height, tidied };
    } catch (err) {
      const e = err as { message?: string; line?: number };
      const next = e.line && !tidied.includes(e.line) && tidied.length < 30 ? tidyLine(text, e.line) : undefined;
      if (next === undefined) {
        const said = String(e.message ?? err).split('\n')[0].replace(/^Error at line \d+(, column \d+)?:\s*/, '');
        return { tidied: [], error: said || 'It has a mistake in it.', errorLine: e.line };
      }
      tidied.push(e.line!);
      text = next;
    }
  }
}

/* ---------- what changed since the room last saw it ---------- */

interface Shown {
  source: string;
  before?: string;
  at: number;
}
const DAY = 24 * 3_600_000;

/**
 * Remembers each diagram as it stood when a stage last stopped for people. If the AI then changes it, the old version
 * is attached as `previous`. Versions written and rewritten while the AI was still working are not worth showing.
 */
export class DiagramMemory {
  private readonly shown = new Map<string, Shown>();

  /** Takes back what `save` gave out. Anything unreadable is ignored. */
  constructor(saved?: unknown) {
    if (!Array.isArray(saved)) return;
    for (const row of saved) {
      const [key, m] = Array.isArray(row) ? row : [];
      if (typeof key === 'string' && typeof m?.source === 'string' && typeof m.at === 'number') this.shown.set(key, { source: m.source, at: m.at, before: typeof m.before === 'string' ? m.before : undefined });
    }
  }

  /** Plain data to keep between sessions, the most recently changed kept first. */
  save(): [string, Shown][] {
    return [...this.shown].filter(([, m]) => m.source.length < 50_000).sort((a, b) => b[1].at - a[1].at).slice(0, 200);
  }

  apply(intent?: IntentView, now = Date.now()): void {
    if (!intent) return;
    for (const s of intent.stages) {
      const stopped = s.status === 'awaiting' || s.status === 'done';
      for (const a of s.artifacts) {
        for (const d of a.diagrams ?? []) {
          const key = `${a.path}|${d.title}`;
          const m = this.shown.get(key);
          // After a day a change is old news, though what people last saw still counts.
          const before = m && now - m.at < DAY ? m.before : undefined;
          if (stopped) {
            if (!m) this.shown.set(key, { source: d.source, at: now });
            else if (m.source !== d.source) this.shown.set(key, { source: d.source, before: m.source, at: now });
            d.previous = m && m.source !== d.source ? m.source : before;
          } else if (m) d.previous = m.source !== d.source ? m.source : before;
          if (d.previous === d.source) d.previous = undefined;
        }
      }
    }
  }
}

/* ---------- comparing two drawings ---------- */

export interface Box {
  id: string;
  label: string;
}

/** Names match whatever their case, spacing or punctuation: "Order Service", "order-service" and "OrderService". */
const same = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Boxes in `a` with no box of the same name in `b`. */
export function onlyIn(a: Box[], b: Box[]): Box[] {
  const names = new Set(b.map((x) => same(x.label) || same(x.id)));
  return a.filter((x) => !names.has(same(x.label) || same(x.id)));
}

/** Splits an element tag such as `e:Orders>Stock` or `m:U>L#2` into its two ends. */
export function ends(tag: string): [string, string] | undefined {
  const m = /^(?:e|m|rel):(.+?)-?>(.+?)(?:#\d+)?$/.exec(tag);
  return m ? [m[1], m[2]] : undefined;
}

/**
 * VS Code's security policy flags a `style` attribute even in a drawing being read off the page. This moves them to
 * `data-css` before the text is parsed, touching only tags, so a label that mentions style="…" is left as written.
 */
export const unstyled = (svg: string) =>
  svg.replace(/<[A-Za-z][^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*)*>/g, (open) =>
    open.replace(/(\s)([^\s=/<>"']+)(\s*=\s*)("[^"]*"|'[^']*')/g, (all, space, name, eq, value) => (name === 'style' ? `${space}data-css${eq}${value}` : all)),
  );
