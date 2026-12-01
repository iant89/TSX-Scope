import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const cli = path.resolve('dist/cli.js');
const api = pathToFileURL(path.resolve('dist/index.js')).href;
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'scope-oracle-'));
  mkdirSync(path.join(root, 'tests')); mkdirSync(path.join(root, 'src'));
  const put = (file: string, content: string) => writeFileSync(path.join(root, file), content);
  put('tsx-scope.config.json', JSON.stringify({tests:{fullSuite:'full-suite.json',patterns:['**/*.test.mjs']}}));
  put('full-suite.json', JSON.stringify({suites:['tests/a.test.mjs','tests/b.test.mjs']}));
  put('src/leaf.mjs', 'export const value = 1;');
  put('src/middle.mjs', "export { value } from './leaf.mjs';");
  put('src/dynamic.mjs', 'export const value = 1;');
  put('tests/a.test.mjs', `import {test} from ${JSON.stringify(api)}; import {value} from '../src/middle.mjs'; export const suite={name:'a',group:'unit',desc:'A',covers:['src/middle.mjs']}; test('a',()=>{if(value!==1) throw Error('a regression')});`);
  put('tests/b.test.mjs', `import {test} from ${JSON.stringify(api)}; export const suite={name:'b',group:'unit',desc:'B',covers:['src/middle.mjs']}; test('b',async()=>{const target='../src/dynamic.mjs'; const {value}=await import(target); if(value!==1) throw Error('b regression')});`);
  execFileSync('git',['init','-q',root]);
  execFileSync('git',['-C',root,'config','user.email','test@example.com']);
  execFileSync('git',['-C',root,'config','user.name','Test']);
  execFileSync('git',['-C',root,'add','.']); execFileSync('git',['-C',root,'commit','-qm','baseline']);
  return {root, put};
}
function run(root: string, command: string) {
  const child=spawnSync(process.execPath,[cli,command,...(command==='run'?['--all']:[]),'--root',root,'--json','--max-workers','1'],{encoding:'utf8',timeout:15000});
  assert.notEqual(child.status,null,child.error?.message); assert.ok(child.stdout,child.stderr);
  return {status:child.status, report:JSON.parse(child.stdout)};
}
function outcomes(report: any) {
  return report.events.filter((e: any)=>['test-pass','test-fail','test-skip','process-crash','timeout'].includes(e.type))
    .map((e: any)=>({suite:e.suite,type:e.type,test:e.test ?? null}));
}

test('affected full fallback matches the full-run oracle across change and uncertainty fixtures', async t => {
  const cases: {name:string; change:(f:ReturnType<typeof fixture>)=>void; expectedSuite:string; expectedEvent:string; uncertainty?:string}[] = [
    {name:'transitive production change',change:f=>f.put('src/leaf.mjs','export const value = 2;'),expectedSuite:'tests/a.test.mjs',expectedEvent:'test-fail'},
    {name:'dynamic import change',change:f=>f.put('src/dynamic.mjs','export const value = 2;'),expectedSuite:'tests/b.test.mjs',expectedEvent:'test-fail',uncertainty:'DYNAMIC_IMPORT'},
    {name:'deleted dependency',change:f=>unlinkSync(path.join(f.root,'src/leaf.mjs')),expectedSuite:'tests/a.test.mjs',expectedEvent:'process-crash',uncertainty:'DELETED_DEPENDENCY'},
    {name:'renamed dependency',change:f=>{renameSync(path.join(f.root,'src/leaf.mjs'),path.join(f.root,'src/renamed.mjs')); execFileSync('git',['-C',f.root,'add','-A']);},expectedSuite:'tests/a.test.mjs',expectedEvent:'process-crash',uncertainty:'DELETED_DEPENDENCY'},
    {name:'changed suite',change:f=>f.put('tests/a.test.mjs',`import {test} from ${JSON.stringify(api)}; export const suite={name:'a',group:'unit',desc:'A',covers:['src/middle.mjs']}; test('a',()=>{throw Error('changed test')});`),expectedSuite:'tests/a.test.mjs',expectedEvent:'test-fail'},
  ];
  for (const scenario of cases) await t.test(scenario.name, () => {
    const f=fixture(); try {
      scenario.change(f);
      const full=run(f.root,'run'), affected=run(f.root,'affected');
      assert.equal(full.status,1); assert.equal(affected.status,full.status);
      assert.deepEqual(outcomes(affected.report),outcomes(full.report));
      assert.ok(outcomes(affected.report).some((event: any)=>event.suite===scenario.expectedSuite && event.type===scenario.expectedEvent));
      assert.equal(affected.report.selection.length,2); assert.ok(affected.report.selection.every((item:any)=>item.selected && item.fallback));
      assert.equal(affected.report.confidence.analysisCompleteness,0);
      if (scenario.uncertainty) assert.ok(affected.report.analysis.uncertainties.some((u:any)=>u.code===scenario.uncertainty));
      if (scenario.name==='renamed dependency') assert.ok(affected.report.changes.some((change:any)=>change.status.startsWith('R')));
      const affectedSuite=affected.report.selection.find((item:any)=>item.suite===scenario.expectedSuite);
      if (scenario.name==='transitive production change') assert.ok(affectedSuite.evidence.some((e:any)=>e.kind==='PRODUCTION_DEPENDENCY' && e.path==='src/leaf.mjs'));
      // Evidence-only narrowing would miss this real failure, proving fallback is necessary.
      if (scenario.name==='dynamic import change') assert.equal(affectedSuite.evidence.length,0);
    } finally {rmSync(f.root,{recursive:true,force:true});}
  });
});
