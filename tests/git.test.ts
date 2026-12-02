import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync, renameSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { discoverChanges, parseNameStatus, parsePorcelain } from '../src/git/changes.js';
import { analyzeImpact } from '../src/analysis/impact.js';

function git(root: string, ...args: string[]) { return execFileSync('git',['-C',root,...args],{encoding:'utf8'}); }
function fixture() { const root=mkdtempSync(path.join(tmpdir(),'scope-git-')); git(root,'init','-q'); git(root,'config','user.email','test@example.com'); git(root,'config','user.name','Test'); return root; }

test('NUL parsers preserve unusual names and rename/copy direction', () => {
  assert.deepEqual(parsePorcelain('R  new\nname.ts\0old\tname.ts\0?? untracked file\0'),[{status:'R',path:'new\nname.ts',oldPath:'old\tname.ts'},{status:'??',path:'untracked file'}]);
  assert.deepEqual(parseNameStatus('R100\0old\0new\0C90\0source\0copy\0M\0file\0'),[{status:'R100',path:'new',oldPath:'old'},{status:'C90',path:'copy',oldPath:'source'},{status:'M',path:'file'}]);
  for (const bad of ['M  path','R  new\0','abc\0']) assert.throws(()=>parsePorcelain(bad),/Malformed/);
  assert.throws(()=>parseNameStatus('C100\0old\0'),/Malformed/);
});

