import { type Box, drawDiagram, type Drawing, ends, onlyIn, unstyled } from '../core/diagrams';

/* Turns diagram text into clean SVG on the page, and runs the pan, zoom and tracing in the full-screen viewer. */

interface Library {
  render(id: string, source: string): Promise<{ svg: string; width: number; height: number }>;
}
export type Drawn = Omit<Drawing, 'svg'> & { el?: SVGSVGElement };

const tag = document.currentScript as HTMLScriptElement | null;
const drawn = new Map<string, Drawn>();
const waiting = new Set<string>();
const sources: string[] = [];
let library: Promise<Library> | undefined;
let ids = 0;

/** Loads the drawing library the first time a diagram is needed. It is large, so most sessions start without it. */
function load(): Promise<Library> {
  return (library ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    if (tag?.nonce) s.nonce = tag.nonce;
    s.src = document.body.dataset.mermaid ?? '';
    s.onload = () => resolve((window as unknown as { lensMermaid: Library }).lensMermaid);
    s.onerror = () => reject(new Error('The drawing library could not be loaded.'));
    document.head.append(s);
  }));
}

export const drawingOf = (source: string) => drawn.get(source);

/** Draws whatever is new, then calls back once so the page can show it. */
async function want(source: string, done: () => void) {
  if (waiting.has(source) || drawn.has(source)) return;
  waiting.add(source);
  try {
    const lib = await load();
    const { svg, ...rest } = await drawDiagram((text) => lib.render(`dia${++ids}`, text), source);
    const el = svg ? clean(svg) : undefined;
    if (drawn.size > 300) drawn.clear();
    drawn.set(source, el || rest.error ? { ...rest, el } : { ...rest, error: 'The drawing came back empty.' });
  } catch (err) {
    drawn.set(source, { tidied: [], error: err instanceof Error ? err.message : String(err) });
  }
  waiting.delete(source);
  if (!waiting.size) done();
}

/* ---------- making the drawing safe, and readable in any theme ---------- */

