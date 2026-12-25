/** Regenerates src/demo.json and src/demo-files.json from the fixture. Run with: bun scripts/make-demo.ts */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { loadSnapshot } from '../src/core/scan';
import { DEMO_NOW, makeFixture } from './fixture';

const dir = path.join(mkdtempSync(path.join(tmpdir(), 'aidlc-lens-')), 'inventory-service');
makeFixture(dir);
const snap = await loadSnapshot(dir, { now: DEMO_NOW });
// Give the files believable ages instead of "written a second ago".
for (const st of snap.intent?.stages ?? []) for (const a of st.artifacts) a.mtime = st.completedAt ?? st.waitingSince ?? DEMO_NOW - 15 * 60_000;
for (const a of snap.intent?.looseArtifacts ?? []) a.mtime = DEMO_NOW - 100 * 60_000;
// Show what "changed since you last saw it" looks like: an earlier draft that had no separate reporting service.
const target = snap.intent?.stages.flatMap((s) => s.artifacts).find((a) => a.name === 'components.md')?.diagrams?.[0];
if (target)
  target.previous = `flowchart LR
  App[Warehouse app] --> Stock[Stock service]
  Portal[Supplier portal] --> Orders[Orders service]
  Reports[Report scripts] -->|read directly| OrdersDB
  subgraph platform [Inventory platform]
    Stock -->|reserves| Orders
    Stock --> StockDB[(Stock database)]
    Orders --> OrdersDB[(Orders database)]
  end`;
const json = JSON.stringify({ ...snap, demo: true }).split(dir).join('/demo/inventory-service');
writeFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../src/demo.json'), json);
// The text of each output, so the preview pane works in the demo too.
const files = [...(snap.intent?.stages ?? []).flatMap((s) => s.artifacts), ...(snap.intent?.looseArtifacts ?? [])];
const texts = Object.fromEntries(files.map((a) => [a.path.split(dir).join('/demo/inventory-service'), readFileSync(a.path, 'utf8')]));
writeFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../src/demo-files.json'), JSON.stringify(texts));
rmSync(path.dirname(dir), { recursive: true, force: true });
console.log(`demo.json: ${json.length} bytes, intent=${snap.intent?.dirName}, stages=${snap.intent?.stages.length}`);
