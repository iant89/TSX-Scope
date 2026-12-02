import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyzeImpact } from '../src/analysis/impact.js';

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'scope-impact-')); mkdirSync(path.join(root,'tests')); mkdirSync(path.join(root,'src'));
  writeFileSync(path.join(root,'tsconfig.json'), JSON.stringify({compilerOptions:{baseUrl:'.',paths:{'@app/*':['src/*']}}}));
  writeFileSync(path.join(root,'tests','a.test.ts'), `export const suite = {name:'a',group:'core',desc:'A',covers:['src/covered.ts', 'src/glob/**']};\nimport { x } from '@app/middle';\nexport { x };`);
  writeFileSync(path.join(root,'tests','b.test.ts'), `export const suite = {name:'b',group:'core',desc:'B',covers:['src/**']};\nconst name = 'whatever'; import(name); require('./missing');`);
  writeFileSync(path.join(root,'src','middle.ts'), `export {x} from './leaf';`);
  writeFileSync(path.join(root,'src','leaf.ts'), 'export const x = 1;');
  writeFileSync(path.join(root,'src','covered.ts'), '');
  mkdirSync(path.join(root,'src','glob')); writeFileSync(path.join(root,'src','glob','x.ts'),'');
  return root;
}

test('collects direct, coverage, alias and transitive evidence while retaining full fallback', async () => {
  const root=fixture(); try {
    const result=await analyzeImpact(root,['tests/a.test.ts','tests/b.test.ts'],[
      {status:'M',path:'src/leaf.ts'}, {status:'M',path:'src/covered.ts'}, {status:'R',path:'src/glob/x.ts',oldPath:'src/old.ts'}, {status:'M',path:'tests/a.test.ts'}
    ]);
    assert.equal(result.selection.length,2); assert.ok(result.selection.every(s=>s.selected && s.fallback && s.analysisCompleteness === 0));
    const first=result.selection[0]; assert.equal(first.impactConfidence,100); assert.equal(first.confidenceLevel,'HIGH');
    assert.ok(first.evidence.some(e=>e.kind==='SUITE_CHANGED'));
    assert.ok(first.evidence.some(e=>e.kind==='EXACT_COVERAGE_MATCH' && e.path==='src/covered.ts'));
    assert.ok(first.evidence.some(e=>e.kind==='GLOB_COVERAGE_MATCH' && e.path==='src/glob/x.ts'));
    assert.deepEqual(first.evidence.find(e=>e.path==='src/leaf.ts')?.dependencyPath,['tests/a.test.ts','src/middle.ts','src/leaf.ts']);
    assert.ok(result.analysis.edges.some(e=>e.specifier==='@app/middle' && e.to==='src/middle.ts'));
    for (const code of ['DYNAMIC_IMPORT','UNRESOLVED_IMPORT','DELETED_DEPENDENCY','INCOMPLETE_GRAPH']) assert.ok(result.analysis.uncertainties.some(u=>u.code===code),code);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('tracks static imports, requires, test dependencies and graph cycles', async () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.ts'), `export const suite = {name:'a',group:'core',desc:'A',covers:['src/**']};\nimport('./helper.test'); require('../src/middle'); import other = require('../src/leaf');`);
    writeFileSync(path.join(root,'tests','helper.test.ts'), `import './a.test';`);
    const result=await analyzeImpact(root,['tests/a.test.ts'],[{status:'M',path:'tests/helper.test.ts'}]);
    assert.ok(result.selection[0].evidence.some(e=>e.kind==='DIRECT_TEST_IMPORT' && e.score===100));
    assert.ok(result.analysis.edges.some(e=>e.specifier==='../src/leaf' && e.decision==='resolved'));
    assert.ok(result.analysis.filesAnalyzed <= 4);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('affected JSON reports evidence but never narrows fallback selection', () => {
  const root=fixture(); try {
    execFileSync('git',['init','-q',root]); execFileSync('git',['-C',root,'config','user.email','test@example.com']); execFileSync('git',['-C',root,'config','user.name','Test']); execFileSync('git',['-C',root,'add','.']); execFileSync('git',['-C',root,'commit','-qm','base']);
    writeFileSync(path.join(root,'src','leaf.ts'),'export const x = 2;');
    const cli=path.resolve('dist/cli.js'); const r=spawnSync(process.execPath,[cli,'affected','--root',root,'--print','--audit','--json'],{encoding:'utf8'});
    assert.equal(r.status,5,r.stderr); const data=JSON.parse(r.stdout); assert.equal(data.selection.length,2); assert.ok(data.selection.every((s:any)=>s.fallback)); assert.ok(data.selection[0].evidence.some((e:any)=>e.path==='src/leaf.ts')); assert.equal(data.confidence.analysisCompleteness,0); assert.ok(data.selection[0].graphObservations.filesRead > 0); assert.ok(data.analysis.graphObservations.filesRead > 0); assert.equal(data.analysis.narrowingAudit.comparison.observation,'not-run');
    const human=spawnSync(process.execPath,[cli,'affected','--root',root,'--print','--audit'],{encoding:'utf8'}); assert.equal(human.status,5,human.stderr); assert.match(human.stdout,/PRODUCTION_DEPENDENCY/); assert.match(human.stdout,/INCOMPLETE_GRAPH/); assert.match(human.stdout,/Graph observed:/); assert.match(human.stdout,/Narrowing gate: AUDIT ONLY/);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('changed tests importing registered suites produce direct and transitive evidence', async () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','external.test.ts'),"import './a.test';");
    writeFileSync(path.join(root,'tests','indirect.spec.ts'),"import './bridge';");
    writeFileSync(path.join(root,'tests','bridge.ts'),"import './a.test';");
    const result=await analyzeImpact(root,['tests/a.test.ts','tests/b.test.ts'],[{status:'M',path:'tests/external.test.ts'},{status:'M',path:'tests/indirect.spec.ts'}]);
    const first=result.selection[0];
    assert.deepEqual(first.evidence.find(e=>e.path==='tests/external.test.ts'),{kind:'DIRECT_TEST_IMPORT',score:100,path:'tests/external.test.ts',dependencyPath:['tests/external.test.ts','tests/a.test.ts']});
    assert.deepEqual(first.evidence.find(e=>e.path==='tests/indirect.spec.ts'),{kind:'TRANSITIVE_TEST_IMPORT',score:95,path:'tests/indirect.spec.ts',dependencyPath:['tests/indirect.spec.ts','tests/bridge.ts','tests/a.test.ts']});
    assert.ok(first.reasons.includes('TEST_IMPORT')); assert.ok(result.selection.every(s=>s.fallback)); assert.equal(result.analysis.completeness,0);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('deleted changed tests importing suites remain uncertain without failing analysis', async () => {
  const root=fixture(); try {
    const result=await analyzeImpact(root,['tests/a.test.ts'],[{status:'D',path:'tests/gone.test.ts'}]);
    assert.ok(result.analysis.uncertainties.some(u=>u.code==='MISSING_SOURCE' && u.path==='tests/gone.test.ts'));
    assert.ok(result.analysis.uncertainties.some(u=>u.code==='DELETED_DEPENDENCY')); assert.equal(result.selection[0].fallback,true);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('graph observations distinguish shared traversal, file gaps and builtins without claiming completeness', async () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','b.test.ts'),"export const suite={name:'b',group:'core',desc:'B',covers:['src/**']}; import '../src/middle'; import 'node:fs'; import 'node:test'; import './missing'; const name='x'; import(name);");
    const result=await analyzeImpact(root,['tests/a.test.ts','tests/b.test.ts'],[]);
    const a=result.selection[0].graphObservations!, b=result.selection[1].graphObservations!, global=result.analysis.graphObservations;
    assert.equal(a.filesVisited,3); assert.equal(b.filesVisited,3); assert.equal(global.filesVisited,4); assert.equal(global.filesRead,4);
    assert.equal(b.edgeDecisions.builtin,2); assert.equal(b.edgeDecisions.unresolved,1); assert.equal(a.edgeDecisions.unresolved,undefined);
    assert.ok(b.fileIssues.some(u=>u.code==='DYNAMIC_IMPORT')); assert.ok(b.fileIssues.some(u=>u.code==='UNRESOLVED_IMPORT'));
    assert.ok(!a.fileIssues.some(u=>u.code==='DYNAMIC_IMPORT')); assert.equal(result.analysis.completeness,0); assert.ok(result.selection.every(s=>s.fallback));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('missing source is counted as visited but unread and is visible in graph observations', async () => {
  const root=fixture(); try {
    const result=await analyzeImpact(root,['tests/missing.test.ts'],[]);
    const observations=result.selection[0].graphObservations!;
    assert.equal(observations.filesVisited,1); assert.equal(observations.filesRead,0);
    assert.ok(observations.fileIssues.some(u=>u.code==='MISSING_SOURCE')); assert.equal(result.analysis.completeness,0);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('unknown node-prefixed specifiers are unresolved rather than treated as builtins', async () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.ts'),"export const suite={name:'a',group:'core',desc:'A',covers:['src/**']}; import 'node:not-a-module';");
    const result=await analyzeImpact(root,['tests/a.test.ts'],[]);
    assert.ok(result.analysis.uncertainties.some(u=>u.code==='UNRESOLVED_IMPORT' && u.message.includes('node:not-a-module')));
    assert.equal(result.selection[0].graphObservations!.edgeDecisions.unresolved,1);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('audit reports common filesystem and environment inputs without exposing values', async () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.ts'),`export const suite={name:'a',group:'core',desc:'A',covers:['src/**']}; import {readFileSync as load} from 'node:fs'; import * as fs from 'fs'; const {statSync: inspect}=require('fs'); const fsp=require('fs/promises'); load('x'); fs.promises.readFile('x'); inspect('x'); fsp.readFile('x'); process.env.SECRET; process['env'].OTHER; import.meta.env.MODE;`);
    const result=await analyzeImpact(root,['tests/a.test.ts'],[{status:'M',path:'src/leaf.ts'}]);
    for (const code of ['RUNTIME_RESOURCE','ENVIRONMENT_DEPENDENCY']) {
      assert.equal(result.analysis.uncertainties.filter(u=>u.code===code).length,1);
      assert.ok(result.selection[0].graphObservations!.fileIssues.some(u=>u.code===code));
    }
    assert.equal(result.analysis.narrowingAudit.criteria.find(c=>c.id==='observed-runtime-inputs')?.status,'blocked');
    assert.ok(!JSON.stringify(result.analysis.uncertainties).includes('SECRET')); assert.equal(result.analysis.completeness,0); assert.equal(result.selection[0].fallback,true);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('unrelated readFile method and filesystem write alone do not create resource-read observations', async () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.ts'),`export const suite={name:'a',group:'core',desc:'A',covers:['src/**']}; import {writeFileSync} from 'fs'; const other={readFile(){}}; other.readFile(); writeFileSync('x','y');`);
    const result=await analyzeImpact(root,['tests/a.test.ts'],[]);
    assert.ok(!result.analysis.uncertainties.some(u=>u.code==='RUNTIME_RESOURCE')); assert.equal(result.analysis.narrowingAudit.criteria.find(c=>c.id==='dependency-closure')?.status,'unverified');
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('unmodeled loaders, dynamic code and subprocess dependencies block audit checks', async () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.ts'),`export const suite={name:'a',group:'core',desc:'A',covers:['src/**']}; import {spawnSync} from 'node:child_process'; const workers = require('worker_threads'); require.resolve('../src/leaf'); require.context('./'); import.meta.glob('./*.ts'); import.meta.resolve('./x'); module.require('./x'); eval('1'); new Function('return 1');`);
    const result=await analyzeImpact(root,['tests/a.test.ts'],[]);
    for (const code of ['UNMODELED_LOADER','DYNAMIC_CODE','SUBPROCESS_DEPENDENCY']) {
      assert.equal(result.analysis.uncertainties.filter(u=>u.code===code).length,1,code);
      assert.ok(result.selection[0].graphObservations!.fileIssues.some(u=>u.code===code));
    }
    const criterion=result.analysis.narrowingAudit.criteria.find(c=>c.id==='observed-execution-model')!;
    assert.equal(criterion.status,'blocked'); assert.deepEqual(criterion.details,['DYNAMIC_CODE','SUBPROCESS_DEPENDENCY','UNMODELED_LOADER']);
    assert.equal(result.analysis.narrowingAudit.eligible,false); assert.equal(result.analysis.completeness,0);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('node module loaders, global workers and process context are reported as uncertainty', async () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.ts'),`export const suite={name:'a',group:'core',desc:'A',covers:['src/**']}; import {createRequire as makeRequire} from 'node:module'; const custom=makeRequire(import.meta.url); custom('./unknown'); new globalThis.Worker('worker.js'); process.cwd(); process.argv; process.platform;`);
    const result=await analyzeImpact(root,['tests/a.test.ts'],[]);
    for (const code of ['UNMODELED_LOADER','SUBPROCESS_DEPENDENCY','RUNTIME_CONTEXT']) {
      assert.equal(result.analysis.uncertainties.filter(u=>u.code===code).length,1,code);
      assert.ok(result.selection[0].graphObservations!.fileIssues.some(u=>u.code===code));
    }
    assert.equal(result.analysis.narrowingAudit.criteria.find(c=>c.id==='observed-execution-model')?.status,'blocked');
    assert.equal(result.analysis.narrowingAudit.criteria.find(c=>c.id==='observed-runtime-inputs')?.status,'blocked');
    assert.equal(result.analysis.narrowingAudit.eligible,false);
  } finally {rmSync(root,{recursive:true,force:true});}
});
