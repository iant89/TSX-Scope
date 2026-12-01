import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const cli=path.resolve('dist/cli.js'), api=pathToFileURL(path.resolve('dist/index.js')).href;
function fixture() {
  const root=mkdtempSync(path.join(tmpdir(),'scope-full-')); mkdirSync(path.join(root,'tests')); mkdirSync(path.join(root,'src')); writeFileSync(path.join(root,'src','file.ts'),'');
  writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({tests:{fullSuite:'full-suite.json'}}));
  const suite=(name:string, body='')=>`import {test} from ${JSON.stringify(api)}; export const suite={name:'${name}',group:'unit',desc:'Test',covers:['src/**']}; test('${name}',()=>{${body}});`;
  writeFileSync(path.join(root,'tests','a.test.mjs'),suite('a')); writeFileSync(path.join(root,'tests','b.test.mjs'),suite('b'));
  writeFileSync(path.join(root,'full-suite.json'),JSON.stringify({suites:['tests/b.test.mjs','tests/a.test.mjs']}));
  return {root,suite};
}
function run(root:string,...args:string[]) { return spawnSync(process.execPath,[cli,...args,'--root',root,'--json'],{encoding:'utf8',timeout:10000}); }

test('configured full suite uses registered order and verifies process count', () => {
  const {root}=fixture(); try {
    const r=run(root,'run','--all','--max-workers','1'); assert.equal(r.status,0,r.stderr); const data=JSON.parse(r.stdout);
    assert.deepEqual(data.selection.map((s:any)=>s.suite),['tests/b.test.mjs','tests/a.test.mjs']);
    assert.deepEqual(data.events.filter((e:any)=>e.type==='test-pass').map((e:any)=>e.test),['b','a']);
    assert.deepEqual(data.summary.suiteVerification,{expected:2,completed:2,verified:true});
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('orphaned suite blocks all execution, even in a subset run', () => {
  const {root,suite}=fixture(); try {
    const marker=path.join(root,'ran'); writeFileSync(path.join(root,'tests','a.test.mjs'),suite('a',`require('fs').writeFileSync(${JSON.stringify(marker)},'yes')`));
    writeFileSync(path.join(root,'full-suite.json'),JSON.stringify({suites:['tests/a.test.mjs']}));
    for (const args of [['run','--all'],['serial','--files','tests/a.test.mjs']]) {
      const r=run(root,...args); assert.equal(r.status,3,r.stderr); const data=JSON.parse(r.stdout);
      assert.ok(data.catalog.diagnostics.some((d:any)=>d.code==='ORPHANED_SUITE')); assert.equal(data.summary.suitesStarted,0); assert.equal(data.result.incomplete,true); assert.equal(existsSync(marker),false);
    }
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('explicit files outside the manifest are rejected and reported', () => {
  const {root}=fixture(); try {
    writeFileSync(path.join(root,'other.mjs'),''); const r=run(root,'serial','--files','other.mjs'); assert.equal(r.status,3,r.stderr);
    const data=JSON.parse(r.stdout); assert.ok(data.catalog.diagnostics.some((d:any)=>d.code==='OUTSIDE_FULL_SUITE')); assert.equal(data.summary.suitesStarted,0);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('fail-fast and crashes leave full-suite process count unverified', () => {
  const {root,suite}=fixture(); try {
    writeFileSync(path.join(root,'tests','b.test.mjs'),suite('b',"throw new Error('failure')"));
    let r=run(root,'serial','--fail-fast'); assert.equal(r.status,1,r.stderr); let data=JSON.parse(r.stdout);
    assert.deepEqual(data.summary.suiteVerification,{expected:2,completed:1,verified:false}); assert.equal(data.result.incomplete,true);
    writeFileSync(path.join(root,'tests','b.test.mjs'),`${suite('b')}\nprocess.exit(2);`);
    r=run(root,'serial'); assert.equal(r.status,1,r.stderr); data=JSON.parse(r.stdout); assert.deepEqual(data.summary.suiteVerification,{expected:2,completed:1,verified:false});
  } finally { rmSync(root,{recursive:true,force:true}); }
});
