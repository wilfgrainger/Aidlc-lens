import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { expect, it } from 'vitest';
import { makeFixture } from '../scripts/fixture';
import { loadSnapshot } from '../src/core/scan';
import { parseUsage } from '../src/core/usage';

const t = (input: number, output: number, cacheCreate5m: number, cacheRead: number, usd = 0) => ({ tokens: { input, output, cacheCreate5m, cacheCreate1h: 0, cacheRead }, usd });
const flow = (usd: number) => ({
  totals: t(148, 47_598, 175_721, 4_000_000, usd),
  byStage: { 'intent-capture': { totals: t(100, 27_999, 96_533, 3_000_000, usd) }, 'domain-design': { totals: t(48, 19_599, 79_188, 1_000_000) } },
  byModel: { 'model-a': t(148, 47_598, 175_721, 4_000_000, usd) },
  byAgent: { main: t(118, 29_267, 0, 1_000_000), 'aidlc-product-lead-agent': t(30, 18_331, 175_721, 3_000_000) },
});
const ledger = (usd: number) => ({ schemaVersion: 3, ...flow(999), workflows: { 'intent:u-1': flow(usd), 'intent:u-2': flow(5) } });

it('reads one intent out of the ledger, keeping new text apart from re-read text', () => {
  const u = parseUsage(ledger(2.31), 'u-1')!;
  // Cached text is the same words sent again. Adding it to the rest would make the total meaningless.
  expect(u.total).toEqual({ read: 175_869, reread: 4_000_000, wrote: 47_598, usd: 2.31 });
  expect(u.stages['intent-capture']).toMatchObject({ wrote: 27_999, usd: 2.31 });
  expect(u.agents.map((a) => [a.name, a.wrote])).toEqual([['Main AI', 29_267], ['Product Lead', 18_331]]);
  expect(u.unpriced).toEqual([]);
});

it('gives no cost, not zero, when AI-DLC has no price for the model', () => {
  const u = parseUsage(ledger(0), 'u-1')!;
  expect(u.total.usd).toBeUndefined();
  expect(u.unpriced).toEqual(['model-a']);
});

it('shows nothing rather than another intent\'s figures', () => {
  expect(parseUsage(ledger(1), 'u-9')).toBeUndefined();
  for (const bad of [undefined, null, [], {}, { workflows: 3 }, { workflows: { 'intent:u-1': { totals: { tokens: 'x' } } } }]) expect(parseUsage(bad, 'u-1')).toBeUndefined();
});

it('finds the ledger in a project', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'aidlc-lens-usage-'));
  makeFixture(root);
  const dir = path.join(root, 'aidlc/.aidlc-engine/sessions');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'usage-ledger.json'), JSON.stringify({ workflows: { 'intent:5d0c1f6e-0f5b-4a0e-9a53-6b1c2f7a9e01': flow(2.31) } }));
  expect((await loadSnapshot(root)).intent!.usage?.total.usd).toBe(2.31);
  rmSync(root, { recursive: true, force: true });
});
