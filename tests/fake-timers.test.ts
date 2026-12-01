import { test as nodeTest } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { useFakeTimers, useRealTimers, advanceTimersByTime, runAllTimers, clearAllTimers, getTimerCount, stubGlobal, unstubAllGlobals } from '../src/index.js';

nodeTest('runs timeouts and intervals deterministically, forwards arguments and clears handles', () => {
  const descriptors = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  useFakeTimers();
  try {
    const calls: string[] = [];
    const interval = setInterval((x: string) => { calls.push(x); if (calls.filter(x => x === 'interval').length === 2) clearInterval(interval); }, 5, 'interval');
    setTimeout(() => calls.push('same time'), 5);
    const cancelled = setTimeout(() => calls.push('cancelled'), 7);
    clearTimeout(cancelled);
    setTimeout(() => { calls.push('outer'); setTimeout(() => calls.push('inner'), 2); }, 8);
    advanceTimersByTime(7);
    assert.deepEqual(calls, ['interval', 'same time']);
    advanceTimersByTime(3);
    assert.deepEqual(calls, ['interval', 'same time', 'outer', 'interval', 'inner']);
    assert.equal(getTimerCount(), 0);
  } finally { useRealTimers(); }
  assert.deepEqual(['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].map(name => Object.getOwnPropertyDescriptor(globalThis, name)), descriptors);
});

nodeTest('refresh, runAll, clearAll and validation', () => {
  useFakeTimers();
  try {
    const calls: number[] = [];
    const timer = setTimeout(() => calls.push(1), 10);
    advanceTimersByTime(5); timer.refresh(); advanceTimersByTime(5); assert.deepEqual(calls, []);
    runAllTimers(); assert.deepEqual(calls, [1]);
    setTimeout(() => calls.push(2), 1); clearAllTimers(); assert.equal(getTimerCount(), 0);
    assert.throws(() => advanceTimersByTime(-1), RangeError);
    assert.throws(() => useFakeTimers(), /already active/);
  } finally { useRealTimers(); }
  assert.throws(() => getTimerCount(), /not active/);
});

nodeTest('rejects fake timers on top of a timer global stub', () => {
  const original = globalThis.setTimeout;
  stubGlobal('setTimeout', () => {});
  try { assert.throws(() => useFakeTimers(), /stubbed timer globals/); }
  finally { unstubAllGlobals(); }
  assert.equal(globalThis.setTimeout, original);
});

nodeTest('runner restores fake timers after failures and uses real hook timeouts', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tsx-scope-timer-'));
  try {
    mkdirSync(path.join(root, 'tests'));
    const api = new URL('../dist/index.js', import.meta.url).href;
    writeFileSync(path.join(root, 'tests', 'timers.test.mjs'), `
      import { test, afterAll, useFakeTimers } from ${JSON.stringify(api)};
      const original = setTimeout;
      test('failure', () => { useFakeTimers(); throw new Error('expected failure'); });
      test('restored', () => { if (setTimeout !== original) throw new Error('timer leaked'); });
      afterAll(async () => { useFakeTimers(); await new Promise(() => {}); }, 40);
    `);
    const result = spawnSync(process.execPath, ['dist/cli.js', 'serial', '--root', root, '--timeout', '1000', '--json'], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 1);
    const events = JSON.parse(result.stdout).events;
    assert.ok(events.some((e: any) => e.type === 'test-pass' && e.test === 'restored'));
    assert.ok(events.some((e: any) => e.type === 'hook-fail' && /Timed out after 40ms/.test(e.error?.message))); 
  } finally { rmSync(root, { recursive: true, force: true }); }
});
