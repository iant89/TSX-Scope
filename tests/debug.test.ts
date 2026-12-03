import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EventBus } from '../src/events/event-bus.js';

const cli = path.resolve('dist/cli.js');
const api = pathToFileURL(path.resolve('dist/index.js')).href;

function project(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'tsx-scope-debug-'));
  mkdirSync(path.join(root, 'tests')); mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'tests', 'a.test.mjs'), `import { test } from ${JSON.stringify(api)}; export const suite = { name: 'a', group: 'g', desc: 'A', covers: ['src/**'] }; test('ok', () => {});`);
  writeFileSync(path.join(root, 'tsx-scope.config.json'), JSON.stringify({ tests: { roots: ['tests'] } }));
  return root;
}
function run(root: string, ...extra: string[]) {
  return spawnSync(process.execPath, [cli, 'run', '--all', '--root', root, '--no-save-log', ...extra], { encoding: 'utf8', timeout: 120000 });
}

test('debug events are DEBUG level and other events keep their levels', () => {
  const bus = new EventBus('abc', () => new Date('2026-01-01T00:00:00Z'));
  bus.emit({ type: 'debug', message: 'x' }); bus.emit({ type: 'test-pass' }); bus.emit({ type: 'warning' });
  assert.deepEqual(bus.events.map(e => e.level), ['DEBUG', 'SUCCESS', 'WARNING']);
});

test('debug events are recorded in JSON without changing the report shape', () => {
  const root = project(); try {
    const result = run(root, '--json'); assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    const debug = data.events.filter((e: any) => e.level === 'DEBUG').map((e: any) => e.message);
    assert.ok(debug.some((m: string) => m.startsWith('Root: ')), JSON.stringify(debug));
    assert.ok(debug.some((m: string) => m.startsWith('Configuration file: ')));
    assert.ok(debug.some((m: string) => m.startsWith('Timeouts: test 20000 ms, suite 20000 ms; workers: ')));
    assert.ok(debug.includes('TypeScript configuration: discovered'));
    assert.ok(!Object.keys(data).includes('debug'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the terminal DEBUG section appears only with --debug, before REPORT and RESULT', () => {
  const root = project(); try {
    const plain = run(root); assert.equal(plain.status, 0, plain.stderr);
    assert.ok(!plain.stdout.includes('\nDEBUG\n'), 'default output must not contain a DEBUG section');
    assert.ok(!plain.stdout.includes('Root: '));
    const debug = run(root, '--debug'); assert.equal(debug.status, 0, debug.stderr);
    const at = (text: string) => debug.stdout.indexOf(text);
    assert.ok(at('\nDEBUG\n') > at('\nRESULTS\n'), 'DEBUG follows RESULTS');
    assert.ok(at('\nRESULT\n') > at('\nDEBUG\n'), 'RESULT stays last');
    assert.match(debug.stdout, /\[INFO\] Root: /);
    assert.match(debug.stdout, /\[INFO\] Timeouts: test 20000 ms, suite 20000 ms; workers: /);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('--debug keeps JSON output free of terminal sections', () => {
  const root = project(); try {
    const result = run(root, '--json', '--debug'); assert.equal(result.status, 0, result.stderr);
    assert.doesNotThrow(() => JSON.parse(result.stdout));
    assert.ok(!result.stdout.includes('DEBUG\n----'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
