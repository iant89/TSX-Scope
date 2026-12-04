import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const cli = path.resolve('dist/cli.js');
const api = pathToFileURL(path.resolve('dist/index.js')).href;

function project(manifest?: string[]): string {
  const root = mkdtempSync(path.join(tmpdir(), 'tsx-scope-events-'));
  mkdirSync(path.join(root, 'tests'));
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'tests', 'a.test.mjs'), `import { test } from ${JSON.stringify(api)}; export const suite = { name: 'a', group: 'g', desc: 'A', covers: ['src/**'] }; test('ok', () => {});`);
  writeFileSync(path.join(root, 'tests', 'b.test.mjs'), `import { test } from ${JSON.stringify(api)}; export const suite = { name: 'b', group: 'g', desc: 'B', covers: ['src/**'] }; test('ok', () => {});`);
  if (manifest) writeFileSync(path.join(root, 'full-suite.json'), JSON.stringify({ suites: manifest }));
  writeFileSync(path.join(root, 'tsx-scope.config.json'), JSON.stringify({ tests: { roots: ['tests'], ...(manifest ? { fullSuite: 'full-suite.json' } : {}) } }));
  return root;
}
function runJson(root: string) {
  const result = spawnSync(process.execPath, [cli, 'run', '--all', '--root', root, '--json', '--no-save-log'], { encoding: 'utf8', timeout: 120000 });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}

test('every candidate suite is announced as suite-discovered after command-start and before its tests', () => {
  const root = project(['tests/a.test.mjs', 'tests/b.test.mjs']); try {
    const { events } = runJson(root);
    const discovered = events.filter((e: any) => e.type === 'suite-discovered');
    assert.deepEqual(discovered.map((e: any) => e.suite), ['tests/a.test.mjs', 'tests/b.test.mjs']);
    assert.ok(discovered.every((e: any) => e.message === 'Candidate suite from full-suite manifest'));
    const index = (type: string, suite?: string) => events.findIndex((e: any) => e.type === type && (suite === undefined || e.suite === suite));
    assert.equal(index('command-start'), 0);
    assert.ok(index('suite-discovered', 'tests/a.test.mjs') < index('test-start', 'tests/a.test.mjs'));
    assert.ok(index('suite-discovered', 'tests/b.test.mjs') < index('test-start', 'tests/b.test.mjs'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('suite-discovered names the discovery source when no manifest is configured', () => {
  const root = project(); try {
    const { events } = runJson(root);
    const discovered = events.filter((e: any) => e.type === 'suite-discovered');
    assert.equal(discovered.length, 2);
    assert.ok(discovered.every((e: any) => e.message === 'Candidate suite from directory discovery'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('each recorded warning is also emitted as a warning event, in the same order', () => {
  const root = project(); try {
    const data = runJson(root);
    assert.ok(data.warnings.length > 0, 'fixture should produce a warning');
    const emitted = data.events.filter((e: any) => e.type === 'warning');
    assert.deepEqual(emitted.map((e: any) => e.message), data.warnings);
    assert.ok(emitted.every((e: any) => e.level === 'WARNING'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
