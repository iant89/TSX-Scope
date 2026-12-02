import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const cli=path.resolve('dist/cli.js'), api=pathToFileURL(path.resolve('dist/index.js')).href;
function git(root:string,...args:string[]) { return execFileSync('git',['-C',root,...args],{encoding:'utf8'}); }
function makeProject(project:string) {
  mkdirSync(path.join(project,'tests'),{recursive:true}); mkdirSync(path.join(project,'src'));
  writeFileSync(path.join(project,'src','gone.ts'),'export const x=1;');
  for (const name of ['a','b']) writeFileSync(path.join(project,'tests',`${name}.test.mjs`), `import {test} from ${JSON.stringify(api)}; import {writeFileSync} from 'node:fs'; export const suite={name:'${name}',group:'unit',desc:'Suite ${name}',covers:['src/**']}; const dynamic = name => import(name); test('${name}',()=>writeFileSync(${JSON.stringify(path.join(project,`${name}.ran`))},'yes'));`);
  writeFileSync(path.join(project,'tsx-scope.config.json'),JSON.stringify({tests:{fullSuite:'full-suite.json'}}));
  writeFileSync(path.join(project,'full-suite.json'),JSON.stringify({suites:['tests/b.test.mjs','tests/a.test.mjs']}));
}
function repo(nested=false) {
  const root=mkdtempSync(path.join(tmpdir(),'scope-safety-')); git(root,'init','-q'); git(root,'config','user.email','test@example.com'); git(root,'config','user.name','Test');
  const project=nested ? path.join(root,'packages','app') : root; makeProject(project); if (nested) writeFileSync(path.join(root,'outside.txt'),'before');
  git(root,'add','.'); git(root,'commit','-qm','base'); return {root,project};
}
function run(project:string,...args:string[]) { return spawnSync(process.execPath,[cli,'affected','--root',project,...args],{encoding:'utf8',timeout:10000}); }