/** A colour or effect that points anywhere but inside the drawing itself. */
const OUTSIDE = /url\(\s*(?![\s'"]*#)/i;
const SHAPES = new Set(['svg', 'g', 'defs', 'marker', 'title', 'desc', 'path', 'rect', 'circle', 'ellipse', 'line', 'polygon', 'polyline', 'text', 'tspan', 'clipPath', 'linearGradient', 'radialGradient', 'stop', 'pattern', 'mask', 'use', 'symbol']);

/** Keeps plain shapes and drops everything else: scripts, links, pictures and embedded pages. */
function clean(svg: string): SVGSVGElement | undefined {
  const parsed = new DOMParser().parseFromString(unstyled(svg), 'image/svg+xml').documentElement;
  if (parsed.localName !== 'svg') return undefined;
  const copy = (from: Element): Node | undefined => {
    const kids = Array.from(from.childNodes).map((n) => (n.nodeType === 1 ? copy(n as Element) : n.nodeType === 3 ? document.createTextNode(n.textContent ?? '') : undefined)).filter((n): n is Node => !!n);
    if (from.localName === 'a') {
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.append(...kids);
      return g;
    }
    if (!SHAPES.has(from.localName)) return undefined;
    const to = document.createElementNS('http://www.w3.org/2000/svg', from.localName);
    for (const { name, value } of Array.from(from.attributes)) {
      if (/^on/i.test(name) || name === 'xmlns' || name === 'cursor' || name.startsWith('xmlns:')) continue;
      // Styles are filtered one declaration at a time when they are applied; anything else pointing outside goes.
      if (name === 'style' || (name !== 'data-css' && OUTSIDE.test(value))) continue;
      if (/href$/i.test(name)) {
        if (value.startsWith('#')) to.setAttribute('href', value);
        continue;
      }
      if (name === 'xml:space') to.setAttributeNS('http://www.w3.org/XML/1998/namespace', name, value);
      else if (!name.includes(':')) to.setAttribute(name, value);
    }
    to.append(...kids);
    return to;
  };
  const el = copy(parsed) as SVGSVGElement;
  el.removeAttribute('aria-roledescription');
  readableText(el);
  return el;
}

/** Labels normally take the theme's colour, which can vanish on a box whose author chose its fill. Pick black or white there. */
function readableText(svg: SVGSVGElement) {
  const probe = document.createElement('canvas').getContext('2d');
  svg.querySelectorAll('g.node, g.cluster, [data-ast^="element:"], [data-ast^="n:"]').forEach((box) => {
    const shape = Array.from(box.querySelectorAll('rect, path, circle, ellipse, polygon')).find((s) => !/^(none|transparent)?$/.test(s.getAttribute('fill') ?? ''));
    const fill = shape?.getAttribute('fill') ?? '';
    if (!probe || !fill || fill.includes('var(')) return;
    probe.fillStyle = '#000';
    probe.fillStyle = fill;
    const hex = /^#(..)(..)(..)$/.exec(String(probe.fillStyle));
    if (!hex) return;
    const [r, g, b] = hex.slice(1).map((h) => parseInt(h, 16) / 255).map((c) => (c <= 0.04 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    const ink = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? '#111' : '#fff';
    box.querySelectorAll('text').forEach((t) => {
      if (!t.getAttribute('fill') || t.getAttribute('fill')!.includes('var(')) t.setAttribute('fill', ink);
    });
  });
  // Coloured bands behind a sequence are set by the author too. Keep them as a tint so the text on top stays readable.
  svg.querySelectorAll('.rects rect').forEach((r) => !(r.getAttribute('fill') ?? '').includes('var(') && r.setAttribute('fill-opacity', '0.22'));
}

/* ---------- putting drawings on the page ---------- */

/** A placeholder for one drawing. `mount` fills it in once the page has been built. */
export function slot(source: string, cls = ''): string {
  let n = sources.indexOf(source);
  if (n < 0) n = sources.push(source) - 1;
  return `<span class="sheet ${cls}" data-draw="${n}"></span>`;
}

/** One declaration at a time through the DOM, which the page's security policy allows. */
function applyCss(el: SVGElement) {
  for (const decl of (el.dataset.css ?? '').split(';')) {
    const at = decl.indexOf(':');
    if (at < 1 || OUTSIDE.test(decl)) continue;
    const value = decl.slice(at + 1).trim();
    const bare = value.replace(/\s*!important$/, '');
    el.style.setProperty(decl.slice(0, at).trim(), bare, bare === value ? '' : 'important');
  }
}

export function mount(root: HTMLElement, redraw: () => void) {
  root.querySelectorAll<HTMLElement>('[data-draw]').forEach((at) => {
    const source = sources[Number(at.dataset.draw)];
    const d = drawn.get(source);
    if (!d) {
      at.classList.add('drawing');
      at.textContent = 'Drawing…';
      void want(source, redraw);
    } else if (d.el) {
      const el = d.el.cloneNode(true) as SVGSVGElement;
      for (const part of [el, ...Array.from(el.querySelectorAll<SVGElement>('[data-css]'))]) applyCss(part);
      // Never blown up past the size it was drawn at, unless the viewer or the presenter screen asks.
      if (el.viewBox.baseVal?.width) el.style.maxWidth = `${el.viewBox.baseVal.width}px`;
      at.replaceChildren(el);
    } else {
      at.classList.add('broken');
      at.textContent = `This diagram can't be drawn: ${d.error}`;
    }
  });
}

/* ---------- boxes and the lines between them ---------- */

const BOX = /^(?:n|p|element|service):(.+)$/;
const labelOf = (el: Element) => {
  const t = el.querySelector('text');
  const parts = t ? Array.from(t.querySelectorAll('tspan')).map((s) => s.textContent ?? '') : [];
  return (parts.length ? parts.join(' ') : (t?.textContent ?? '')).trim();
};

function read(svg: SVGSVGElement): { boxes: (Box & { el: Element })[]; links: { from: string; to: string; el: Element }[] } {
  const boxes: (Box & { el: Element })[] = [];
  const links: { from: string; to: string; el: Element }[] = [];
  svg.querySelectorAll('[data-ast]').forEach((el) => {
    const tag = el.getAttribute('data-ast')!;
    const box = BOX.exec(tag);
    if (box) {
      const label = labelOf(el);
      if (label && !boxes.some((b) => b.id === box[1])) boxes.push({ id: box[1], label, el });
      return;
    }
    const e = ends(tag);
    if (e) links.push({ from: e[0], to: e[1], el });
  });
  return { boxes, links };
}

export interface Changes {
  added: string[];
  gone: string[];
  linksAdded: number;
  linksGone: number;
}

/** What is different between two drawings, by name. Undefined until both have been drawn. */
export function changes(before: string, after: string): Changes | undefined {
  const [a, b] = [drawn.get(before)?.el, drawn.get(after)?.el];
  if (!a || !b) return undefined;
  const [x, y] = [read(a), read(b)];
  const pairs = (r: typeof x) => {
    const name = new Map(r.boxes.map((k) => [k.id, k.label.toLowerCase()]));
    return new Set(r.links.map((l) => `${name.get(l.from) ?? l.from}>${name.get(l.to) ?? l.to}`));
  };
  const [p, q] = [pairs(x), pairs(y)];
  return {
    added: onlyIn(y.boxes, x.boxes).map((k) => k.label),
    gone: onlyIn(x.boxes, y.boxes).map((k) => k.label),
    linksAdded: [...q].filter((k) => !p.has(k)).length,
    linksGone: [...p].filter((k) => !q.has(k)).length,
  };
}

/** Outlines the boxes that `other` does not have. */
function mark(svg: SVGSVGElement, other: string | undefined, cls: string) {
  const o = other ? drawn.get(other)?.el : undefined;
  if (!o) return;
  const mine = read(svg).boxes;
  const news = new Set(onlyIn(mine, read(o).boxes).map((b) => b.id));
  mine.forEach((b) => news.has(b.id) && b.el.classList.add(cls));
}

/* ---------- the full-screen viewer ---------- */

const view = { key: '', k: 1, x: 0, y: 0, fitted: true, picked: undefined as string | undefined };
const MIN = 0.1;
const MAX = 8;

const parts = (root: ParentNode) => {
  const canvas = root.querySelector<HTMLElement>('.canvas');
  const sheet = canvas?.querySelector<HTMLElement>('.sheet');
  const svg = sheet?.querySelector<SVGSVGElement>('svg');
  return canvas && sheet && svg ? { canvas, sheet, svg } : undefined;
};
const sizeOf = (svg: SVGSVGElement) => ({ w: svg.viewBox.baseVal.width || 300, h: svg.viewBox.baseVal.height || 200 });

function place(p: NonNullable<ReturnType<typeof parts>>) {
  const { w, h } = sizeOf(p.svg);
  if (view.fitted) {
    const [cw, ch] = [p.canvas.clientWidth, p.canvas.clientHeight];
    view.k = Math.min(MAX, Math.max(MIN, Math.min((cw - 64) / w, (ch - 64) / h, 2.6)));
    view.x = (cw - w * view.k) / 2;
    view.y = (ch - h * view.k) / 2;
  }
  p.svg.style.maxWidth = 'none';
  p.svg.style.width = `${w * view.k}px`;
  p.svg.style.height = `${h * view.k}px`;
  p.sheet.style.transform = `translate(${view.x}px, ${view.y}px)`;
  const pct = document.querySelector('[data-zoom]');
  if (pct) pct.textContent = `${Math.round(view.k * 100)}%`;
}

/** Shows the picked box and what it connects to, and dims the rest. */
function trace(root: ParentNode, svg: SVGSVGElement) {
  const { boxes, links } = read(svg);
  const said = root.querySelector('[data-said]');
  const me = boxes.find((b) => b.id === view.picked);
  svg.classList.toggle('tracing', !!me);
  svg.querySelectorAll('.lit').forEach((e) => e.classList.remove('lit'));
  boxes.forEach((b) => b.el.setAttribute('aria-pressed', String(b === me)));
  if (!me) {
    if (said) said.textContent = boxes.length && links.length ? 'Click a box to trace what it connects to.' : '';
    return;
  }
  const mine = links.filter((l) => l.from === me.id || l.to === me.id);
  const near = new Set([me.id, ...mine.flatMap((l) => [l.from, l.to])]);
  boxes.forEach((b) => near.has(b.id) && b.el.classList.add('lit'));
  const lines = new Set(mine.map((l) => l.el.getAttribute('data-id')));
  mine.forEach((l) => l.el.classList.add('lit'));
  // A line's label is a separate element that carries the same id.
  svg.querySelectorAll('.edgeLabel').forEach((e) => lines.has(e.getAttribute('data-id')) && e.classList.add('lit'));
  const names = (ids: string[]) => [...new Set(ids)].filter((i) => i !== me.id).map((i) => boxes.find((b) => b.id === i)?.label ?? i).join(', ');
  const [out, into] = [names(mine.filter((l) => l.from === me.id).map((l) => l.to)), names(mine.filter((l) => l.to === me.id).map((l) => l.from))];
  if (said) said.textContent = `${me.label}${out ? ` · goes to ${out}` : ''}${into ? ` · used by ${into}` : ''}${!out && !into ? ' · not connected to anything' : ''}`;
}

/** Puts the viewer back as it was after the page has been rebuilt. `key` changes when another diagram is shown. */
export function mountViewer(root: HTMLElement, key: string, other?: string, isBefore = false) {
  if (key !== view.key) Object.assign(view, { key, fitted: true, picked: undefined });
  const p = parts(root);
  if (!p) return;
  mark(p.svg, other, isBefore ? 'gone' : 'added');
  read(p.svg).boxes.forEach((b) => {
    b.el.setAttribute('tabindex', '0');
    b.el.setAttribute('role', 'button');
    b.el.setAttribute('aria-label', b.label);
    b.el.classList.add('pickable');
  });
  place(p);
  trace(root, p.svg);
}

export function zoom(root: HTMLElement, by: number | 'fit', at?: { x: number; y: number }) {
  const p = parts(root);
  if (!p) return;
  if (by === 'fit') view.fitted = true;
  else {
    const c = at ?? { x: p.canvas.clientWidth / 2, y: p.canvas.clientHeight / 2 };
    const k = Math.min(MAX, Math.max(MIN, view.k * by));
    view.x = c.x - ((c.x - view.x) * k) / view.k;
    view.y = c.y - ((c.y - view.y) * k) / view.k;
    view.k = k;
    view.fitted = false;
  }
  place(p);
}

function pick(root: HTMLElement, el: Element | null) {
  const p = parts(root);
  if (!p) return;
  let at = el?.closest('[data-ast]');
  while (at && !BOX.test(at.getAttribute('data-ast')!)) at = at.parentElement?.closest('[data-ast]');
  const id = at ? BOX.exec(at.getAttribute('data-ast')!)![1] : undefined;
  view.picked = id === view.picked ? undefined : id;
  trace(root, p.svg);
}

/** Mouse, touch and keyboard for the viewer. Attached once; the page underneath is rebuilt freely. */
export function listen(root: HTMLElement) {
  let drag: { x: number; y: number; moved: boolean; target: Element } | undefined;
  const inCanvas = (e: Event) => (e.target as Element).closest?.('.canvas');
  root.addEventListener(
    'wheel',
    (e) => {
      const canvas = inCanvas(e);
      if (!canvas) return;
      e.preventDefault();
      const box = canvas.getBoundingClientRect();
      const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      // A pinch arrives as a wheel event with Ctrl held, and in much smaller steps.
      zoom(root, Math.exp(-Math.max(-120, Math.min(120, step)) * (e.ctrlKey ? 0.01 : 0.0018)), { x: e.clientX - box.left, y: e.clientY - box.top });
    },
    { passive: false },
  );
  root.addEventListener('pointerdown', (e) => {
    if (e.button === 0 && inCanvas(e)) drag = { x: e.clientX, y: e.clientY, moved: false, target: e.target as Element };
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y];
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag = { ...drag, x: e.clientX, y: e.clientY, moved: true };
    view.x += dx;
    view.y += dy;
    view.fitted = false;
    const p = parts(root);
    if (p) {
      p.canvas.classList.add('dragging');
      place(p);
    }
  });
  const stop = (e: PointerEvent) => {
    if (drag && !drag.moved && e.type === 'pointerup') pick(root, drag.target);
    drag = undefined;
    root.querySelector('.canvas')?.classList.remove('dragging');
  };
  window.addEventListener('pointerup', stop);
  window.addEventListener('pointercancel', stop);
  root.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && (e.target as Element).classList?.contains('pickable')) {
      e.preventDefault();
      pick(root, e.target as Element);
    }
  });
  window.addEventListener('resize', () => {
    const p = parts(root);
    if (p) place(p);
  });
}
