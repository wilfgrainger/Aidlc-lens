import { build } from 'esbuild';
const common = { bundle: true, minify: true, sourcemap: false, logLevel: 'info' };
await build({ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', platform: 'node', format: 'cjs', target: 'node18', external: ['vscode'], loader: { '.json': 'json' } });
await build({ ...common, entryPoints: ['src/ui/main.ts'], outfile: 'dist/ui.js', platform: 'browser', format: 'iife', target: 'es2020' });
await build({ ...common, entryPoints: ['src/ui/style.css'], outfile: 'dist/ui.css', loader: { '.css': 'css' } });
