#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { schedule } from './runner/scheduler.js';
import { compareShadow, observeRuntimeCatalog } from './selection/shadow.js';
import { ConfigurationError, resolveConfiguration } from './config/config.js';
import { discoverSuites } from './catalog/discover.js';
import { discoverChanges, GitError, isUnmergedStatus } from './git/changes.js';
import type { ExecutionEvent } from './index.js';
import type { ImpactAnalysis } from './analysis/impact.js';
import type { SuiteMetadata } from './catalog/validator.js';
import { EventBus } from './events/event-bus.js';
import { renderJson } from './reporting/json-reporter.js';
import { renderFatal, renderTerminal } from './reporting/terminal-reporter.js';
import { renderHtml } from './reporting/html-reporter.js';
import type { RunReport } from './reporting/report.js';
import { recordLogIndex, type LogIndexEntry } from './logging/log-index.js';
import { collectRunHistory, historyLimit } from './logging/run-history.js';
import { openReport } from './logging/open-log.js';

const args = process.argv.slice(2), command = args.shift();
const allowed = new Set(['--all','--full','--dry-run','--print','--audit','--json','--save-log','--no-save-log','--open-log','--no-open-log','--no-cache','--cache-dir','--root','--config','--timeout','--suite-timeout','--base','--files','--log-dir','--no-color','--max-workers','--fail-fast','--debug']);
function value(flag: string): string | undefined { const i = args.indexOf(flag); if (i < 0) return undefined; if (!args[i+1] || args[i+1].startsWith('--')) throw new Error(`${flag} requires a value`); return args[i+1]; }
function has(flag: string) { return args.includes(flag); }
function validate() { for (let i = 0; i < args.length; i++) { const a = args[i]; if (!allowed.has(a)) throw new Error(`Unknown option: ${a}`); if (['--root','--config','--timeout','--suite-timeout','--base','--files','--log-dir','--cache-dir','--max-workers'].includes(a)) { if (!args[i+1] || args[i+1].startsWith('--')) throw new Error(`${a} requires a value`); i++; } } }
function runSuite(root: string, file: string, timeout: number, suiteTimeout: number, expected?: SuiteMetadata, execution?: {aliases: Record<string,string>}, tsconfig?: string): Promise<ExecutionEvent[]> {
  return new Promise(resolve => {
    const worker = fileURLToPath(new URL('./worker.js', import.meta.url));
    const aliases = Object.fromEntries(Object.entries(execution?.aliases ?? {}).map(([key, value]) => [key, pathToFileURL(path.resolve(root, value)).href]));
    const child = spawn(process.execPath, ['--import',import.meta.resolve('tsx'),worker,path.resolve(root,file),String(timeout),...(expected ? [JSON.stringify(expected)] : [])], { cwd:root, stdio:['ignore','pipe','pipe','ipc'], env: {...process.env, ...(tsconfig ? {TSX_TSCONFIG_PATH:path.resolve(root,tsconfig)} : {}), TSX_SCOPE_ALIASES:JSON.stringify(aliases)} });
    const events: ExecutionEvent[] = [];
    let output = '', done = false, completed = false, hardTimeout = false, timedOperation = false;
    let activeTest: string | undefined;
    child.stdout!.on('data', d => { if (output.length < 4000) output += String(d).slice(0,4000 - output.length); });
    child.stderr!.on('data', d => { if (output.length < 4000) output += String(d).slice(0,4000 - output.length); });
    child.on('message', (message: unknown) => {
      if (!message || typeof message !== 'object') return;
      const payload = message as {kind?: string; event?: ExecutionEvent};
      if (payload.kind === 'event' && payload.event && typeof payload.event.type === 'string') {
        events.push(payload.event);
        if (payload.event.type === 'test-start') activeTest = payload.event.test;
        else if (payload.event.type === 'test-pass' || payload.event.type === 'test-fail') activeTest = undefined;
        if (payload.event.type === 'timeout') { timedOperation = true; child.kill('SIGKILL'); }
      } else if (payload.kind === 'complete') completed = true;
    });
    const timer = setTimeout(() => { hardTimeout = true; child.kill('SIGKILL'); }, suiteTimeout);
    const end = () => { if (done) return; done = true; clearTimeout(timer); resolve(events); };
    child.on('error', error => { events.push({type:'process-crash',error:{name:error.name,message:error.message}}); end(); });
    child.on('close', (code, signal) => {
      if (hardTimeout && !timedOperation) {
        const message = `Suite exceeded hard timeout of ${suiteTimeout}ms`;
        if (activeTest !== undefined) events.push({type:'test-fail',test:activeTest,error:{name:'TimeoutError',message}});
        events.push({type:'timeout',test:activeTest,message});
      }
      else if (!timedOperation && !hardTimeout && (!completed || code !== 0) && !events.some(e => e.type === 'process-crash')) events.push({type:'process-crash',message:`Process exited (${signal ?? code})${output ? ': ' + output : ''}`});
      end();
    });
  });
}
async function main() {
  validate(); if (!command || !['run','serial','affected','check'].includes(command)) throw new Error('Usage: tsx-scope <run --all|serial|affected|check> [options]');
  if (command === 'affected' && has('--files')) throw new Error('affected does not accept --files: restricting candidate suites would make fallback unsafe');
  if (command === 'check' && has('--files')) throw new Error('check validates the entire catalog and does not accept --files');
  if (command === 'run' && !has('--all') && !has('--files')) throw new Error('run requires --all or --files');
  const resolved = await resolveConfiguration(process.cwd(), value('--root'), value('--config'));
  const { root, config, configFile } = resolved;
  const timeout = Number(value('--timeout') ?? config.timeout);
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2_147_483_647) throw new Error('--timeout must be an integer between 1 and 2147483647');
  const suiteTimeoutOption = value('--suite-timeout') ?? (config.execution?.suiteTimeout === undefined ? undefined : String(config.execution.suiteTimeout));
  const suiteTimeout = Number(suiteTimeoutOption ?? timeout);
  if (!Number.isSafeInteger(suiteTimeout) || suiteTimeout <= 0 || suiteTimeout > 2_147_483_647) throw new Error('--suite-timeout must be an integer between 1 and 2147483647');
  const workerOption = value('--max-workers');
  const maxWorkers = workerOption === undefined ? (command === 'serial' ? 1 : Math.max(1, Math.min(8, availableParallelism()))) : Number(workerOption);
  if (!Number.isSafeInteger(maxWorkers) || maxWorkers <= 0) throw new Error('--max-workers must be a positive integer');
  if (command === 'serial' && maxWorkers !== 1) throw new Error('serial requires --max-workers 1');
  const started = new Date(), id = started.toISOString().replace(/[-:]/g,'').replace(/T/,'-').slice(0,15) + '-' + randomBytes(3).toString('hex');
  const explicitFiles = value('--files')?.split(',').map(x => x.trim()).filter(Boolean);
  const discovered = !explicitFiles || config.tests.fullSuite || command === 'check' ? await discoverSuites(root, config.tests) : [];
  const catalog = command === 'check' || config.tests.fullSuite ? await (await import('./catalog/validator.js')).validateCatalog(root, discovered, config.tests.fullSuite) : undefined;
  const catalogErrors = catalog?.diagnostics.filter(d => d.code !== 'MISSING_FULL_SUITE') ?? [];
  if (explicitFiles && config.tests.fullSuite && catalog?.registeredSuites) {
    for (const file of explicitFiles) {
      const relative = path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
      if (!catalog.registeredSuites.includes(relative)) {
        const diagnostic = {code:'OUTSIDE_FULL_SUITE', path:file, message:'Selected file is not registered in the full-suite manifest'};
        catalogErrors.push(diagnostic); catalog.diagnostics.push(diagnostic);
      }
    }
  }
  const files = explicitFiles ?? (catalog && !catalogErrors.length && catalog.registeredSuites ? catalog.registeredSuites : discovered);
  if (!catalogErrors.length) for (const f of files) if (!existsSync(path.resolve(root,f))) throw new Error(`Suite not found: ${f}`);
  const base = value('--base') ?? config.git.defaultBase;
  if (base?.startsWith('-')) throw new ConfigurationError('Git base must not start with a dash');
  const git = command === 'affected' && !catalogErrors.length ? discoverChanges(root,base) : undefined;
  const warnings: string[] = [];
  // Each warning is recorded in the report and, once the event bus exists, emitted as a `warning` event.
  let emitWarning: ((message: string) => void) | undefined;
  const warn = (message: string) => { warnings.push(message); emitWarning?.(message); };
  // TSX-Scope's own state is not a project input. Ignore it so cache/log
  // writes cannot feed back into affected-scope verification.
  const projectPrefix = path.relative(git?.gitRoot ?? root, root).split(path.sep).join('/');
  const stateDirectory = [projectPrefix, '.tsx-scope'].filter(Boolean).join('/');
  const isInternalState = (gitPath: string) => gitPath === stateDirectory || gitPath.startsWith(stateDirectory + '/');
  const allChanges = git?.changes ?? [];
  const changed = allChanges.flatMap(change => {
    const currentPath = isInternalState(change.path), oldPath = change.oldPath ? isInternalState(change.oldPath) : false;
    if (currentPath && oldPath) return [];
    if (currentPath) {
      // A rename into state still removes a project source. A copy does not.
      return change.oldPath && change.status.includes('R') ? [{status:'D', path:change.oldPath}] : [];
    }
    // A rename/copy out of state introduces an ordinary project path; the
    // state-side source is not a project input.
    if (oldPath) return [{status:'A', path:change.path}];
    return [change];
  });
  if (changed.length !== allChanges.length || changed.some((change, index) => change !== allChanges[index])) warn('TSX-Scope state-directory changes were excluded from affected scope.');
  const projectRoot = realpathSync(root);
  const outsideChanges = git ? changed.flatMap(change => [change.path, ...(change.oldPath && change.status.includes('R') ? [change.oldPath] : [])]).filter(gitPath => {
    const relative = path.relative(projectRoot, path.resolve(git.gitRoot, gitPath));
    return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  }) : [];
  const scopeReasons: string[] = [];
  if (command === 'affected') {
    if (!config.tests.fullSuite) scopeReasons.push('MISSING_FULL_SUITE');
    if (catalogErrors.length) scopeReasons.push('CATALOG_ERROR');
    if (!files.length) scopeReasons.push('NO_SUITES');
    if (outsideChanges.length) scopeReasons.push('OUTSIDE_ROOT_CHANGE');
    if (changed.some(change => isUnmergedStatus(change.status))) scopeReasons.push('UNMERGED_CHANGE');
    if (git?.submodules.length) scopeReasons.push('SUBMODULE_SCOPE_UNVERIFIED');
    if (git?.hiddenIndexPaths.length) scopeReasons.push('HIDDEN_INDEX_CHANGES_POSSIBLE');
  }
  if (git && path.relative(git.gitRoot, projectRoot)) warn('Project root is nested within the Git repository; changes outside the project root are reported but its suite discovery cannot cover them.');
  // Until dependency analysis is complete, never narrow the authoritative discovered set.
  if (command === 'affected' && !has('--full')) warn('Analysis is incomplete; falling back to all candidate suites.');
  if (command === 'check') warn('Full-suite execution and report count have not been verified; verification is incomplete.');
  if (catalog?.diagnostics.some(d => d.code === 'MISSING_FULL_SUITE')) warn('Configure tests.fullSuite to validate full-suite registration.');
  if (!config.tests.fullSuite && command !== 'check') warn('No full-suite manifest configured; discovered scope is not authoritative.');
  if (catalogErrors.length && command !== 'check') warn('Catalog validation failed; no suites were started.');
  if (outsideChanges.length) warn('Changes outside the project root cannot be covered by the configured suite scope; verification is incomplete.');
  if (git?.hiddenIndexPaths.length) warn('Git assume-unchanged or skip-worktree flags may hide changes; change scope is unverified.');
  if (git?.submodules.length) warn('Git submodules are not analyzed recursively; change scope is unverified.');
  if (changed.some(change => isUnmergedStatus(change.status))) warn('Unmerged Git entries make change scope unverified.');
  if (!files.length) warn('No suites discovered; verification is incomplete.');
  let incomplete = command === 'check' || files.length === 0 || catalogErrors.length > 0 || scopeReasons.length > 0;
  const defaultSelection = files.map(file => ({ suite:file, selected:true, reasons:[command === 'affected' && !has('--full') ? 'FALLBACK' : explicitFiles ? 'EXPLICIT_FILES' : 'FULL_SUITE'], evidence:[], uncertainties:command === 'affected' && !has('--full') ? [{code:'INCOMPLETE_GRAPH',message:'Analysis incomplete'}] : [], impactConfidence:0, analysisCompleteness:0, confidenceLevel:'UNKNOWN', fallback:command === 'affected' && !has('--full') }));
  let impact: ImpactAnalysis | undefined;
  if (command === 'affected' && !has('--full') && !catalogErrors.length) {
    try { impact = await (await import('./analysis/impact.js')).analyzeImpact(root, files, changed, git?.gitRoot, config.resolver?.tsconfig, {catalogValidated:Boolean(config.tests.fullSuite && catalog?.registeredSuites && !catalogErrors.length),scopeVerified:scopeReasons.length === 0,submodules:git?.submodules,hiddenIndexPaths:git?.hiddenIndexPaths}, {enabled:!has('--no-cache') && config.cache.enabled, directory:value('--cache-dir') ?? config.cache.directory}); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warn(`Analysis failed; full candidate fallback retained: ${message}`);
      for (const item of defaultSelection) item.uncertainties.push({code:'ANALYSIS_ERROR',message});
    }
  }
  const selection = impact?.selection ?? defaultSelection;
  const bus = new EventBus(id);
  const events = bus.events;
  const emit = (event: ExecutionEvent, suite?: string) => bus.emit(event, suite);
  emit({type:'command-start'});
  // Resolved settings are recorded at DEBUG level so they are available without changing normal output.
  emit({type:'debug', message:`Root: ${root}`});
  emit({type:'debug', message:`Configuration file: ${configFile ?? 'none (defaults)'}`});
  emit({type:'debug', message:`Timeouts: test ${timeout} ms, suite ${suiteTimeout} ms; workers: ${maxWorkers}`});
  emit({type:'debug', message:`TypeScript configuration: ${config.resolver?.tsconfig ?? 'discovered'}`});
  // Discovered candidates are announced before analysis or execution so every run records its scope.
  const discoverySource = explicitFiles ? 'explicit --files' : catalog && !catalogErrors.length && catalog.registeredSuites ? 'full-suite manifest' : 'directory discovery';
  for (const file of files) emit({type:'suite-discovered', message:`Candidate suite from ${discoverySource}`}, file);
  emitWarning = message => emit({type:'warning', message});
  for (const message of warnings) emitWarning(message);
  if (command === 'affected' && !has('--full') && !catalogErrors.length) {
    for (const change of changed) emit({type:'change-discovered', message:`${change.status} ${change.oldPath ? change.oldPath + ' -> ' : ''}${change.path}`});
    emit({type:'analysis-start'});
    if (impact) {
      for (const uncertainty of impact.analysis.uncertainties) emit({type:'analysis-warning',message:`${uncertainty.code}: ${uncertainty.message}`}, uncertainty.path);
      emit({type:'analysis-complete',message:`${impact.analysis.filesAnalyzed} files analyzed; completeness ${impact.analysis.completeness}%`});
    } else emit({type:'analysis-error',message:'Analysis failed; using full candidate fallback'});
    emit({type:'fallback-start',message:'Selecting all candidate suites'});
    for (const entry of selection) emit({type:'suite-selected',message:entry.reasons.join(', ')},entry.suite);
    emit({type:'fallback-complete',message:`${selection.length} candidate suites selected`});
  }
  for (const diagnostic of catalogErrors) emit({ type:'error', message:`${diagnostic.code}: ${diagnostic.message}` }, diagnostic.path);
  const requestedExecution = !has('--print') && !has('--dry-run') && command !== 'check';
  const executing = requestedExecution && !catalogErrors.length;
  let interrupted = false;
  let completedSuites = 0;
  if (executing) {
    const failureTypes = new Set(['test-fail', 'hook-fail', 'timeout', 'process-crash', 'catalog-runtime-error']);
    const execution = await schedule(files.length, maxWorkers, has('--fail-fast'),
      index => runSuite(root, files[index], timeout, suiteTimeout, catalog?.suites.find(suite => suite.path === path.relative(root, path.resolve(root, files[index])).split(path.sep).join('/')), config.execution, config.resolver?.tsconfig),
      suiteEvents => suiteEvents.some(event => failureTypes.has(event.type)));
    interrupted = execution.interrupted;
    for (let i = 0; i < files.length; i++) {
      const result = execution.results[i];
      if (result) {
        for (const event of result) emit(event, files[i]);
        for (const event of result.filter(event => event.type === 'catalog-runtime-error')) {
          const diagnostic = {code:'RUNTIME_MANIFEST_MISMATCH',path:files[i],message:event.message ?? 'Runtime suite metadata mismatch'};
          catalogErrors.push(diagnostic); catalog?.diagnostics.push(diagnostic);
          if (command === 'affected' && !scopeReasons.includes('CATALOG_ERROR')) scopeReasons.push('CATALOG_ERROR');
          incomplete = true;
        }
        if (!result.some(event => event.type === 'timeout' || event.type === 'process-crash' || event.type === 'catalog-runtime-error')) { completedSuites++; emit({type:'suite-complete'}, files[i]); }
      } else emit({ type: 'suite-skipped', message: 'Not started due to fail-fast' }, files[i]);
    }
    if (interrupted) warn('Fail-fast interrupted execution; some selected suites were not started.');
  }
  const fullSuiteExecution = Boolean(config.tests.fullSuite && !explicitFiles && executing);
  const suiteVerification = fullSuiteExecution ? { expected:files.length, completed:completedSuites, verified:completedSuites === files.length && files.length > 0 } : undefined;
  if (suiteVerification && !suiteVerification.verified) {
    incomplete = true;
    warn(`Full-suite process count incomplete: ${completedSuites} of ${files.length} suites reported completion.`);
  }
  const count = (type:string) => events.filter(e => e.type === type).length;
  const failed = count('test-fail');
  const executionErrors = count('hook-fail') + count('timeout') + count('process-crash');
  const abortedSuites = count('timeout') + count('process-crash');
  if (abortedSuites) { incomplete = true; warn('Some suites terminated before completing; later tests in those suites may not have run.'); }
  if (impact) impact.analysis.narrowingAudit.runtimeObservations = observeRuntimeCatalog({
    suites:files, events, executed:executing, completedSuites,
    catalogConfigured:Boolean(config.tests.fullSuite), scopeVerified:scopeReasons.length === 0,
  });
  if (impact) impact.analysis.narrowingAudit.comparison = compareShadow({
    suites:files, audit:impact.analysis.narrowingAudit, events, executed:executing,
    completedSuites, scopeVerified:scopeReasons.length === 0, catalogErrors:catalogErrors.length,
  });
  const success = failed === 0 && executionErrors === 0 && !catalogErrors.length && !incomplete && !interrupted;
  emit({type:'summary',message:`${count('test-pass')} passed, ${failed} failed, ${count('test-skip')} skipped`});
  emit({type:'result',message:success ? 'PASS' : failed || executionErrors || catalogErrors.length ? 'FAIL' : 'INCOMPLETE'});
  emit({type:'command-complete'});
  const saveFlagAt = Math.max(args.lastIndexOf('--save-log'), args.lastIndexOf('--no-save-log'));
  const openFlagAt = Math.max(args.lastIndexOf('--open-log'), args.lastIndexOf('--no-open-log'));
  let saveLog = args.lastIndexOf('--save-log') > args.lastIndexOf('--no-save-log') ? true : has('--no-save-log') ? false : config.logging.saveHtml;
  let openRequested = args.lastIndexOf('--open-log') > args.lastIndexOf('--no-open-log') ? true : has('--no-open-log') ? false : config.logging.openAfterRun;
  // The last logging flag controls; an opener requires a report, so opening
  // implies saving unless a later --no-save-log explicitly disables both.
  if (openFlagAt > saveFlagAt && openRequested) saveLog = true;
  if (saveFlagAt > openFlagAt && !saveLog) openRequested = false;
  if (openRequested) saveLog = true;
  const logDirectory = path.resolve(root, value('--log-dir') ?? config.logging.directory);
  const data: RunReport = { schemaVersion:1, tsxScopeVersion:'0.1.0', run:{id,command,startedAt:started.toISOString()}, repository:{root,gitRoot:git?.gitRoot,submodules:git?.submodules,hiddenIndexPaths:git?.hiddenIndexPaths}, configuration:{configFile,tests:config.tests,resolver:config.resolver,execution:config.execution,timeout,maxWorkers,failFast:has('--fail-fast'),git:config.git,logging:{saveHtml:saveLog,openAfterRun:openRequested,directory:value('--log-dir') ?? config.logging.directory},cache:{enabled:!has('--no-cache') && config.cache.enabled,directory:value('--cache-dir') ?? config.cache.directory},suiteTimeout}, summary:{suiteVerification,catalogErrors:catalogErrors.length,suites:files.length, suitesStarted:executing ? files.length - count('suite-skipped') : 0, suitesNotStarted:executing ? count('suite-skipped') : files.length, passed:count('test-pass'),failed,executionErrors,skipped:count('test-skip'),durationMs:Date.now()-started.getTime()}, confidence:{analysisCompleteness:impact?.analysis.completeness ?? 0}, changes:changed, analysis:impact?.analysis, selection, catalog, warnings, events, result:{success, incomplete:incomplete || interrupted, interrupted, ...(command === 'affected' ? {scopeVerification:{verified:scopeReasons.length === 0,reasons:scopeReasons}} : {})} };
  if (saveLog) {
    const dir = path.join(logDirectory, started.toISOString().slice(0,10));
    await mkdir(dir, {recursive:true});
    data.report = path.join(dir, `${id}-${command}.html`);
    const entry: LogIndexEntry = {
      runId: id,
      command,
      result: success ? 'PASS' : failed || executionErrors || catalogErrors.length ? 'FAIL' : 'WARN',
      timestamp: started.toISOString(),
      path: path.relative(logDirectory, data.report).split(path.sep).join('/'),
      suites: files.length,
      tests: count('test-pass') + failed + count('test-skip'),
      passed: count('test-pass'),
      failed,
      skipped: count('test-skip'),
      durationMs: data.summary.durationMs,
    };
    try {
      const update = await recordLogIndex(logDirectory, entry);
      if (update.recoveredInvalidIndex) warn(`Recovered a malformed log index; previous contents were preserved at ${update.recoveredInvalidIndex}.`);
    } catch (error) {
      warn(`Could not update the log index: ${error instanceof Error ? error.message : String(error)}`);
    }
    // Read after recording so a concurrent run's entry is included; the
    // report's own entry is filtered out by run ID.
    const history = await collectRunHistory(logDirectory, data.report, id);
    if (history.entries.length) data.history = history.entries;
    if (history.truncated > 0) data.historyTruncated = history.truncated;
    if (history.truncated > 0) warn(`Run history lists the ${historyLimit} most recent saved runs; ${history.truncated} older entries were not included.`);
  }
  if (data.report) {
    // Index warnings are already collected; write before launching a viewer so
    // the opener always receives a complete, existing report.
    await writeFile(data.report, renderHtml(data));
  }
  if (openRequested && data.report) {
    try { await openReport(data.report); }
    catch (error) {
      warn(`Could not open the HTML report: ${error instanceof Error ? error.message : String(error)}`);
      // Keep the self-contained artifact consistent with JSON/terminal output.
      await writeFile(data.report, renderHtml(data));
    }
  }
  if (has('--json')) console.log(renderJson(data));
  else console.log(renderTerminal(data, { audit: has('--audit'), debug: has('--debug'), width: process.stdout.columns }));
  if (catalogErrors.length) process.exitCode = 3; else if (failed || executionErrors) process.exitCode = 1; else if (incomplete) process.exitCode = 5;
}
main().catch(error => { console.error(renderFatal(error)); process.exitCode = error instanceof ConfigurationError ? 2 : error instanceof GitError ? 4 : 64; });
