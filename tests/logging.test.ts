import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openerCommand, openReport } from '../src/logging/open-log.js';
import { recordLogIndex } from '../src/logging/log-index.js';

const cli = path.resolve('dist/cli.js');
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'tsx-scope-log-'));
  mkdirSync(path.join(root, 'tests'));
  const api = pathToFileURL(path.resolve('dist/index.js')).href;
  writeFileSync(path.join(root, 'tests', 'a.test.mjs'), `import {test} from ${JSON.stringify(api)}; test('ok', () => {});`);
  return root;
}
function run(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli, 'run', '--all', '--root', root, ...args], { encoding: 'utf8' });
}
function indexEntries(root: string) {
  return JSON.parse(readFileSync(path.join(root, '.tsx-scope', 'logs', 'index.json'), 'utf8')).reports;
}

test('opener selection is platform-specific and does not route POSIX paths through a shell', () => {
  assert.deepEqual(openerCommand('/tmp/a b.html', 'darwin'), { command: 'open', args: ['/tmp/a b.html'] });
  assert.deepEqual(openerCommand('/tmp/a b.html', 'linux'), { command: 'xdg-open', args: ['/tmp/a b.html'] });
  const windows = openerCommand('C:\\reports\\a b.html', 'win32');
  assert.equal(windows.command, 'cmd.exe');
  assert.deepEqual(windows.args.slice(0, 4), ['/d', '/s', '/c', 'start']);
});

test('opening a report waits for a successful launcher and rejects launch failures', async () => {
  const child = new EventEmitter() as EventEmitter & { unref(): void };
  let unrefCalls = 0;
  child.unref = () => { unrefCalls++; };
  const launch = (_command: string, _args: string[], _options: unknown) => child as never;
  const pending = openReport('/tmp/report.html', { spawn: launch as never });
  child.emit('spawn');
  child.emit('exit', 0, null);
  await pending;
  assert.equal(unrefCalls, 1);

  const missing = new EventEmitter() as EventEmitter & { unref(): void };
  missing.unref = () => {};
  const failing = openReport('/tmp/report.html', { spawn: (() => missing) as never });
  missing.emit('error', new Error('xdg-open is unavailable'));
  await assert.rejects(failing, /xdg-open is unavailable/);
});

