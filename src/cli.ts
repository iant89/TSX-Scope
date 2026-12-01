#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { readdir, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { schedule } from './runner/scheduler.js';
import type { ExecutionEvent } from './index.js';

const args = process.argv.slice(2), command = args.shift();
const allowed = new Set(['--all','--full','--dry-run','--print','--audit','--json','--save-log','--no-save-log','--root','--timeout','--base','--files','--log-dir','--no-color','--max-workers','--fail-fast']);
function value(flag: string): string | undefined { const i = args.indexOf(flag); if (i < 0) return undefined; if (!args[i+1] || args[i+1].startsWith('--')) throw new Error(`${flag} requires a value`); return args[i+1]; }
function has(flag: string) { return args.includes(flag); }
function validate() { for (let i = 0; i < args.length; i++) { const a = args[i]; if (!allowed.has(a)) throw new Error(`Unknown option: ${a}`); if (['--root','--timeout','--base','--files','--log-dir','--max-workers'].includes(a)) { if (!args[i+1] || args[i+1].startsWith('--')) throw new Error(`${a} requires a value`); i++; } } }
async function discover(dir: string, root: string): Promise<string[]> { if (!existsSync(dir)) return []; const entries = await readdir(dir, { withFileTypes: true }); const result: string[] = []; for (const e of entries.sort((a,b) => a.name.localeCompare(b.name))) { if (e.isDirectory()) result.push(...await discover(path.join(dir, e.name), root)); else if (e.isFile() && /\.(test|spec)\.[cm]?[jt]sx?$/.test(e.name)) result.push(path.relative(root, path.join(dir, e.name)).split(path.sep).join('/')); } return result; }
function changes(root: string, base?: string): { status: string; path: string; oldPath?: string }[] {
  const invoke = (argv: string[]) => { const r = spawnSync('git', argv, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }); if (r.status !== 0) throw new Error((r.stderr || 'Git failed').trim()); return r.stdout.split('\0'); };
  if (base) { const parts = invoke(['diff','--name-status','-z','--find-renames','--find-copies',`${base}...HEAD`, '--']); const out: {status:string;path:string;oldPath?:string}[] = []; for (let i = 0; i < parts.length && parts[i];) { const status = parts[i++]; const first = parts[i++]; if (/^[RC]/.test(status)) out.push({status, oldPath:first, path:parts[i++]}); else out.push({status, path:first}); } return out; }
  const parts = invoke(['status','--porcelain=v1','-z','--untracked-files=all']); const out: {status:string;path:string;oldPath?:string}[] = []; for (let i=0; i<parts.length && parts[i];) { const entry = parts[i++], status = entry.slice(0,2).trim(), name = entry.slice(3); if (/[RC]/.test(status)) out.push({status, path:name, oldPath:parts[i++]}); else out.push({status, path:name}); } return out;
}
function runSuite(root: string, file: string, timeout: number): Promise<ExecutionEvent[]> { return new Promise(resolve => {
  const worker = fileURLToPath(new URL('./worker.js', import.meta.url));
  const child = spawn(process.execPath, ['--import',import.meta.resolve('tsx'),worker,path.resolve(root,file),String(timeout)], { cwd: root, stdio: ['ignore','pipe','pipe','ipc'] });
  let output = '', result: ExecutionEvent[] | undefined, done = false, timedOut = false;
  child.stdout!.on('data', d => { if (output.length < 4000) output += String(d).slice(0, 4000 - output.length); }); child.stderr!.on('data', d => { if (output.length < 4000) output += String(d).slice(0, 4000 - output.length); });
  child.on('message', (m: any) => { if (Array.isArray(m?.events)) result = m.events; });
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeout);
  const end = (events: ExecutionEvent[]) => { if (done) return; done = true; clearTimeout(timer); resolve(events); };
  child.on('error', e => end([{type:'process-crash', error:{name:e.name,message:e.message}}]));
  child.on('close', (code, signal) => { if (timedOut) end([{type:'timeout', message:`Suite exceeded hard timeout of ${timeout}ms`}]); else if (result && code === 0) end(result); else end(result?.length ? result : [{type:'process-crash',message:`Process exited (${signal ?? code})${output ? ': ' + output.slice(0, 4000) : ''}`}]); });
}); }
function escapeHtml(s: string) { return s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!)); }
function html(data: any): string { const embedded = JSON.stringify(data).replace(/</g,'\\u003c').replace(/>/g,'\\u003e').replace(/&/g,'\\u0026'); return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>TSX-Scope report</title><style>body{font:16px system-ui;background:#111827;color:#e5e7eb;max-width:1000px;margin:auto;padding:2rem}details{border:1px solid #475569;border-radius:6px;padding:1rem;margin:1rem 0}summary{cursor:pointer;font-weight:bold}pre{white-space:pre-wrap;overflow-wrap:anywhere}input,button{font:inherit;padding:.5rem} :focus-visible{outline:3px solid #38bdf8}</style></head><body><h1>TSX-Scope</h1><p>Run ${escapeHtml(data.run.id)} · ${data.result.success ? '[PASS]' : '[FAIL]'}</p><label>Search <input id="search" type="search"></label> <button id="expand">Expand all</button> <button id="collapse">Collapse all</button><main id="report"></main><script type="application/json" id="tsx-scope-log-data">${embedded}</script><script>const data=JSON.parse(document.getElementById('tsx-scope-log-data').textContent),report=document.getElementById('report');for(const [key,content] of Object.entries({summary:data.summary,changes:data.changes,analysis:data.confidence,selection:data.selection,suites:data.events,warnings:data.warnings,result:data.result})){const d=document.createElement('details');d.id=key;d.open=['summary','selection','result'].includes(key);const s=document.createElement('summary');s.textContent=key.toUpperCase();const p=document.createElement('pre');p.textContent=JSON.stringify(content,null,2);d.append(s,p);report.append(d)}document.getElementById('search').addEventListener('input',e=>{const q=e.target.value.toLowerCase();for(const d of report.children){d.hidden=!!q&&!d.textContent.toLowerCase().includes(q);if(q&&!d.hidden)d.open=true}});document.getElementById('expand').onclick=()=>{for(const d of report.children)d.open=true};document.getElementById('collapse').onclick=()=>{for(const d of report.children)d.open=false};</script></body></html>`; }
async function main() {
  validate(); if (!command || !['run','serial','affected','check'].includes(command)) throw new Error('Usage: tsx-scope <run --all|serial|affected|check> [options]');
  if (command === 'run' && !has('--all') && !has('--files')) throw new Error('run requires --all or --files');
  const root = path.resolve(value('--root') ?? process.cwd()), timeout = Number(value('--timeout') ?? 20000);
  if (!Number.isInteger(timeout) || timeout <= 0) throw new Error('--timeout must be a positive integer');
  const workerOption = value('--max-workers');
  const maxWorkers = workerOption === undefined ? (command === 'serial' ? 1 : Math.max(1, Math.min(8, availableParallelism()))) : Number(workerOption);
  if (!Number.isSafeInteger(maxWorkers) || maxWorkers <= 0) throw new Error('--max-workers must be a positive integer');
  if (command === 'serial' && maxWorkers !== 1) throw new Error('serial requires --max-workers 1');
  const started = new Date(), id = started.toISOString().replace(/[-:]/g,'').replace(/T/,'-').slice(0,15) + '-' + randomBytes(3).toString('hex');
  const files = value('--files')?.split(',').map(x => x.trim()).filter(Boolean) ?? await discover(path.join(root,'tests'),root);
  for (const f of files) if (!existsSync(path.resolve(root,f))) throw new Error(`Suite not found: ${f}`);
  const warnings: string[] = [], changed = command === 'affected' && !has('--full') ? changes(root,value('--base')) : [];
  // Until dependency analysis is complete, never narrow the authoritative discovered set.
  if (command === 'affected' && !has('--full')) warnings.push('Dependency analysis is not implemented; falling back to all discovered suites.');
  if (command === 'check') warnings.push('Catalog validation is not implemented; verification is incomplete.');
  if (!files.length) warnings.push('No suites discovered; verification is incomplete.');
  const incomplete = command === 'check' || files.length === 0;
  const selection = files.map(file => ({ suite:file, selected:true, reasons:[command === 'affected' && !has('--full') ? 'FALLBACK' : 'FULL_SUITE'], evidence:[], uncertainties:command === 'affected' && !has('--full') ? ['INCOMPLETE_GRAPH'] : [], impactConfidence:0, analysisCompleteness:0, confidenceLevel:'UNKNOWN', fallback:command === 'affected' && !has('--full') }));
  const events: (ExecutionEvent & { id:number; timestamp:string; suite?:string; runId:string })[] = [];
  const emit = (event: ExecutionEvent, suite?: string) => events.push({ ...event, suite, id:events.length+1, timestamp:new Date().toISOString(), runId:id });
  emit({type:'command-start'});
  const executing = !has('--print') && !has('--dry-run') && command !== 'check';
  let interrupted = false;
  if (executing) {
    const failureTypes = new Set(['test-fail', 'hook-fail', 'timeout', 'process-crash']);
    const execution = await schedule(files.length, maxWorkers, has('--fail-fast'),
      index => runSuite(root, files[index], timeout),
      suiteEvents => suiteEvents.some(event => failureTypes.has(event.type)));
    interrupted = execution.interrupted;
    for (let i = 0; i < files.length; i++) {
      const result = execution.results[i];
      if (result) for (const event of result) emit(event, files[i]);
      else emit({ type: 'suite-skipped', message: 'Not started due to fail-fast' }, files[i]);
    }
    if (interrupted) warnings.push('Fail-fast interrupted execution; some selected suites were not started.');
  }
  const count = (type:string) => events.filter(e => e.type === type).length;
  const failed = count('test-fail') + count('hook-fail') + count('timeout') + count('process-crash');
  emit({type:'command-complete'});
  const data = { schemaVersion:1, tsxScopeVersion:'0.1.0', run:{id,command,startedAt:started.toISOString()}, repository:{root}, configuration:{timeout,maxWorkers,failFast:has('--fail-fast')}, summary:{suites:files.length, suitesStarted:executing ? files.length - count('suite-skipped') : 0, suitesNotStarted:executing ? count('suite-skipped') : files.length, passed:count('test-pass'),failed,skipped:count('test-skip'),durationMs:Date.now()-started.getTime()}, confidence:{analysisCompleteness:0}, changes:changed, selection, warnings, events, result:{success:failed === 0 && !incomplete && !interrupted, incomplete:incomplete || interrupted, interrupted} };
  if (has('--save-log') && !has('--no-save-log')) { const dir = path.resolve(root,value('--log-dir') ?? '.tsx-scope/logs',started.toISOString().slice(0,10)); await mkdir(dir,{recursive:true}); const target = path.join(dir,`${id}-${command}.html`); await writeFile(target,html(data)); (data as typeof data & {report?:string}).report = target; }
  if (has('--json')) console.log(JSON.stringify(data,null,2)); else { const safe = (s:string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, '?'); console.log(`TSX-SCOPE\n\nSUMMARY\n--------------------------------------------------------------------------\nRun ID        ${id}\nSuites        ${files.length}\n\nCHANGES\n--------------------------------------------------------------------------`); for (const c of changed) console.log(`${safe(c.status)}  ${safe(c.oldPath ? c.oldPath+' -> '+c.path : c.path)}`); console.log('\nSELECTION\n--------------------------------------------------------------------------'); for (const s of selection) console.log(`[SELECT] ${safe(s.suite)}  ${s.reasons.join(', ')}`); console.log('\nRESULTS\n--------------------------------------------------------------------------'); for (const e of events.filter(e => ['test-pass','test-fail','test-skip','hook-fail','timeout','process-crash','suite-skipped'].includes(e.type))) console.log(`[${e.type === 'test-pass' ? 'PASS' : (e.type === 'test-skip' || e.type === 'suite-skipped') ? 'SKIP' : 'FAIL'}] ${safe(e.suite ?? '')} ${safe(e.test ?? e.message ?? '')}${e.error ? ' — '+safe(e.error.message) : ''}`); if (warnings.length) console.log(`\nWARNINGS\n--------------------------------------------------------------------------\n${warnings.map(safe).join('\n')}`); if ('report' in data) console.log(`\nREPORT\n--------------------------------------------------------------------------\n${safe(String(data.report))}`); console.log(`\nRESULT\n--------------------------------------------------------------------------\n[${failed ? 'FAIL' : incomplete ? 'WARN' : 'PASS'}] ${data.summary.passed} passed · ${failed} failed · ${data.summary.skipped} skipped`); }
  if (failed) process.exitCode = 1; else if (incomplete) process.exitCode = 5;
}
main().catch(error => { console.error(`TSX-Scope: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 64; });
