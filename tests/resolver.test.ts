import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyzeImpact } from '../src/analysis/impact.js';

function fixture() {
  const root=mkdtempSync(path.join(tmpdir(),'scope-resolver-'));
  for (const dir of ['tests','src','configs','packages/shared/src','node_modules/@local']) mkdirSync(path.join(root,dir),{recursive:true});
  writeFileSync(path.join(root,'src','local.ts'),'export const local=1;');
  writeFileSync(path.join(root,'configs','base.json'),JSON.stringify({compilerOptions:{baseUrl:'..',paths:{'@local-src/*':['src/*']},moduleResolution:'bundler',module:'esnext'}}));
  writeFileSync(path.join(root,'configs','custom.json'),JSON.stringify({extends:'./base.json',include:['../tests','../src','../packages']}));
  writeFileSync(path.join(root,'packages','shared','package.json'),JSON.stringify({name:'@local/shared',exports:{'.':{types:'./src/index.ts',default:'./src/index.js'}}}));
  writeFileSync(path.join(root,'packages','shared','src','index.ts'),'export const shared=1;');
  symlinkSync(path.join(root,'packages','shared'),path.join(root,'node_modules','@local','shared'),'dir');
  writeFileSync(path.join(root,'tests','a.test.ts'),"export const suite={name:'a',group:'g',desc:'d',covers:['src/**']}; import '@local/shared'; import '@local-src/local';");
  return root;
}

test('resolves configured extended tsconfig and linked workspace package exports', async () => {
  const root=fixture(); try {
    const result=await analyzeImpact(root,['tests/a.test.ts'],[{status:'M',path:'packages/shared/src/index.ts'},{status:'M',path:'src/local.ts'}],root,'configs/custom.json');
    assert.ok(result.analysis.edges.some(e=>e.specifier==='@local/shared' && e.to==='packages/shared/src/index.ts' && e.decision==='resolved'));
    assert.ok(result.analysis.edges.some(e=>e.specifier==='@local-src/local' && e.to==='src/local.ts'));
    assert.ok(result.selection[0].evidence.some(e=>e.path==='packages/shared/src/index.ts')); assert.ok(result.selection[0].evidence.some(e=>e.path==='src/local.ts'));
    assert.equal(result.selection[0].fallback,true); assert.equal(result.selection[0].analysisCompleteness,0); assert.ok(result.selection[0].confidenceCalculation?.ceilings.some(c=>c.code==='INCOMPLETE_GRAPH'));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('missing configured tsconfig and outside-root symlink are reported as uncertainty', async () => {
  const root=fixture(), outside=mkdtempSync(path.join(tmpdir(),'scope-external-')); try {
    const missing=await analyzeImpact(root,['tests/a.test.ts'],[],root,'configs/missing.json'); assert.ok(missing.analysis.uncertainties.some(u=>u.code==='CONFIGURATION_GAP'));
    rmSync(path.join(root,'node_modules','@local','shared')); writeFileSync(path.join(outside,'package.json'),JSON.stringify({name:'@local/shared',types:'index.d.ts'})); writeFileSync(path.join(outside,'index.d.ts'),'export declare const value: number;'); symlinkSync(outside,path.join(root,'node_modules','@local','shared'),'dir');
    const result=await analyzeImpact(root,['tests/a.test.ts'],[],root,'configs/custom.json'); assert.ok(result.analysis.edges.some(e=>e.specifier==='@local/shared' && e.decision==='outside-root')); assert.ok(result.analysis.uncertainties.some(u=>u.code==='CONFIGURATION_GAP'));
  } finally {rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});

test('CLI accepts configured tsconfig and reports confidence details while retaining fallback', () => {
  const root=fixture(); try {
    execFileSync('git',['init','-q',root]);
    writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({resolver:{tsconfig:'configs/custom.json'}}));
    const r=spawnSync(process.execPath,[path.resolve('dist/cli.js'),'affected','--root',root,'--print','--json'],{encoding:'utf8',timeout:10000});
    assert.equal(r.status,5,r.stderr); const data=JSON.parse(r.stdout); assert.equal(data.configuration.resolver.tsconfig,'configs/custom.json'); assert.equal(data.selection[0].fallback,true);
    assert.equal(data.selection[0].confidenceCalculation.analysisCompleteness,0); assert.ok(data.analysis.edges.some((e:any)=>e.specifier==='@local/shared' && e.decision==='resolved'));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('unsafe resolver config paths are rejected', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({resolver:{tsconfig:'../outside.json'}})); const r=spawnSync(process.execPath,[path.resolve('dist/cli.js'),'check','--root',root],{encoding:'utf8'}); assert.equal(r.status,2); assert.match(r.stderr,/resolver.tsconfig/);
  } finally {rmSync(root,{recursive:true,force:true});}
});
