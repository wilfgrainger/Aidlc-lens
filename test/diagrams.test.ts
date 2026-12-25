import mermaid from 'mermaid';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeFixture } from '../scripts/fixture';
import { isDecision, notChosen } from '../src/core/build';
import { diagramKind, DiagramMemory, drawDiagram, ends, findDiagrams, onlyIn, tidyLine, unstyled } from '../src/core/diagrams';
import { loadSnapshot } from '../src/core/scan';
import { axisSpans, timeScale } from '../src/core/timescale';
import type { FeedItem, IntentView } from '../src/core/types';

const block = (source: string) => '```mermaid\n' + source + '\n```\n';

beforeAll(() => mermaid.initialize({ securityLevel: 'strict', theme: 'base' }));
let n = 0;
const render = (source: string) => mermaid.render(`t${++n}`, source);

describe('finding diagrams', () => {
  it('titles each by its heading, numbers repeats, and reads the plain-text description', () => {
    const found = findDiagrams(`# Doc\n\n## Target **state**\n\n${block('graph TD\n  A --> B')}\n<!-- Text fallback: A calls B. -->\n\n${block('graph TD\n  B --> C')}\nText fallback: B calls C,\nand nothing else.\n\nMore prose.\n`);
    expect(found.map((d) => [d.title, d.alt])).toEqual([
      ['Target state', 'A calls B.'],
      ['Target state (2)', 'B calls C, and nothing else.'],
    ]);
    expect(found[0]).toMatchObject({ line: 6, source: 'graph TD\n  A --> B' });
  });
  it('ignores other code, and a block still being written', () => {
    expect(findDiagrams('```ts\nconst a = 1\n```\n````md\n```mermaid\ngraph TD\n```\n````\n```mermaid\ngraph TD\n  A -->')).toEqual([]);
  });
  it('names the kind of diagram past any front matter and settings', () => {
    expect(diagramKind('---\ntitle: x\n---\n%%{init: {}}%%\n%% note\nsequenceDiagram')).toBe('Sequence');
    expect(diagramKind('erDiagram')).toBe('Data model');
  });
});

describe('drawing', () => {
  it('tidies the slips that AI-written flowcharts make, and says which lines', async () => {
    const d = await drawDiagram(render, 'graph TD\n  A[Order (v2)] -->|pays (card)| B[Payment: gateway]\n  B --> end');
    expect(d.error).toBeUndefined();
    expect(d.tidied).toEqual([2, 3]);
    expect(d.svg).toContain('Order (v2)');
  });
  it('leaves a good diagram alone and explains one it cannot draw', async () => {
    expect((await drawDiagram(render, 'flowchart LR\n  A[(Store)] --> B((Hub)) --> C{Ok?}')).tidied).toEqual([]);
    const bad = await drawDiagram(render, 'flowchart TD\n  A[Foo --> B');
    expect(bad).toMatchObject({ tidied: [], errorLine: 2 });
    expect(bad.error).toContain('Unclosed');
    expect(bad.svg).toBeUndefined();
  });
  it('only rewrites flowcharts', () => {
    expect(tidyLine('sequenceDiagram\n  A[x (y)]', 2)).toBeUndefined();
  });
  it('draws every diagram in the demo', async () => {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'lens-d-')), 'inventory-service');
    makeFixture(dir);
    const stages = (await loadSnapshot(dir)).intent!.stages;
    const all = stages.flatMap((s) => s.artifacts.flatMap((a) => a.diagrams ?? []));
    expect(all.map((d) => d.title).sort()).toEqual(['Placing an order', 'Target state', 'The system today']);
    for (const d of all) expect((await drawDiagram(render, d.source)).error).toBeUndefined();
    rmSync(path.dirname(dir), { recursive: true, force: true });
  });
});

describe('style attributes', () => {
  it('are set aside before parsing, without touching label text', () => {
    expect(unstyled(`<svg style="max-width: 10px;"><g data-x=">" style='fill:red'><text>set style="x" here</text></g></svg>`)).toBe(
      `<svg data-css="max-width: 10px;"><g data-x=">" data-css='fill:red'><text>set style="x" here</text></g></svg>`,
    );
  });
  it('leaves none behind in a real drawing', async () => {
    const { svg } = await drawDiagram(render, 'flowchart LR\n  A --> B\n  style B fill:#ffee88');
    expect(svg).toMatch(/\sstyle=/);
    expect(unstyled(svg!)).not.toMatch(/<[^>]*\sstyle=/);
  });
});

