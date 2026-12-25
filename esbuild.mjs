import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
const common = { bundle: true, minify: true, sourcemap: false, logLevel: 'info' };
await build({ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', platform: 'node', format: 'cjs', target: 'node18', external: ['vscode'], loader: { '.json': 'json' } });
await build({ ...common, entryPoints: ['src/ui/main.ts'], outfile: 'dist/ui.js', platform: 'browser', format: 'iife', target: 'es2020' });
// Mermaid is large, so it is its own file, loaded only when there is a diagram to draw.
const { metafile } = await build({ ...common, metafile: true, entryPoints: ['src/ui/mermaid-entry.ts'], outfile: 'dist/mermaid.js', platform: 'browser', format: 'iife', target: 'es2022', legalComments: 'none' });
const packages = [...new Set(Object.keys(metafile.inputs).map((f) => /^node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(f)?.[1]).filter(Boolean))].sort();
const notices = packages.map((name) => {
  const dir = `node_modules/${name}`;
  const { version, license } = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8'));
  const texts = readdirSync(dir).filter((f) => /^(licen[cs]e|third_party_notices)/i.test(f)).map((f) => readFileSync(`${dir}/${f}`, 'utf8').trim());
  if (!texts.length) throw new Error(`${name} has no licence file to ship`);
  return { head: `${name} ${version} (${license})`, text: texts.join('\n\n') };
});
// Packages that share the same text are listed together.
const byText = new Map();
for (const n of notices) byText.set(n.text, [...(byText.get(n.text) ?? []), n.head]);
writeFileSync('dist/THIRD-PARTY-NOTICES.txt', `AI-DLC Lens includes the software listed here.\n\n${[...byText].map(([text, heads]) => `${heads.join('\n')}\n\n${text}`).join(`\n\n${'='.repeat(80)}\n\n`)}\n`);
await build({ ...common, entryPoints: ['src/ui/style.css'], outfile: 'dist/ui.css', loader: { '.css': 'css' } });
