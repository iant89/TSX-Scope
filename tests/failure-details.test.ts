import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

test('failure events carry expected and received values for assertion helpers', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tsx-scope-details-')); try {
    mkdirSync(path.join(root, 'tests'));
    const api = pathToFileURL(path.resolve('dist/index.js')).href;
    writeFileSync(path.join(root, 'tests', 'a.test.mjs'), `import { test, assertMatches, assertNotMatches, assertMatchObject, assertContains, assertCloseTo, assertHasProperty, spyFunction, assertCallCount, assertNotCalled } from ${JSON.stringify(api)};
test('matches', () => assertMatches({ a: 1 }, { a: 2 }));
test('not matches', () => assertNotMatches(3, 3));
test('object', () => assertMatchObject({ a: 1 }, { a: 2 }));
test('contains', () => assertContains(['x'], 'y'));
test('close', () => assertCloseTo(1, 2));
test('property', () => assertHasProperty({ a: 1 }, 'b'));
test('count', () => { const spy = spyFunction(() => 1); spy(); assertCallCount(spy, 2); });
test('not called', () => { const spy = spyFunction(() => 1); spy(); assertNotCalled(spy); });
`);
    const result = spawnSync(process.execPath, [path.resolve('dist/cli.js'), 'serial', '--root', root, '--json'], { encoding: 'utf8', timeout: 60000 });
    assert.equal(result.status, 1, result.stderr);
    const errors = Object.fromEntries(JSON.parse(result.stdout).events.filter((e: any) => e.type === 'test-fail').map((e: any) => [e.test, e.error]));
    const expected: Record<string, [string, string]> = {
      'matches': ['{ a: 2 }', '{ a: 1 }'],
      'not matches': ['{ not: 3 }', '3'],
      'object': ['{ a: 2 }', '{ a: 1 }'],
      'contains': ["'y'", "[ 'x' ]"],
      'close': ['2', '1'],
      'property': ["'property b'", "[ 'a' ]"],
      'count': ['2', '1'],
      'not called': ['0', '1'],
    };
    assert.deepEqual(Object.keys(errors).sort(), Object.keys(expected).sort());
    for (const [name, [want, got]] of Object.entries(expected)) {
      assert.equal(errors[name].expected, want, `${name} expected`);
      assert.equal(errors[name].received, got, `${name} received`);
      assert.ok(errors[name].message, `${name} message`);
    }
    assert.equal(errors['matches'].message, 'Values do not match');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
