// Runs inside a real VS Code window, with the fixture project open.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for: ${what}`);
}
function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}
const fingerprint = (dir) => listFiles(dir).filter((f) => !f.includes(`${path.sep}.vscode${path.sep}`)).map((f) => `${f}:${fs.statSync(f).size}:${fs.statSync(f).mtimeMs}`).sort().join('\n');

exports.run = async () => {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const before = fingerprint(root);
  const ext = vscode.extensions.getExtension('aidlc-lens.aidlc-lens');
  assert.ok(ext, 'extension is installed');
  const api = await ext.activate();
  const log = (m) => console.log(`  ok  ${m}`);

  const all = await vscode.commands.getCommands(true);
  for (const c of ext.packageJSON.contributes.commands) assert.ok(all.includes(c.command), `command registered: ${c.command}`);
  log(`${ext.packageJSON.contributes.commands.length} commands registered`);

  await until(() => api.snapshot().state === 'ready', 'the project to load');
  let it = api.snapshot().intent;
  assert.strictEqual(it.dirName, '261222-target-architecture');
  assert.strictEqual(it.currentStage, 'domain-design');
  assert.deepStrictEqual(it.attention.map((a) => a.kind), ['approval', 'questions']);
  log('loads the active intent and sees the approval that is waiting');

  await vscode.commands.executeCommand('workbench.view.extension.aidlcLens');
  await vscode.commands.executeCommand('aidlcLens.openDashboard');
  await until(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'AI-DLC: Target Architecture')), 'the dashboard tab');
  log('opens the dashboard');

  await vscode.commands.executeCommand('aidlcLens.openWaiting');
  await until(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => /components\.md/.test(t.label))), 'the waiting output to open');
  log('opens the output that is waiting for approval');

  const waiting = it.attention[0].path;
  assert.match((await api.preview(waiting)).text, /Stock service/);
  const outside = path.join(path.dirname(root), 'outside.md');
  fs.writeFileSync(outside, 'secret');
  assert.deepStrictEqual(Object.keys(await api.preview(outside)), ['error'], 'a file outside the workspace is refused');
  assert.ok((await api.preview(path.join(root, '..', 'outside.md'))).error);
  assert.ok((await api.preview(path.join(root, 'missing.md'))).error);
  fs.rmSync(outside);
  log('previews an output, and refuses files outside the workspace');

  const hits = await api.search('EVENT bus');
  assert.deepStrictEqual(hits.map((h) => path.basename(h.path)), ['decisions.md', 'domain-design-questions.md']);
  assert.match(hits[0].matches[0].text, /event bus/);
  assert.deepStrictEqual(await api.search('x'), []);
  log('searches the text of the documents');

  assert.strictEqual(it.usage.total.wrote, 172000);
  assert.strictEqual(it.quiet, undefined);
  log('reads token use');

  await vscode.commands.executeCommand('aidlcLens.copyDecisions');
  assert.match(await vscode.env.clipboard.readText(), /# Decision log: Target Architecture[\s\S]*Scope Definition sent back/);
  log('copies the decision log');

  await vscode.commands.executeCommand('aidlcLens.viewIntent', '261220-reporting-poc');
  await until(() => api.snapshot().intent.dirName === '261220-reporting-poc', 'the other intent to show');
  assert.strictEqual(api.snapshot().browsing, true);
  await vscode.commands.executeCommand('aidlcLens.viewIntent', '261222-target-architecture');
  await until(() => api.snapshot().intent.dirName === '261222-target-architecture', 'the active intent to show again');
  log('browses another intent and comes back');

  // Up to here the extension has done everything a user can do with it. Nothing on disk may have changed.
  assert.strictEqual(fingerprint(root), before, 'the workspace is byte-for-byte untouched');
  log('left every file in the workspace untouched');

  // Act as the framework reworking a diagram: Lens keeps the version people last saw, to compare against.
  const components = () => api.snapshot().intent.stages.find((s) => s.slug === 'domain-design').artifacts.find((a) => a.name === 'components.md');
  assert.deepStrictEqual(components().diagrams.map((d) => d.title), ['Target state', 'Placing an order']);
  assert.strictEqual(components().diagrams[0].previous, undefined);
  const doc = fs.readFileSync(components().path, 'utf8');
  fs.writeFileSync(components().path, doc.replace('Orders -->|order events| Reporting[Reporting service]', 'Orders -->|order events| Bus[Event bus]'));
  await until(() => components().diagrams[0].previous !== undefined, 'the changed diagram to be noticed');
  assert.match(components().diagrams[0].previous, /Reporting service/);
  assert.match(components().diagrams[0].source, /Event bus/);
  log('reads diagrams, and keeps the earlier version when one changes');

  // Now act as the framework: approve the gate by editing the state file, and expect a live update.
  const statePath = it.statePath;
  const text = fs.readFileSync(statePath, 'utf8');
  fs.writeFileSync(statePath, text.replace('- [?] domain-design', '- [x] domain-design').replace('- [ ] units-generation', '- [-] units-generation').replace('**Current Stage**: domain-design', '**Current Stage**: units-generation'));
  await until(() => api.snapshot().intent.currentStage === 'units-generation', 'a live update after the state file changed');
  it = api.snapshot().intent;
  assert.strictEqual(it.stages.find((s) => s.slug === 'domain-design').status, 'done');
  assert.ok(!it.attention.some((a) => a.kind === 'approval'));
  log('updates by itself when the framework changes the state file');

  // A file that git ignores (the audit of a brand-new intent folder) must still be picked up.
  const fresh = path.join(root, 'aidlc/spaces/default/intents/261223-new-thing');
  fs.mkdirSync(fresh, { recursive: true });
  fs.writeFileSync(path.join(fresh, 'aidlc-state.md'), '# AI-DLC State Tracking\n');
  await until(() => api.snapshot().intents.some((i) => i.dirName === '261223-new-thing' && i.status === 'creating'), 'a newly created intent to appear');
  log('notices a brand-new intent');

  await vscode.commands.executeCommand('aidlcLens.showDemo');
  await until(() => api.snapshot().demo === true, 'demo mode');
  await vscode.commands.executeCommand('aidlcLens.exitDemo');
  await until(() => api.snapshot().demo === false, 'leaving demo mode');
  log('enters and leaves demo mode');
};
