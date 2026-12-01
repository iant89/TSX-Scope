import { test as nodeTest } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { group, test, beforeAll, beforeEach, afterEach, afterAll, finish, reset, stubGlobal, assertMatches, objectContaining, arrayContaining, spyFunction, assertCallCount } from '../src/index.js';

nodeTest('nested lifecycle, failures, skips, and global restoration', async () => {
  reset(); const order: string[] = [];
  beforeAll(() => { order.push('root all'); }); beforeEach(() => { order.push('root before'); }); afterEach(() => { order.push('root after'); }); afterAll(() => { order.push('root done'); });
  group('nested', () => { beforeAll(() => { order.push('nested all'); }); beforeEach(() => { order.push('nested before'); }); afterEach(() => { order.push('nested after'); }); afterAll(() => { order.push('nested done'); }); test('one', () => { order.push('test'); stubGlobal('__scope_test', 1); throw new Error('oops'); }); });
  const events = await finish(); assert.equal(events.filter(e => e.type === 'test-fail').length, 1); assert.equal('__scope_test' in globalThis, false); assert.deepEqual(order, ['root all','nested all','root before','nested before','test','nested after','root after','nested done','root done']);
});
nodeTest('matchers and spies', () => { assertMatches({a:[1,2],b:3}, objectContaining({a:arrayContaining([2])})); const fn = spyFunction((x:number) => x*2); assert.equal(fn(2),4); assertCallCount(fn,1); assert.deepEqual(fn.calls[0].args,[2]); });
nodeTest('CLI executes isolated suite and emits clean JSON and escaped report', () => {
  const root = mkdtempSync(path.join(tmpdir(),'tsx-scope-')); try { mkdirSync(path.join(root,'tests')); const api = path.resolve('dist/index.js').replaceAll('\\','/'); writeFileSync(path.join(root,'tests','example.test.js'), `import { test } from ${JSON.stringify('file://'+api)}; test('</script><script>alert(1)</script>', () => {});`);
    const out = execFileSync(process.execPath,['dist/cli.js','run','--all','--root',root,'--json','--save-log'],{encoding:'utf8'}); const data=JSON.parse(out); assert.equal(data.summary.passed,1); const report=readFileSync(data.report,'utf8'); assert.ok(report.includes('id="tsx-scope-log-data"')); assert.ok(!report.includes('</script><script>alert(1)</script>')); assert.ok(report.includes('\\u003c/script\\u003e'));
  } finally { rmSync(root,{recursive:true,force:true}); }
});
nodeTest('hard timeout terminates a blocked suite', () => { const root=mkdtempSync(path.join(tmpdir(),'tsx-scope-')); try { mkdirSync(path.join(root,'tests')); writeFileSync(path.join(root,'tests','hang.test.js'),'while (true) {}'); const result=spawnSync(process.execPath,['dist/cli.js','serial','--root',root,'--timeout','300','--json'],{encoding:'utf8',timeout:5000}); assert.equal(result.status,1); assert.equal(JSON.parse(result.stdout).events.some((e:{type:string})=>e.type==='timeout'),true); } finally { rmSync(root,{recursive:true,force:true}); } });
nodeTest('affected safely falls back to all suites', () => { const root=mkdtempSync(path.join(tmpdir(),'tsx-scope-')); try { execFileSync('git',['init','-q',root]); mkdirSync(path.join(root,'tests')); writeFileSync(path.join(root,'tests','a.test.js'),''); writeFileSync(path.join(root,'other.txt'),'changed'); const result=spawnSync(process.execPath,['dist/cli.js','affected','--root',root,'--print','--json'],{encoding:'utf8'}); assert.equal(result.status,5); const data=JSON.parse(result.stdout); assert.equal(data.selection[0].fallback,true); assert.equal(data.confidence.analysisCompleteness,0); assert.ok(data.changes.some((c:{path:string})=>c.path==='other.txt')); } finally { rmSync(root,{recursive:true,force:true}); } });
