import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Declaration-level checks: the runtime suites cannot catch a missing or
// wrong-shaped public type, so tsc compiles fixtures against dist/index.d.ts.
function check(source: string) {
  const dir = mkdtempSync(path.join(tmpdir(), 'tsx-scope-types-'));
  try {
    const entry = path.join(dir, 'fixture.ts');
    writeFileSync(entry, source);
    writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', noEmit: true, skipLibCheck: true, types: [] },
    }));
    const result = spawnSync(path.resolve('node_modules/.bin/tsc'), ['-p', dir, '--pretty', 'false'], { encoding: 'utf8' });
    return { status: result.status, output: (result.stdout + result.stderr).replaceAll(dir + path.sep, '').replaceAll(dir + '/', '') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
test('public spy types are exported and describe callable spies with records', () => {
  const source = `import { spyOn, spyFunction, callRecorder, assertCallCount, assertCalled } from ${JSON.stringify(path.resolve('dist/index.js'))};
import type { SpyFunction, SpiedFunction, CallRecord } from ${JSON.stringify(path.resolve('dist/index.js'))};
const target = { add(a: number, b: number): number { return a + b; } };
const spied: SpiedFunction<(a: number, b: number) => number> = spyOn(target, 'add');
const total: number = spied(2, 3);
const restored: void = spied.restore();
const spy: SpyFunction<(x: number) => number> = spyFunction((x: number) => x * 2);
const doubled: number = spy(4);
const records: CallRecord[] = spy.calls;
const thrown: unknown = records[0]?.thrown;
const args: unknown[] = records[0]?.args ?? [];
assertCallCount(spied, 1); assertCalled(spy); assertCallCount(callRecorder(), 0);
export { total, restored, doubled, thrown, args };
`;
  const result = check(source);
  assert.equal(result.status, 0, result.output);
});

test('public spy types reject misuse instead of silently widening', () => {
  for (const body of [
    `const spy = spyOn({ m: (a: number) => a }, 'm'); spy.restore(); spy.noSuchMember;`,
    `const spy: SpyFunction<() => void> = spyFunction(() => {}); spy.calls.push({ args: 'not an array', timestamp: 1 });`,
    `const spy = spyOn({ m: (a: number) => a }, 'm'); spy('wrong argument type');`,
    `assertCallCount(callRecorder(), 'one');`,
    `const notSpied: SpiedFunction = spyFunction(() => {});`,
  ]) {
    const result = check(`import { spyOn, spyFunction, callRecorder, assertCallCount } from ${JSON.stringify(path.resolve('dist/index.js'))};
import type { SpyFunction } from ${JSON.stringify(path.resolve('dist/index.js'))};
${body}
`);
    assert.notEqual(result.status, 0, `expected a type error for: ${body}\n${result.output}`);
  }
});
