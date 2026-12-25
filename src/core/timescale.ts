import type { Segment } from './types';

/* A time axis that leaves out long stretches when nothing was happening, such as overnight. */

export interface Block {
  from: number;
  to: number;
  /** Position on the axis, from 0 to 1. */
  x0: number;
  x1: number;
}
export interface TimeScale {
  blocks: Block[];
  gaps: { x: number; ms: number }[];
  ticks: { at: number; x: number }[];
  x(t: number): number;
}

const MIN = 60_000;
/** A wait longer than this has its middle left off the axis; `EDGE` is kept at each end. */
const LONG_WAIT = 60 * MIN;
const EDGE = 10 * MIN;

/** The stretches worth giving room to: all the AI's work, and the start and end of each wait. */
export function axisSpans(segments: Segment[]): { from: number; to: number }[] {
  return segments.flatMap((g) => {
    if (g.kind === 'idle') return [];
    if (g.kind === 'wait' && g.to - g.from > LONG_WAIT) return [{ from: g.from, to: g.from + EDGE }, { from: g.to - EDGE, to: g.to }];
    return [{ from: g.from, to: g.to }];
  });
}
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10_080, 20_160, 43_200].map((m) => m * MIN);
/** Width given to each stretch that is left out. */
const GAP = 0.035;

/** `offset` is minutes to add to UTC, so ticks fall on round local times. */
export function timeScale(spans: { from: number; to: number }[], offset = 0): TimeScale {
  const sorted = spans.filter((s) => s.to > s.from).sort((a, b) => a.from - b.from);
  if (!sorted.length) return { blocks: [], gaps: [], ticks: [], x: () => 0 };
  const merged: { from: number; to: number }[] = [];
  for (const s of sorted) {
    const last = merged[merged.length - 1];
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else merged.push({ ...s });
  }
  const busy = merged.reduce((n, m) => n + m.to - m.from, 0);
  // Short pauses stay on the axis as they are; only a pause that would squash the rest is left out.
  const limit = Math.max(5 * MIN, busy * 0.12);
  const parts: { from: number; to: number }[] = [];
  for (const m of merged) {
    const last = parts[parts.length - 1];
    if (last && m.from - last.to <= limit) last.to = m.to;
    else parts.push({ ...m });
  }
  const shown = parts.reduce((n, p) => n + p.to - p.from, 0);
  const gapWidth = Math.min(GAP, 0.3 / Math.max(1, parts.length - 1));
  const room = 1 - gapWidth * (parts.length - 1);
  let x = 0;
  const blocks = parts.map((p) => {
    const x0 = x;
    const x1 = x0 + ((p.to - p.from) / shown) * room;
    x = x1 + gapWidth;
    return { ...p, x0, x1 };
  });
  const gaps = blocks.slice(1).map((b, i) => ({ x: (blocks[i].x1 + b.x0) / 2, ms: b.from - blocks[i].to }));
  const at = (t: number) => {
    const b = blocks.find((k) => t <= k.to) ?? blocks[blocks.length - 1];
    return Math.min(b.x1, Math.max(b.x0, b.x0 + ((t - b.from) / (b.to - b.from)) * (b.x1 - b.x0)));
  };
  const step = STEPS.find((s) => shown / s <= 8) ?? STEPS[STEPS.length - 1];
  const ticks: TimeScale['ticks'] = [];
  const shift = offset * MIN;
  for (const b of blocks) {
    for (let t = Math.ceil((b.from + shift) / step) * step - shift; t <= b.to; t += step) {
      const px = at(t);
      if (px <= 0.96 && (!ticks.length || px - ticks[ticks.length - 1].x > 0.06)) ticks.push({ at: t, x: px });
    }
  }
  return { blocks, gaps, ticks, x: at };
}
