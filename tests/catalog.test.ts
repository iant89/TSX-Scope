import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { validateCatalog } from '../src/catalog/validator.js';

function fixture() { const root = mkdtempSync(path.join(tmpdir(), 'scope-catalog-')); mkdirSync(path.join(root, 'tests')); mkdirSync(path.join(root, 'src')); writeFileSync(path.join(root, 'src', 'foo.ts'), ''); return root; }
function suite(name: string, cover = 'src/**') { return `export const suite = { name: ${JSON.stringify(name)}, group: 'core', desc: 'Core tests', covers: [${JSON.stringify(cover)}] } as const;`; }

test('checks static metadata and full suite without executing test files', async () => {
  const root = fixture(); try {
    writeFileSync(path.join(root, 'tests', 'a.test.ts'), `/**\n * @suite core.a\n * @group core\n * @desc Core tests\n * @covers src/**\n */\n${suite('core.a')}\nthrow new Error('must not execute');`);
    writeFileSync(path.join(root, 'tests', 'b.test.ts'), suite('core.b', 'src/foo.ts'));
    writeFileSync(path.join(root, 'full-suite.json'), JSON.stringify({ suites: ['tests/a.test.ts', 'tests/b.test.ts'] }));
    const catalog = await validateCatalog(root, ['tests/a.test.ts', 'tests/b.test.ts'], 'full-suite.json');
    assert.deepEqual(catalog.diagnostics, []); assert.equal(catalog.suites.length, 2); assert.equal(catalog.complete, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('detects parse errors, invalid metadata, duplicate names and registration errors', async () => {
  const root = fixture(); try {
    writeFileSync(path.join(root, 'tests', 'a.test.ts'), `/**\n * @suite wrong\n */\n${suite('same', 'missing/**')}`);
    writeFileSync(path.join(root, 'tests', 'b.test.ts'), suite('same', '../escape/**'));
    writeFileSync(path.join(root, 'tests', 'c.test.ts'), 'export const suite = getSuite();');
    writeFileSync(path.join(root, 'tests', 'd.test.ts'), 'export const suite = {');
    writeFileSync(path.join(root, 'full-suite.json'), JSON.stringify({ suites: ['tests/a.test.ts', 'tests/a.test.ts', 'tests/missing.test.ts', '../bad'] }));
    const catalog = await validateCatalog(root, ['tests/a.test.ts','tests/b.test.ts','tests/c.test.ts','tests/d.test.ts'], 'full-suite.json');
    const codes = new Set(catalog.diagnostics.map(d => d.code));
    for (const code of ['HEADER_MANIFEST_MISMATCH','INVALID_COVERAGE','DUPLICATE_SUITE','MISSING_MANIFEST','PARSE_ERROR','DUPLICATE_FULL_SUITE_PATH','UNKNOWN_FULL_SUITE_PATH','INVALID_FULL_SUITE_PATH','ORPHANED_SUITE']) assert.ok(codes.has(code), code);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('check returns catalog errors or incomplete verification, with structured diagnostics', () => {
  const root = fixture(); try {
    const marker = path.join(root, 'executed');
    writeFileSync(path.join(root, 'tests', 'a.test.ts'), `${suite('core.a')}\nrequire('fs').writeFileSync(${JSON.stringify(marker)}, 'bad');`);
    writeFileSync(path.join(root, 'tsx-scope.config.json'), JSON.stringify({ tests: { fullSuite: 'full-suite.json' } }));
    writeFileSync(path.join(root, 'full-suite.json'), JSON.stringify({ suites: [] }));
    const cli = path.resolve('dist/cli.js');
    let r = spawnSync(process.execPath, [cli, 'check', '--root', root, '--json'], { encoding: 'utf8' });
    assert.equal(r.status, 3, r.stderr); let report = JSON.parse(r.stdout); assert.ok(report.catalog.diagnostics.some((d: any) => d.code === 'ORPHANED_SUITE')); assert.equal(report.result.success, false); assert.equal(existsSync(marker), false);
    writeFileSync(path.join(root, 'full-suite.json'), JSON.stringify({ suites: ['tests/a.test.ts'] }));
    r = spawnSync(process.execPath, [cli, 'check', '--root', root, '--json'], { encoding: 'utf8' });
    assert.equal(r.status, 5, r.stderr); report = JSON.parse(r.stdout); assert.deepEqual(report.catalog.diagnostics, []); assert.equal(report.result.incomplete, true);
    r = spawnSync(process.execPath, [cli, 'check', '--root', root, '--files', 'tests/a.test.ts'], { encoding: 'utf8' }); assert.equal(r.status, 64);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('catalog rejects symlinked and outside suite and manifest paths', async () => {
  const {symlinkSync} = await import('node:fs');
  const root=fixture(), outside=fixture(); try {
    writeFileSync(path.join(outside,'tests','outside.test.ts'),suite('outside'));
    writeFileSync(path.join(outside,'full-suite.json'),JSON.stringify({suites:['tests/inside.test.ts']}));
    writeFileSync(path.join(root,'tests','inside.test.ts'),suite('inside'));
    symlinkSync(path.join(outside,'tests','outside.test.ts'),path.join(root,'tests','link.test.ts'));
    symlinkSync(path.join(outside,'full-suite.json'),path.join(root,'full-suite.json'));
    let result=await validateCatalog(root,['tests/link.test.ts'],'full-suite.json');
    assert.ok(result.diagnostics.some(d=>d.code==='INVALID_SUITE_PATH')); assert.ok(result.diagnostics.some(d=>d.code==='INVALID_FULL_SUITE'));
    result=await validateCatalog(root,['../outside.test.ts']); assert.ok(result.diagnostics.some(d=>d.code==='INVALID_SUITE_PATH'));
    result=await validateCatalog(root,['tests/inside.test.ts'],path.relative(root,path.join(outside,'full-suite.json')));
    assert.ok(result.diagnostics.some(d=>d.code==='INVALID_FULL_SUITE'));
  } finally {rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});

test('optional full-suite count is validated against manifest entries', async () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.ts'),suite('core.a'));
    const manifest=path.join(root,'full-suite.json');
    writeFileSync(manifest,JSON.stringify({suites:['tests/a.test.ts'],suiteCount:1}));
    let result=await validateCatalog(root,['tests/a.test.ts'],'full-suite.json');
    assert.deepEqual(result.diagnostics,[]); assert.equal(result.expectedSuiteCount,1); assert.equal(result.complete,false);
    for (const count of [0,-1,1.5,'1',null]) {
      writeFileSync(manifest,JSON.stringify({suites:['tests/a.test.ts'],suiteCount:count}));
      result=await validateCatalog(root,['tests/a.test.ts'],'full-suite.json'); assert.ok(result.diagnostics.some(d=>d.code==='INVALID_FULL_SUITE_COUNT'),String(count));
    }
    writeFileSync(manifest,JSON.stringify({suites:['tests/a.test.ts'],suiteCount:2}));
    result=await validateCatalog(root,['tests/a.test.ts'],'full-suite.json'); assert.ok(result.diagnostics.some(d=>d.code==='FULL_SUITE_COUNT_MISMATCH'));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('accepts a single namespace:name suite identifier and normalizes escaped header globs', async () => {
  const root = fixture(); try {
    const namespaced = `/**\n * @suite core:time\n * @group unit\n * @covers src/**\\/*.ts\n * @desc Clock behavior\n */\nexport const suite = { name: 'core:time', group: 'unit', desc: 'Clock behavior', covers: ['src/**/*.ts'] };`;
    writeFileSync(path.join(root, 'tests', 'time.test.ts'), namespaced);
    const valid = await validateCatalog(root, ['tests/time.test.ts']);
    assert.deepEqual(valid.diagnostics.filter(d => d.code !== 'MISSING_FULL_SUITE'), []);

    for (const name of ['core:time:extra', ':time', 'core:', 'has space', 'white space:name']) {
      writeFileSync(path.join(root, 'tests', 'bad.test.ts'), `export const suite = { name: ${JSON.stringify(name)}, group: 'unit', desc: 'x', covers: ['src/**'] };`);
      const invalid = await validateCatalog(root, ['tests/bad.test.ts']);
      assert.ok(invalid.diagnostics.some(d => d.code === 'INVALID_NAME'), name);
    }

    writeFileSync(path.join(root, 'tests', 'mismatch.test.ts'), `/**\n * @covers src/other/**\n */\nexport const suite = { name: 'core:time', group: 'unit', desc: 'x', covers: ['src/**'] };`);
    const mismatch = await validateCatalog(root, ['tests/mismatch.test.ts']);
    assert.ok(mismatch.diagnostics.some(d => d.code === 'HEADER_MANIFEST_MISMATCH'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
