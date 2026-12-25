import type { Segment } from './types';

/**
 * Working out when nothing was happening.
 *
 * AI-DLC records something every few seconds while the AI works, and marks the end of a session. It does not
 * record a crash, a closed laptop or a chat that was simply left, so a long silence is treated as "not working".
 */

/** Silence longer than this is not counted as AI work. */
export const QUIET_MS = 30 * 60_000;

export interface Sign {
  at: number;
  /** The AI session closed at this moment, so nothing after it is work until the next sign. */
  ended?: boolean;
}
export interface Spell {
  from: number;
  to: number;
  ended: boolean;
}

/** Stretches with no sign of activity, up to `until`. Signs must be in time order. */
export function quietSpells(signs: Sign[], until: number): Spell[] {
  const out: Spell[] = [];
  signs.forEach((s, i) => {
    const to = signs[i + 1]?.at ?? until;
    if (to > s.at && (s.ended || to - s.at > QUIET_MS)) out.push({ from: s.at, to, ended: !!s.ended });
  });
  return out;
}

/** Cuts the quiet spells out of stretches of AI work. Waiting on a person is still waiting, however quiet it is. */
export function withoutQuiet(segments: Segment[], spells: Spell[]): Segment[] {
  return segments.flatMap((g) => {
    if (g.kind !== 'work') return [g];
    const parts: Segment[] = [];
    let at = g.from;
    const add = (kind: Segment['kind'], to: number) => {
      if (to > at) parts.push({ kind, from: at, to, open: false });
      at = Math.max(at, to);
    };
    for (const s of spells) {
      if (s.to <= g.from || s.from >= g.to) continue;
      add('work', s.from);
      add('idle', Math.min(s.to, g.to));
    }
    add('work', g.to);
    if (!parts.length) return [g];
    parts[parts.length - 1].open = g.open;
    return parts;
  });
}
