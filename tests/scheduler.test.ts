import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { schedule } from '../src/runner/scheduler.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
test('bounded scheduling keeps result order despite completion order', async () => {
  const jobs = Array.from({ length: 3 }, () => deferred<number>()); const started: number[] = [];
  const result = schedule(3, 2, false, i => { started.push(i); return jobs[i].promise; }, () => false);
  assert.deepEqual(started, [0, 1]); jobs[1].resolve(1); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, [0, 1, 2]); jobs[2].resolve(2); jobs[0].resolve(0);
  assert.deepEqual(await result, { results: [0, 1, 2], interrupted: false });
});
test('fail-fast stops new tasks and waits for active tasks', async () => {
  const jobs = Array.from({ length: 3 }, () => deferred<boolean>()); const started: number[] = [];
  const result = schedule(3, 2, true, i => { started.push(i); return jobs[i].promise; }, x => x);
  jobs[1].resolve(true); await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(started, [0, 1]);
  jobs[0].resolve(false); assert.deepEqual(await result, { results: [false, true, undefined], interrupted: true });
});
test('CLI retains suite order and marks suites not started on fail-fast', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tsx-scope-scheduler-'));
  try {
    mkdirSync(path.join(root, 'tests'));
    const api = pathToFileURL(path.resolve('dist/index.js')).href;
    writeFileSync(path.join(root, 'tests', 'a.test.mjs'), `import { test } from ${JSON.stringify(api)}; test('a', async () => { await new Promise(r => setTimeout(r, 100)); });`);
    writeFileSync(path.join(root, 'tests', 'b.test.mjs'), `import { test } from ${JSON.stringify(api)}; test('b', () => {});`);
    writeFileSync(path.join(root, 'tests', 'c.test.mjs'), `import { test } from ${JSON.stringify(api)}; test('c', () => {});`);
    const cli = path.resolve('dist/cli.js');
    const data = JSON.parse(execFileSync(process.execPath, [cli, 'run', '--all', '--root', root, '--json', '--max-workers', '2'], { encoding: 'utf8' }));
    assert.deepEqual(data.events.filter((e: any) => e.type === 'test-pass').map((e: any) => e.test), ['a', 'b', 'c']);
    assert.equal(data.configuration.maxWorkers, 2);
    writeFileSync(path.join(root, 'tests', 'a.test.mjs'), `import { test } from ${JSON.stringify(api)}; test('a', () => { throw Error('failure'); });`);
    const result = spawnSync(process.execPath, [cli, 'serial', '--root', root, '--json', '--fail-fast'], { encoding: 'utf8' });
    assert.equal(result.status, 1); const stopped = JSON.parse(result.stdout);
    assert.equal(stopped.result.interrupted, true); assert.equal(stopped.summary.suitesStarted, 1); assert.equal(stopped.summary.suitesNotStarted, 2);
    assert.deepEqual(stopped.events.filter((e: any) => e.type === 'suite-skipped').map((e: any) => e.suite), ['tests/b.test.mjs', 'tests/c.test.mjs']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('invalid worker counts fail with usage error', () => {
  const cli = path.resolve('dist/cli.js');
  for (const args of [['run','--all','--max-workers','0'], ['serial','--max-workers','2'], ['serial','--max-workers','1.5']]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 64); assert.match(result.stderr, /max-workers/);
  }
});