test('affected rejects --files rather than silently narrowing full fallback', () => {
  const {root,project}=repo(); try {
    for (const args of [['--files','tests/a.test.mjs'],['--full','--files','tests/a.test.mjs']]) {
      const result=run(project,...args,'--json'); assert.equal(result.status,64); assert.match(result.stderr,/fallback unsafe/); assert.equal(result.stdout,'');
      assert.equal(existsSync(path.join(project,'a.ran')),false); assert.equal(existsSync(path.join(project,'b.ran')),false);
    }
    const serial=spawnSync(process.execPath,[cli,'serial','--root',project,'--files','tests/a.test.mjs','--json'],{encoding:'utf8',timeout:10000});
    assert.equal(serial.status,0,serial.stderr); assert.equal(JSON.parse(serial.stdout).summary.suitesStarted,1);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('missing full-suite manifest runs all discovered suites but exits incomplete', () => {
  const {root,project}=repo(); try {
    unlinkSync(path.join(project,'tsx-scope.config.json'));
    const result=run(project,'--json'); assert.equal(result.status,5,result.stderr); const data=JSON.parse(result.stdout);
    assert.deepEqual(data.result.scopeVerification,{verified:false,reasons:['MISSING_FULL_SUITE']}); assert.equal(data.result.incomplete,true);
    assert.equal(data.summary.suitesStarted,2); assert.equal(data.summary.passed,2); assert.ok(data.selection.every((s:any)=>s.fallback));
    for (const flag of ['--print','--dry-run','--full']) {
      const preview=run(project,flag,'--json'); assert.equal(preview.status,5,preview.stderr); assert.ok(JSON.parse(preview.stdout).result.scopeVerification.reasons.includes('MISSING_FULL_SUITE'));
    }
    writeFileSync(path.join(project,'tests','a.test.mjs'),`import {test} from ${JSON.stringify(api)}; test('fails',()=>{throw Error('failure')});`);
    const failed=run(project,'--json'); assert.equal(failed.status,1,failed.stderr); assert.equal(JSON.parse(failed.stdout).result.incomplete,true);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('incomplete graph and deleted dependency retain authoritative full fallback', () => {
  const {root,project}=repo(); try {
    unlinkSync(path.join(project,'src','gone.ts'));
    const result=run(project,'--audit','--json'); assert.equal(result.status,0,result.stderr); const data=JSON.parse(result.stdout);
    assert.deepEqual(data.result.scopeVerification,{verified:true,reasons:[]}); assert.equal(data.summary.suitesStarted,2); assert.equal(data.summary.passed,2);
    assert.deepEqual(data.summary.suiteVerification,{expected:2,completed:2,verified:true}); assert.ok(data.selection.every((s:any)=>s.fallback)); assert.equal(data.confidence.analysisCompleteness,0);
    for (const code of ['DYNAMIC_IMPORT','INCOMPLETE_GRAPH','DELETED_DEPENDENCY']) assert.ok(data.analysis.uncertainties.some((u:any)=>u.code===code),code);
    assert.ok(data.changes.some((c:any)=>c.path==='src/gone.ts' && c.status.includes('D')));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('configured but missing full-suite manifest blocks execution as catalog error', () => {
  const {root,project}=repo(); try {
    unlinkSync(path.join(project,'full-suite.json'));
    const result=run(project,'--json'); assert.equal(result.status,3,result.stderr); const data=JSON.parse(result.stdout);
    assert.ok(data.catalog.diagnostics.some((d:any)=>d.code==='INVALID_FULL_SUITE')); assert.ok(data.result.scopeVerification.reasons.includes('CATALOG_ERROR')); assert.equal(data.summary.suitesStarted,0);
    assert.equal(existsSync(path.join(project,'a.ran')),false);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('outside-root changes make even a configured fallback scope incomplete', () => {
  const {root,project}=repo(true); try {
    writeFileSync(path.join(root,'outside.txt'),'after'); const result=run(project,'--json'); assert.equal(result.status,5,result.stderr); const data=JSON.parse(result.stdout);
    assert.equal(data.summary.suitesStarted,2); assert.equal(data.summary.passed,2); assert.deepEqual(data.result.scopeVerification,{verified:false,reasons:['OUTSIDE_ROOT_CHANGE']});
    assert.ok(data.analysis.uncertainties.some((u:any)=>u.code==='OUTSIDE_ROOT_CHANGE' && u.path==='outside.txt')); assert.ok(data.warnings.some((w:string)=>w.includes('verification is incomplete')));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('base comparison reports outside-root uncommitted changes and keeps scope unverified', () => {
  const {root,project}=repo(true); try {
    writeFileSync(path.join(root,'outside.txt'),'modified after baseline');
    const result=run(project,'--base','HEAD','--json'); assert.equal(result.status,5,result.stderr); const data=JSON.parse(result.stdout);
    assert.ok(data.changes.some((change:any)=>change.path==='outside.txt'));
    assert.ok(data.result.scopeVerification.reasons.includes('OUTSIDE_ROOT_CHANGE'));
    assert.equal(data.analysis.narrowingAudit.comparison.observation,'partial');
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('affected --full checks outside-project changes before verifying scope', () => {
  const {root,project}=repo(true); try {
    writeFileSync(path.join(root,'outside.txt'),'changed');
    for (const args of [['--full'],['--full','--dry-run'],['--full','--base','HEAD','--print']]) {
      const result=run(project,...args,'--json'); assert.equal(result.status,5,result.stderr); const data=JSON.parse(result.stdout);
      assert.deepEqual(data.result.scopeVerification,{verified:false,reasons:['OUTSIDE_ROOT_CHANGE']});
      assert.ok(data.changes.some((change:any)=>change.path==='outside.txt')); assert.equal(data.selection.length,2);
    }
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('affected --full requires Git discovery to verify change scope', () => {
  const root=mkdtempSync(path.join(tmpdir(),'scope-full-no-git-')); try {
    makeProject(root);
    const result=run(root,'--full','--json'); assert.equal(result.status,4,result.stderr); assert.equal(result.stdout,'');
    assert.equal(existsSync(path.join(root,'a.ran')),false);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('symlinks inside test roots prevent false authoritative scope verification', async () => {
  const {symlinkSync,unlinkSync}=await import('node:fs');
  const {root,project}=repo(); const outside=mkdtempSync(path.join(tmpdir(),'scope-hidden-suite-')); try {
    writeFileSync(path.join(outside,'hidden.test.mjs'),"throw Error('must not run');");
    for (const [name,target,kind] of [
      ['hidden.test.mjs',path.join(outside,'hidden.test.mjs'),'file'],
      ['nested',outside,'dir'],
      ['broken.test.mjs',path.join(outside,'missing'),'file'],
    ] as const) {
      const link=path.join(project,'tests',name); symlinkSync(target,link,kind);
      for (const args of [['--full'],['--print'],[]]) {
        const result=run(project,...args,'--json'); assert.equal(result.status,2,result.stderr);
        assert.match(result.stderr,/Symlink encountered in test root/); assert.equal(result.stdout,'');
        assert.equal(existsSync(path.join(project,'a.ran')),false); assert.equal(existsSync(path.join(project,'b.ran')),false);
      }
      unlinkSync(link);
    }
  } finally {rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});

test('unmerged index entries make affected scope incomplete, including --full and --base', () => {
  const {root,project}=repo(); try {
    const oid=git(root,'rev-parse','HEAD:src/gone.ts').trim();
    const indexInfo=`0 ${'0'.repeat(40)}\tsrc/gone.ts\n100644 ${oid} 1\tsrc/gone.ts\n100644 ${oid} 2\tsrc/gone.ts\n100644 ${oid} 3\tsrc/gone.ts\n`;
    const update=spawnSync('git',['-C',root,'update-index','--index-info'],{input:indexInfo,encoding:'utf8'}); assert.equal(update.status,0,update.stderr);
    assert.match(git(root,'status','--porcelain'),/^UU src\/gone\.ts/m);
    for (const args of [[],['--full'],['--base','HEAD','--print']]) {
      const result=run(project,...args,'--json'); assert.equal(result.status,5,result.stderr); const data=JSON.parse(result.stdout);
      assert.equal(data.result.scopeVerification.verified,false); assert.ok(data.result.scopeVerification.reasons.includes('UNMERGED_CHANGE'));
      assert.ok(data.changes.some((change:any)=>change.path==='src/gone.ts' && change.status==='UU'));
      if (data.analysis) {
        assert.ok(data.analysis.uncertainties.some((u:any)=>u.code==='UNMERGED_CHANGE')); assert.equal(data.analysis.narrowingAudit.criteria.find((c:any)=>c.id==='changed-history').status,'blocked');
        assert.equal(data.analysis.narrowingAudit.comparison.observation,args.includes('--print')?'not-run':'partial');
      }
    }
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('gitlinks prevent verified affected scope even when a submodule looks clean', () => {
  const {root,project}=repo(); try {
    const oid=git(root,'rev-parse','HEAD').trim();
    git(root,'update-index','--add','--cacheinfo',`160000,${oid},vendor/component`);
    git(root,'commit','-qm','record gitlink');
    for (const args of [['--print'],['--full','--dry-run'],['--base','HEAD','--print']]) {
      const result=run(project,...args,'--json'); assert.equal(result.status,5,result.stderr); const data=JSON.parse(result.stdout);
      assert.equal(data.result.scopeVerification.verified,false); assert.ok(data.result.scopeVerification.reasons.includes('SUBMODULE_SCOPE_UNVERIFIED'));
      assert.deepEqual(data.repository.submodules,['vendor/component']);
      if (data.analysis) assert.ok(data.analysis.uncertainties.some((u:any)=>u.code==='SUBMODULE_SCOPE' && u.path==='vendor/component'));
    }
    git(root,'rm','--cached','-q','--','vendor/component');
    const staged=run(project,'--full','--dry-run','--json'); assert.equal(staged.status,5,staged.stderr);
    assert.deepEqual(JSON.parse(staged.stdout).repository.submodules,['vendor/component']);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('index flags that hide changes make affected scope unverified', () => {
  const {root,project}=repo(); try {
    git(root,'update-index','--assume-unchanged','src/gone.ts');
    writeFileSync(path.join(root,'src','gone.ts'),'export const x=2;');
    assert.doesNotMatch(git(root,'status','--porcelain'),/src\/gone\.ts/);
    for (const args of [['--print'],['--full','--dry-run'],['--base','HEAD','--print']]) {
      const result=run(project,...args,'--json'); assert.equal(result.status,5,result.stderr); const data=JSON.parse(result.stdout);
      assert.ok(data.result.scopeVerification.reasons.includes('HIDDEN_INDEX_CHANGES_POSSIBLE'));
      assert.deepEqual(data.repository.hiddenIndexPaths,['src/gone.ts']);
      if (data.analysis) assert.ok(data.analysis.uncertainties.some((u:any)=>u.code==='HIDDEN_INDEX_CHANGE' && u.path==='src/gone.ts'));
    }
    git(root,'update-index','--no-assume-unchanged','src/gone.ts'); git(root,'update-index','--skip-worktree','src/gone.ts');
    const skipped=run(project,'--print','--json'); assert.equal(skipped.status,5,skipped.stderr); assert.deepEqual(JSON.parse(skipped.stdout).repository.hiddenIndexPaths,['src/gone.ts']);
    git(root,'update-index','--no-skip-worktree','src/gone.ts');
    const visible=run(project,'--print','--json'); assert.equal(visible.status,0,visible.stderr); assert.deepEqual(JSON.parse(visible.stdout).repository.hiddenIndexPaths,[]);
  } finally {rmSync(root,{recursive:true,force:true});}
});