test('saved runs update a sorted log index with report-relative paths', () => {
  const root = fixture();
  try {
    const first = run(root, '--json', '--save-log');
    assert.equal(first.status, 0, first.stderr);
    const firstReport = JSON.parse(first.stdout);
    const entries = indexEntries(root);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].runId, firstReport.run.id);
    assert.equal(entries[0].result, 'PASS');
    assert.equal(entries[0].path, path.relative(path.join(root, '.tsx-scope', 'logs'), firstReport.report).split(path.sep).join('/'));
    assert.equal(entries[0].tests, 1);
    assert.equal(entries[0].passed, 1);
    assert.ok(entries[0].durationMs >= 0);
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, '.tsx-scope', 'logs', 'index.json'), 'utf8')).schemaVersion, 1);

    const second = run(root, '--json', '--save-log', '--log-dir', 'reports');
    assert.equal(second.status, 0, second.stderr);
    const custom = JSON.parse(readFileSync(path.join(root, 'reports', 'index.json'), 'utf8')).reports;
    assert.equal(custom.length, 1);
    assert.equal(custom[0].runId, JSON.parse(second.stdout).run.id);
    assert.equal(indexEntries(root).length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('log index replaces duplicate run entries and recovers malformed JSON', async () => {
  const root = fixture();
  try {
    const dir = path.join(root, 'logs');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'index.json'), '{not json');
    const entry = { runId: 'one', command: 'run', result: 'PASS' as const, timestamp: '2026-01-01T00:00:00.000Z', path: 'one.html', suites: 1, tests: 2, passed: 2, failed: 0, skipped: 0, durationMs: 5 };
    const first = await recordLogIndex(dir, entry);
    assert.ok(first.recoveredInvalidIndex && existsSync(first.recoveredInvalidIndex));
    await recordLogIndex(dir, { ...entry, tests: 3, passed: 3 });
    const reports = JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8')).reports;
    assert.equal(reports.length, 1);
    assert.equal(reports[0].tests, 3);
    assert.equal(reports[0].passed, 3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('concurrent writers preserve all index entries', async () => {
  const root = fixture();
  try {
    const dir = path.join(root, 'logs');
    const script = path.join(root, 'write-index.mjs');
    const moduleUrl = pathToFileURL(path.resolve('dist/logging/log-index.js')).href;
    writeFileSync(script, `import { recordLogIndex } from ${JSON.stringify(moduleUrl)};
const n = Number(process.argv[2]);
await recordLogIndex(process.argv[3], {runId:'run-'+n,command:'run',result:'PASS',timestamp:new Date(1700000000000+n).toISOString(),path:'r'+n+'.html',suites:1,tests:1,passed:1,failed:0,skipped:0,durationMs:1});`);
    const writers = Array.from({ length: 8 }, (_, i) => new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, [script, String(i), dir], { stdio: 'ignore' });
      child.on('error', reject);
      child.on('exit', code => code === 0 ? resolve() : reject(new Error('writer exited ' + code)));
    }));
    await Promise.all(writers);
    const reports = JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8')).reports;
    assert.deepEqual(new Set(reports.map((r: { runId: string }) => r.runId)), new Set(Array.from({ length: 8 }, (_, i) => 'run-' + i)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('--open-log implies --save-log; an explicit later --no-save-log wins', () => {
  const root = fixture();
  try {
    const open = run(root, '--json', '--open-log');
    // The sandbox may not have a desktop opener, but the report must still be saved.
    const data = JSON.parse(open.stdout);
    assert.ok(data.report && existsSync(data.report));
    assert.ok(indexEntries(root).some((entry: { runId: string }) => entry.runId === data.run.id));

    const disabled = run(root, '--json', '--open-log', '--no-save-log');
    assert.equal(disabled.status, 0, disabled.stderr);
    assert.equal(JSON.parse(disabled.stdout).report, undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('config openAfterRun defaults to opening and validates its type', () => {
  const root = fixture();
  try {
    writeFileSync(path.join(root, 'tsx-scope.config.json'), JSON.stringify({ logging: { openAfterRun: true } }));
    const data = JSON.parse(run(root, '--json').stdout);
    assert.equal(data.configuration.logging.openAfterRun, true);
    assert.equal(data.configuration.logging.saveHtml, true);
    assert.ok(data.report && existsSync(data.report));
    const suppressed = JSON.parse(run(root, '--json', '--no-open-log').stdout);
    assert.equal(suppressed.configuration.logging.openAfterRun, false);
    assert.equal(suppressed.configuration.logging.saveHtml, false);

    writeFileSync(path.join(root, 'tsx-scope.config.json'), JSON.stringify({ logging: { openAfterRun: 'yes' } }));
    const invalid = run(root, '--json');
    assert.equal(invalid.status, 2);
    assert.match(invalid.stderr, /logging\.openAfterRun must be a boolean/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('saved HTML embeds the same log index recovery warning as JSON', () => {
  const root = fixture();
  try {
    const logDirectory = path.join(root, '.tsx-scope', 'logs');
    mkdirSync(logDirectory, { recursive: true });
    writeFileSync(path.join(logDirectory, 'index.json'), '{bad');
    const result = run(root, '--json', '--save-log');
    assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    const warning = data.warnings.find((message: string) => message.includes('Recovered a malformed log index'));
    assert.ok(warning);
    const html = readFileSync(data.report, 'utf8');
    const embedded = html.match(/<script type="application\/json" id="tsx-scope-log-data">([\s\S]*?)<\/script>/);
    assert.ok(embedded);
    assert.deepEqual(JSON.parse(embedded[1]).warnings, data.warnings);
    const index = JSON.parse(readFileSync(path.join(logDirectory, 'index.json'), 'utf8'));
    assert.equal(index.reports[0].runId, data.run.id);
    assert.ok(index.reports[0].path.endsWith('.html'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function entry(overrides: Record<string, unknown>) {
  return { runId:'run', command:'run', result:'PASS', timestamp:'2026-01-01T00:00:00.000Z', path:'2026-01-01/run-run.html', suites:1, tests:1, passed:1, failed:0, skipped:0, durationMs:1, ...overrides };
}
function writeIndex(root: string, entries: unknown[]) {
  const logs = path.join(root, '.tsx-scope', 'logs');
  mkdirSync(logs, { recursive: true });
  writeFileSync(path.join(logs, 'index.json'), JSON.stringify({ schemaVersion: 1, reports: entries }));
  return logs;
}
function embedded(reportPath: string) {
  const html = readFileSync(reportPath, 'utf8');
  return JSON.parse(html.match(/<script type="application\/json" id="tsx-scope-log-data">([\s\S]*?)<\/script>/)![1].replace(/\\u003c/g,'<').replace(/\\u003e/g,'>').replace(/\\u0026/g,'&'));
}

test('a saved report links the previous saved report from the log index', () => {
  const root = fixture(); try {
    const first = run(root, '--save-log', '--json'); assert.equal(first.status, 0, first.stderr);
    const firstData = JSON.parse(first.stdout);
    assert.equal(firstData.history, undefined, 'the first saved run has no history');
    const second = run(root, '--save-log', '--json'); assert.equal(second.status, 0, second.stderr);
    const data = JSON.parse(second.stdout);
    assert.equal(data.history.length, 1);
    assert.equal(data.history[0].runId, firstData.run.id);
    assert.equal(data.history[0].command, 'run');
    assert.equal(data.history[0].tests, 1);
    const target = path.resolve(path.dirname(data.report), data.history[0].href);
    assert.equal(target, firstData.report);
    const html = embedded(data.report);
    assert.equal(html.history[0].href, data.history[0].href);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('run history only links existing reports inside the log directory', () => {
  const root = fixture(); try {
    const logs = writeIndex(root, [
      entry({ runId: 'linkable-run', path: '2026-01-01/linkable-run-run.html' }),
      entry({ runId: 'escape-run', path: '../../outside.html' }),
      entry({ runId: 'sneaky-run', path: '2026-01-01/sneaky-run-run.html' }),
      entry({ runId: 'missing-run', path: '2026-01-01/deleted-run-run.html' }),
    ]);
    mkdirSync(path.join(logs, '2026-01-01'), { recursive: true });
    writeFileSync(path.join(root, 'outside.html'), '<html></html>');
    writeFileSync(path.join(logs, '2026-01-01', 'linkable-run-run.html'), '<html></html>');
    symlinkSync(path.join(root, 'outside.html'), path.join(logs, '2026-01-01', 'sneaky-run-run.html'));
    const result = run(root, '--save-log', '--json'); assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    const byId = Object.fromEntries(data.history.map((item: any) => [item.runId, item]));
    assert.ok(byId['linkable-run'].href, 'an existing in-directory report is linked');
    assert.equal(byId['escape-run'].href, undefined, 'a traversal path is listed without a link');
    assert.equal(byId['sneaky-run'].href, undefined, 'a symlink escaping the log directory is not linked');
    assert.equal(byId['missing-run'].href, undefined, 'a deleted report is listed without a link');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('run history lists the newest saved runs and reports the truncation', () => {
  const root = fixture(); try {
    writeIndex(root, Array.from({ length: 60 }, (_, i) => entry({
      runId: 'old-run-' + i,
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, 60 - i)).toISOString(),
    })));
    const result = run(root, '--save-log', '--json'); assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    assert.equal(data.history.length, 50);
    assert.equal(data.historyTruncated, 10);
    assert.equal(data.history[0].runId, 'old-run-0', 'newest saved run first');
    assert.ok(data.history[0].timestamp > data.history[49].timestamp, 'listed entries are ordered newest first');
    assert.ok(data.warnings.some((warning: string) => /50 most recent saved runs; 10 older entries/.test(warning)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a malformed log index yields no run history instead of failing the report', () => {
  const root = fixture(); try {
    const logs = writeIndex(root, 'not an array');
    writeFileSync(path.join(logs, 'index.json'), '{"reports":[');
    const result = run(root, '--save-log', '--json'); assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    assert.equal(data.history, undefined);
    assert.ok(existsSync(data.report));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