describe('what changed since the room last saw it', () => {
  const view = (status: string, source: string) => ({ stages: [{ status, artifacts: [{ path: '/a.md', diagrams: [{ title: 'T', line: 1, source }] }] }] }) as unknown as IntentView;
  const run = () => {
    const memory = new DiagramMemory();
    return (status: string, source: string) => {
      const v = view(status, source);
      memory.apply(v);
      return v.stages[0].artifacts[0].diagrams![0].previous;
    };
  };
  it('ignores drafts, then keeps the version that stopped for people', () => {
    const see = run();
    expect(see('active', 'draft 1')).toBeUndefined();
    expect(see('active', 'draft 2')).toBeUndefined();
    expect(see('awaiting', 'first')).toBeUndefined();
    // While it is being reworked, and after, the comparison is with what was reviewed.
    expect(see('revising', 'half done')).toBe('first');
    expect(see('awaiting', 'second')).toBe('first');
    expect(see('done', 'second')).toBe('first');
    expect(see('revising', 'second again')).toBe('second');
  });
  it('remembers across a reload of VS Code, until the change is a day old', () => {
    const first = new DiagramMemory();
    const HOUR = 3_600_000;
    first.apply(view('awaiting', 'first'), 0);
    first.apply(view('awaiting', 'second'), HOUR);
    const saved = JSON.parse(JSON.stringify(first.save()));
    const after = (now: number, source = 'second') => {
      const v = view('awaiting', source);
      new DiagramMemory(saved).apply(v, now);
      return v.stages[0].artifacts[0].diagrams![0].previous;
    };
    expect(after(2 * HOUR)).toBe('first');
    expect(after(30 * HOUR)).toBeUndefined();
    // What people last saw is kept for longer, so a later change is still noticed.
    expect(after(30 * HOUR, 'third')).toBe('second');
  });
  it('starts afresh from anything unreadable', () => {
    for (const junk of [undefined, null, 'x', [1], { a: 1 }]) expect(() => new DiagramMemory(junk).apply(view('awaiting', 'x'), 0)).not.toThrow();
  });
  it('matches boxes by name, whatever their spacing', () => {
    expect(onlyIn([{ id: 'o', label: 'Order Service' }, { id: 'r', label: 'Reporting' }], [{ id: 'x', label: 'order-service' }])).toEqual([{ id: 'r', label: 'Reporting' }]);
    expect(['e:Orders>Stock', 'm:U>L#2', 'rel:u->s', 'e:[*]start>Draft', 'n:A'].map(ends)).toEqual([['Orders', 'Stock'], ['U', 'L'], ['u', 's'], ['[*]start', 'Draft'], undefined]);
  });
});

describe('time axis', () => {
  const h = 3_600_000;
  it('leaves out a quiet night and keeps both days readable', () => {
    const s = timeScale([{ from: 0, to: h }, { from: 16 * h, to: 17 * h }]);
    expect(s.blocks).toHaveLength(2);
    expect(s.gaps).toEqual([{ x: expect.any(Number), ms: 15 * h }]);
    expect(s.x(0)).toBe(0);
    expect(s.x(17 * h)).toBeCloseTo(1);
    expect(s.x(h)).toBeGreaterThan(0.4);
    expect(s.x(8 * h)).toBeLessThanOrEqual(s.x(16 * h));
    expect(s.ticks.every((t) => t.x >= 0 && t.x <= 1)).toBe(true);
  });
  it('keeps a short pause on the axis, and copes with nothing', () => {
    expect(timeScale([{ from: 0, to: h }, { from: h + 60_000, to: 2 * h }]).gaps).toEqual([]);
    expect(timeScale([]).x(5)).toBe(0);
  });
});

describe('decisions', () => {
  const item = (o: Partial<FeedItem>) => ({ at: 0, kind: 'decision', title: 'Which?', ...o }) as FeedItem;
  it('shows what was turned down only when the answer matches an option', () => {
    expect(notChosen(item({ detail: 'B', options: ['A', 'B', 'C'] }))).toEqual(['A', 'C']);
    expect(notChosen(item({ detail: 'a bit of both', options: ['A', 'B'] }))).toEqual([]);
    expect(notChosen(item({ detail: 'B' }))).toEqual([]);
  });
  it('leaves housekeeping out of what people decided', () => {
    expect(isDecision(item({ routine: true }))).toBe(false);
    expect(isDecision(item({ kind: 'review' }))).toBe(false);
    expect(isDecision(item({}))).toBe(true);
  });
});

it('leaves the middle of an overnight wait off the axis, so the work can still be seen', () => {
  const MIN = 60_000;
  const segments = [
    { kind: 'work' as const, from: 0, to: 20 * MIN, open: false },
    { kind: 'wait' as const, from: 20 * MIN, to: 2900 * MIN, open: false },
    { kind: 'work' as const, from: 2900 * MIN, to: 2920 * MIN, open: false },
    { kind: 'idle' as const, from: 2920 * MIN, to: 9000 * MIN, open: true },
  ];
  const scale = timeScale(axisSpans(segments));
  expect(scale.gaps).toHaveLength(1);
  expect(scale.x(20 * MIN)).toBeGreaterThan(0.25);
  expect(scale.x(2900 * MIN)).toBeGreaterThan(scale.x(20 * MIN));
  // A wait short enough to matter stays whole.
  expect(axisSpans([{ kind: 'wait', from: 0, to: 40 * MIN, open: false }])).toHaveLength(1);
});
