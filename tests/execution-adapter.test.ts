import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const api = pathToFileURL(path.resolve('dist/index.js')).href;
const cli = path.resolve('dist/cli.js');
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'scope-adapter-'));
  mkdirSync(path.join(root, 'tests'));
  writeFileSync(path.join(root, 'tsx-scope.config.json'), JSON.stringify({execution:{aliases:{'foreign-runner':'bridge.mjs'}}}));
  writeFileSync(path.join(root, 'bridge.mjs'), `import * as scope from ${JSON.stringify(api)};
    export const test=scope.test, group=scope.group, beforeEach=scope.beforeEach;
    export function finish() { return Promise.resolve(); }`);
  return root;
}
function run(root:string) { const result=spawnSync(process.execPath,[cli,'serial','--root',root,'--json'],{encoding:'utf8',timeout:10000}); return {status:result.status,data:JSON.parse(result.stdout),stderr:result.stderr}; }
test('trusted alias defers module-scope finish and keeps registration verification', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; test('one',()=>{}); finish();`);
    const result=run(root); assert.equal(result.status,0,result.stderr);
    assert.equal(result.data.summary.passed,1);
    assert.equal(result.data.events.find((e:any)=>e.type==='registration-verification').verified,true);
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('adapter cannot hide direct premature finish or registration mutation', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from ${JSON.stringify(api)}; test('one',()=>{}); try { finish(); } catch {}`);
    let result=run(root); assert.equal(result.status,1); assert.equal(result.data.summary.passed,0);
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; test('one',()=>test('late',()=>{})); finish();`);
    result=run(root); assert.equal(result.status,1); assert.equal(result.data.events.find((e:any)=>e.type==='registration-verification').verified,false);
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('runtime metadata validation precedes adapted execution', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; export const suite={name:'a',group:'unit',desc:'A',covers:['src/**']}; test('one',()=>{}); finish(); suite.name='changed';`);
    mkdirSync(path.join(root,'src')); writeFileSync(path.join(root,'src','a.ts'),'');
    writeFileSync(path.join(root,'full-suite.json'),JSON.stringify({suites:['tests/a.test.mjs']}));
    writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({tests:{fullSuite:'full-suite.json'},execution:{aliases:{'foreign-runner':'bridge.mjs'}}}));
    const result=run(root); assert.equal(result.status,3,result.stderr); assert.equal(result.data.summary.passed,0);
    assert.ok(result.data.events.some((e:any)=>e.type==='catalog-runtime-error'));
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('adapter timeout is incomplete and cannot start a later test', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; test('hang',()=>new Promise(()=>{})); test('later',()=>{}); finish();`);
    const result=spawnSync(process.execPath,[cli,'serial','--root',root,'--timeout','700','--json'],{encoding:'utf8',timeout:10000});
    assert.equal(result.status,1,result.stderr); const data=JSON.parse(result.stdout);
    assert.ok(data.events.some((e:any)=>e.type==='timeout'));
    assert.ok(!data.events.some((e:any)=>e.type==='test-start' && e.test==='later'));
    assert.equal(data.result.incomplete,true);
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('adapted suites execute in separate processes', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; test('sets global',()=>{globalThis.marker=true}); finish();`);
    writeFileSync(path.join(root,'tests','b.test.mjs'),`import {test,finish} from 'foreign-runner'; test('fresh global',()=>{if(globalThis.marker) throw Error('leaked')}); finish();`);
    const result=run(root); assert.equal(result.status,0,result.stderr); assert.equal(result.data.summary.passed,2);
    assert.equal(result.data.events.filter((e:any)=>e.type==='registration-verification' && e.verified).length,2);
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('execution alias targets must be files inside root without symlinks', async () => {
  const {symlinkSync}=await import('node:fs');
  for (const target of ['missing.mjs','../outside.mjs','linked.mjs']) {
    const root=fixture(); try {
      if (target==='linked.mjs') symlinkSync(path.join(root,'bridge.mjs'),path.join(root,target));
      writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({execution:{aliases:{'foreign-runner':target}}}));
      const result=spawnSync(process.execPath,[cli,'serial','--root',root,'--json'],{encoding:'utf8'});
      assert.equal(result.status,2,result.stderr);
      assert.match(result.stderr,/execution alias/);
    } finally {rmSync(root,{recursive:true,force:true});}
  }
});
