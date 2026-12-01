import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { discoverWorkspaces } from '../src/analysis/workspaces.js';
import { analyzeImpact } from '../src/analysis/impact.js';

function fixture() {
  const root=mkdtempSync(path.join(tmpdir(),'scope-workspace-')); mkdirSync(path.join(root,'tests')); mkdirSync(path.join(root,'packages','shared','src'),{recursive:true});
  writeFileSync(path.join(root,'package.json'),JSON.stringify({private:true,workspaces:['packages/*']}));
  writeFileSync(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'esnext',moduleResolution:'bundler'}}));
  writeFileSync(path.join(root,'packages','shared','package.json'),JSON.stringify({name:'@local/shared',exports:{'.':{types:'./src/index.ts'},'./sub':{types:'./src/sub.ts'}}}));
  writeFileSync(path.join(root,'packages','shared','src','index.ts'),'export const x=1;'); writeFileSync(path.join(root,'packages','shared','src','sub.ts'),'export const y=1;'); writeFileSync(path.join(root,'packages','shared','src','private.ts'),'');
  writeFileSync(path.join(root,'tests','a.test.ts'),"export const suite={name:'a',group:'g',desc:'d',covers:['packages/shared/**']}; import '@local/shared'; import '@local/shared/sub'; import '@local/shared/src/private';");
  return root;
}
test('unlinked declared workspace packages and exported subpaths are traced with uncertainty', async () => {
  const root=fixture(); try {
    const result=await analyzeImpact(root,['tests/a.test.ts'],[{status:'M',path:'packages/shared/src/index.ts'},{status:'M',path:'packages/shared/src/sub.ts'}]);
    assert.ok(result.analysis.edges.some(e=>e.specifier==='@local/shared' && e.to==='packages/shared/src/index.ts' && e.decision==='workspace-unlinked'));
    assert.ok(result.analysis.edges.some(e=>e.specifier==='@local/shared/sub' && e.to==='packages/shared/src/sub.ts' && e.decision==='workspace-unlinked'));
    assert.ok(result.analysis.edges.some(e=>e.specifier==='@local/shared/src/private' && e.decision==='unresolved'));
    assert.ok(result.analysis.uncertainties.some(u=>u.code==='UNLINKED_WORKSPACE')); assert.ok(result.selection[0].evidence.some(e=>e.path==='packages/shared/src/index.ts' && e.kind==='PRODUCTION_DEPENDENCY'));
    assert.equal(result.selection[0].fallback,true); assert.equal(result.selection[0].analysisCompleteness,0);
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('ambiguous workspace names never resolve by arbitrary choice', async () => {
  const root=fixture(); try {
    mkdirSync(path.join(root,'packages','duplicate')); writeFileSync(path.join(root,'packages','duplicate','package.json'),JSON.stringify({name:'@local/shared',types:'index.ts'})); writeFileSync(path.join(root,'packages','duplicate','index.ts'),'');
    const catalog=await discoverWorkspaces(root); assert.equal(catalog.packages.get('@local/shared'),null); assert.ok(catalog.uncertainties.some(u=>u.code==='AMBIGUOUS_ALIAS'));
    const result=await analyzeImpact(root,['tests/a.test.ts'],[{status:'M',path:'packages/shared/src/index.ts'}]);
    assert.ok(result.analysis.edges.some(e=>e.specifier==='@local/shared' && e.decision==='unresolved')); assert.ok(result.analysis.uncertainties.some(u=>u.code==='AMBIGUOUS_ALIAS')); assert.ok(result.selection.every(s=>s.fallback));
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('workspace object patterns support exclusions and malformed configurations are recorded', async () => {
  const root=fixture(); try {
    mkdirSync(path.join(root,'packages','ignored')); writeFileSync(path.join(root,'packages','ignored','package.json'),JSON.stringify({name:'ignored'}));
    writeFileSync(path.join(root,'package.json'),JSON.stringify({workspaces:{packages:['packages/*','!packages/ignored']}}));
    let catalog=await discoverWorkspaces(root); assert.ok(catalog.packages.has('@local/shared')); assert.ok(!catalog.packages.has('ignored'));
    writeFileSync(path.join(root,'package.json'),JSON.stringify({workspaces:['../unsafe/*',7]})); catalog=await discoverWorkspaces(root); assert.ok(catalog.uncertainties.some(u=>u.code==='CONFIGURATION_GAP'));
  } finally {rmSync(root,{recursive:true,force:true});}
});


test('symlinked workspace parents are not traversed', async () => {
  const root=mkdtempSync(path.join(tmpdir(),'scope-workspace-link-')), outside=mkdtempSync(path.join(tmpdir(),'scope-workspace-outside-')); try {
    mkdirSync(path.join(outside,'foo')); writeFileSync(path.join(outside,'foo','package.json'),JSON.stringify({name:'outside-package'}));
    symlinkSync(outside,path.join(root,'packages'),'dir'); writeFileSync(path.join(root,'package.json'),JSON.stringify({workspaces:['packages/foo']}));
    const catalog=await discoverWorkspaces(root); assert.ok(!catalog.packages.has('outside-package')); assert.ok(catalog.uncertainties.some(u=>u.code==='CONFIGURATION_GAP' && u.path==='packages'));
  } finally {rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});


test('affected reports unlinked workspace evidence without narrowing suites', () => {
  const root=fixture(); try {
    execFileSync('git',['init','-q',root]);
    const result=spawnSync(process.execPath,[path.resolve('dist/cli.js'),'affected','--root',root,'--print','--json'],{encoding:'utf8',timeout:10000});
    assert.equal(result.status,5,result.stderr); const data=JSON.parse(result.stdout);
    assert.ok(data.analysis.edges.some((e:any)=>e.specifier==='@local/shared' && e.decision==='workspace-unlinked'));
    assert.ok(data.analysis.uncertainties.some((u:any)=>u.code==='UNLINKED_WORKSPACE')); assert.ok(data.selection.every((s:any)=>s.fallback)); assert.equal(data.confidence.analysisCompleteness,0);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('installed package shadowing a declared workspace is surfaced', async () => {
  const root=fixture(); try {
    const installed=path.join(root,'node_modules','@local','shared'); mkdirSync(path.join(installed,'src'),{recursive:true});
    writeFileSync(path.join(installed,'package.json'),JSON.stringify({name:'@local/shared',exports:{'.':{types:'./src/index.ts'}}})); writeFileSync(path.join(installed,'src','index.ts'),'');
    const result=await analyzeImpact(root,['tests/a.test.ts'],[{status:'M',path:'packages/shared/src/index.ts'}]);
    assert.ok(result.analysis.edges.some(e=>e.specifier==='@local/shared' && e.decision==='external')); assert.ok(result.analysis.uncertainties.some(u=>u.code==='WORKSPACE_SHADOWED'));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('pnpm workspace patterns resolve unlinked packages and exclusions', async () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'package.json'),JSON.stringify({private:true}));
    writeFileSync(path.join(root,'pnpm-workspace.yaml'),"packages:\n  - 'packages/*'\n  - '!packages/ignored'\n");
    mkdirSync(path.join(root,'packages','ignored')); writeFileSync(path.join(root,'packages','ignored','package.json'),JSON.stringify({name:'ignored'}));
    const catalog=await discoverWorkspaces(root); assert.ok(catalog.packages.has('@local/shared')); assert.ok(!catalog.packages.has('ignored'));
    const result=await analyzeImpact(root,['tests/a.test.ts'],[{status:'M',path:'packages/shared/src/index.ts'}]);
    assert.ok(result.analysis.edges.some(e=>e.specifier==='@local/shared' && e.decision==='workspace-unlinked'));
    assert.ok(result.selection.every(s=>s.fallback && s.analysisCompleteness===0));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('pnpm malformed configuration and multiple managers are surfaced', async () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'pnpm-workspace.yaml'),'packages: [oops\n');
    let catalog=await discoverWorkspaces(root); assert.ok(catalog.uncertainties.some(u=>u.code==='CONFIGURATION_GAP' && u.path==='pnpm-workspace.yaml'));
    writeFileSync(path.join(root,'pnpm-workspace.yaml'),"packages:\n  - 'packages/*'\n");
    catalog=await discoverWorkspaces(root); assert.ok(catalog.packages.has('@local/shared')); assert.ok(catalog.uncertainties.some(u=>u.message.includes('Multiple workspace declarations')));
    writeFileSync(path.join(root,'pnpm-workspace.yaml'),'packages: nope\n');
    catalog=await discoverWorkspaces(root); assert.ok(catalog.uncertainties.some(u=>u.path==='pnpm-workspace.yaml'));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('invalid workspace package names are not used as virtual paths', async () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'packages','shared','package.json'),JSON.stringify({name:'../escape'}));
    const catalog=await discoverWorkspaces(root); assert.equal(catalog.packages.size,0); assert.ok(catalog.uncertainties.some(u=>u.message.includes('invalid name')));
  } finally {rmSync(root,{recursive:true,force:true});}
});
