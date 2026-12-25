import { runTests } from '@vscode/test-electron';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeFixture } from '../../.tmp/fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.join(mkdtempSync(path.join(tmpdir(), 'aidlc-lens-e2e-')), 'inventory-service');
makeFixture(project);
await runTests({
  version: process.env.VSC_VERSION,
  extensionDevelopmentPath: path.join(here, '../..'),
  extensionTestsPath: path.join(here, 'suite.cjs'),
  launchArgs: [project, '--disable-extensions', '--no-sandbox', '--disable-gpu', '--disable-workspace-trust', '--user-data-dir', path.join(path.dirname(project), 'user')],
});