test('working tree includes staged rename, staged copy, deletion and untracked paths', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'rename.txt'),'rename content\n'); writeFileSync(path.join(root,'source.txt'),'unique copy content\n'); writeFileSync(path.join(root,'delete.txt'),'delete content\n');
    git(root,'add','.'); git(root,'commit','-qm','base'); renameSync(path.join(root,'rename.txt'),path.join(root,'new name.txt')); copyFileSync(path.join(root,'source.txt'),path.join(root,'copy.txt')); unlinkSync(path.join(root,'delete.txt')); writeFileSync(path.join(root,'untracked\nfile.txt'),'new');
    git(root,'add','-A','--','rename.txt','new name.txt','copy.txt','delete.txt');
    const {changes}=discoverChanges(root); assert.ok(changes.some(c=>c.status.startsWith('R') && c.oldPath==='rename.txt' && c.path==='new name.txt'));
    assert.ok(changes.some(c=>c.status.startsWith('C') && c.oldPath==='source.txt' && c.path==='copy.txt'));
    assert.ok(changes.some(c=>c.status.includes('D') && c.path==='delete.txt')); assert.ok(changes.some(c=>c.status==='??' && c.path==='untracked\nfile.txt'));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('base diff detects copies and renames even with an unchanged copy source', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'old.txt'),'old unique content\n'); writeFileSync(path.join(root,'original.txt'),'copy unique content\n'); git(root,'add','.'); git(root,'commit','-qm','base'); const base=git(root,'rev-parse','HEAD').trim();
    renameSync(path.join(root,'old.txt'),path.join(root,'new.txt')); copyFileSync(path.join(root,'original.txt'),path.join(root,'copy.txt')); git(root,'add','-A'); git(root,'commit','-qm','change');
    const {changes}=discoverChanges(root,base); assert.ok(changes.some(c=>c.status.startsWith('R') && c.oldPath==='old.txt' && c.path==='new.txt')); assert.ok(changes.some(c=>c.status.startsWith('C') && c.oldPath==='original.txt' && c.path==='copy.txt'));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('nested projects retain repository paths and surface outside-root changes', async () => {
  const root=fixture(); try {
    mkdirSync(path.join(root,'packages','app','tests'),{recursive:true}); mkdirSync(path.join(root,'packages','app','src'));
    writeFileSync(path.join(root,'packages','app','tests','a.test.ts'),"export const suite={name:'a',group:'g',desc:'d',covers:['src/**']}; import '../src/a';");
    writeFileSync(path.join(root,'packages','app','src','a.ts'),'export const a=1;'); writeFileSync(path.join(root,'outside.txt'),'old'); git(root,'add','.'); git(root,'commit','-qm','base');
    writeFileSync(path.join(root,'packages','app','src','a.ts'),'export const a=2;'); writeFileSync(path.join(root,'outside.txt'),'new');
    const project=path.join(root,'packages','app'), result=discoverChanges(project); assert.equal(result.gitRoot,root);
    assert.ok(result.changes.some(c=>c.path==='packages/app/src/a.ts')); assert.ok(result.changes.some(c=>c.path==='outside.txt'));
    const impact=await analyzeImpact(project,['tests/a.test.ts'],result.changes,result.gitRoot);
    assert.ok(impact.selection[0].evidence.some(e=>e.path==='packages/app/src/a.ts')); assert.ok(impact.analysis.uncertainties.some(u=>u.code==='OUTSIDE_ROOT_CHANGE' && u.path==='outside.txt'));
    const cli=path.resolve('dist/cli.js'); const output=spawnSync(process.execPath,[cli,'affected','--root',project,'--print','--json'],{encoding:'utf8'}); assert.equal(output.status,5,output.stderr); const data=JSON.parse(output.stdout);
    assert.equal(data.repository.gitRoot,root); assert.ok(data.warnings.some((w:string)=>w.includes('nested'))); assert.ok(data.selection[0].evidence.some((e:any)=>e.path==='packages/app/src/a.ts'));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('Git failures use analysis exit code', () => {
  const root=mkdtempSync(path.join(tmpdir(),'scope-no-git-')); try { mkdirSync(path.join(root,'tests')); writeFileSync(path.join(root,'tests','a.test.ts'),''); const result=spawnSync(process.execPath,[path.resolve('dist/cli.js'),'affected','--root',root,'--print','--json'],{encoding:'utf8'}); assert.equal(result.status,4); assert.equal(result.stdout,''); } finally {rmSync(root,{recursive:true,force:true});}
});

test('copy sources are not treated as changed or deleted', async () => {
  const root=fixture(); try {
    mkdirSync(path.join(root,'tests')); mkdirSync(path.join(root,'src')); writeFileSync(path.join(root,'src','source.ts'),'');
    writeFileSync(path.join(root,'tests','source.test.ts'),"export const suite={name:'s',group:'g',desc:'d',covers:['src/source.ts']}; import '../src/source';");
    const analysis=await analyzeImpact(root,['tests/source.test.ts'],[{status:'C100',path:'src/copied.ts',oldPath:'src/source.ts'}]);
    assert.equal(analysis.selection[0].evidence.length,0); assert.ok(!analysis.analysis.uncertainties.some(u=>u.code==='DELETED_DEPENDENCY'));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('Git root resolution preserves trailing spaces in directory names', () => {
  const parent=mkdtempSync(path.join(tmpdir(),'scope-git-space-')); const root=path.join(parent,'project '); mkdirSync(root);
  try { git(root,'init','-q'); writeFileSync(path.join(root,'x'),''); assert.equal(discoverChanges(root).gitRoot,root); }
  finally {rmSync(parent,{recursive:true,force:true});}
});

test('base comparison includes uncommitted and untracked paths alongside committed changes', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'committed.ts'),'old'); writeFileSync(path.join(root,'dirty.ts'),'old');
    git(root,'add','.'); git(root,'commit','-qm','base'); const base=git(root,'rev-parse','HEAD').trim();
    writeFileSync(path.join(root,'committed.ts'),'new'); git(root,'add','.'); git(root,'commit','-qm','committed change');
    writeFileSync(path.join(root,'dirty.ts'),'modified'); writeFileSync(path.join(root,'untracked.ts'),'new');
    const {changes}=discoverChanges(root,base);
    for (const file of ['committed.ts','dirty.ts','untracked.ts']) assert.ok(changes.some(c=>c.path===file),file);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('unmerged status classification distinguishes conflicts from ordinary changes', async () => {
  const {isUnmergedStatus}=await import('../src/git/changes.js');
  for (const status of ['DD','AU','UD','UA','DU','AA','UU','U']) assert.equal(isUnmergedStatus(status),true,status);
  for (const status of ['D','A','M','R100','C100','??','AM']) assert.equal(isUnmergedStatus(status),false,status);
});

test('submodule inventory retains gitlinks removed since the base', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'file'),'baseline'); git(root,'add','.'); git(root,'commit','-qm','initial');
    const oid=git(root,'rev-parse','HEAD').trim(); git(root,'update-index','--add','--cacheinfo',`160000,${oid},nested/component`); git(root,'commit','-qm','gitlink');
    const base=git(root,'rev-parse','HEAD').trim(); git(root,'rm','--cached','-q','--','nested/component'); git(root,'commit','-qm','remove gitlink');
    assert.deepEqual(discoverChanges(root).submodules,[]); assert.deepEqual(discoverChanges(root,base).submodules,['nested/component']);
  } finally {rmSync(root,{recursive:true,force:true});}
});
