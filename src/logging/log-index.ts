import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface LogIndexEntry {
  runId: string;
  command: string;
  result: 'PASS' | 'FAIL' | 'WARN';
  timestamp: string;
  path: string;
  suites: number;
  tests: number;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
}

export interface LogIndex {
  schemaVersion: 1;
  reports: LogIndexEntry[];
}

export interface LogIndexUpdate {
  indexPath: string;
  recoveredInvalidIndex?: string;
}

const lockName = 'index.lock';
const staleLockMs = 30_000;
const lockTimeoutMs = 5_000;

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function validEntry(value: unknown): value is LogIndexEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Partial<LogIndexEntry>;
  return typeof entry.runId === 'string' && entry.runId.length > 0 &&
    typeof entry.command === 'string' && entry.command.length > 0 &&
    (entry.result === 'PASS' || entry.result === 'FAIL' || entry.result === 'WARN') &&
    typeof entry.timestamp === 'string' && Number.isFinite(Date.parse(entry.timestamp)) &&
    typeof entry.path === 'string' && entry.path.length > 0 &&
    [entry.suites, entry.tests, entry.passed, entry.failed, entry.skipped, entry.durationMs]
      .every(count => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0);
}

function parseIndex(text: string): LogIndex {
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected an object');
  const reports = (data as { reports?: unknown }).reports;
  if (!Array.isArray(reports) || reports.some(entry => !validEntry(entry))) throw new Error('Expected a reports array of valid entries');
  return { schemaVersion: 1, reports: [...reports] };
}

async function acquireLock(directory: string): Promise<string> {
  const lockPath = path.join(directory, lockName);
  const started = Date.now();
  while (true) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.close();
      return lockPath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > staleLockMs) {
          await rm(lockPath, { force: true });
          continue;
        }
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw statError;
      }
      if (Date.now() - started > lockTimeoutMs) throw new Error(`Timed out waiting for ${lockPath}`);
      await delay(10 + Math.floor(Math.random() * 20));
    }
  }
}

async function readIndex(indexPath: string): Promise<{ index: LogIndex; recoveredInvalidIndex?: string }> {
  let text: string;
  try {
    text = await readFile(indexPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { index: { schemaVersion: 1, reports: [] } };
    throw error;
  }
  try {
    return { index: parseIndex(text) };
  } catch {
    // Reports are the source of truth; preserve a malformed index and rebuild it.
    const recoveredInvalidIndex = `${indexPath}.invalid-${Date.now()}`;
    await rename(indexPath, recoveredInvalidIndex);
    return { index: { schemaVersion: 1, reports: [] }, recoveredInvalidIndex };
  }
}

/** Newest first, then run ID, so a hand-edited index still yields a stable history. */
export function compareLogEntries(a: LogIndexEntry, b: LogIndexEntry): number {
  return b.timestamp.localeCompare(a.timestamp) || a.runId.localeCompare(b.runId);
}

/**
 * Read-only view of the saved index for report generation. A missing or
 * malformed index yields no entries and is never rewritten or recovered here;
 * entries are validated individually so one bad record cannot hide the rest.
 */
export async function readLogIndex(logDirectory: string): Promise<LogIndexEntry[]> {
  try {
    const data: unknown = JSON.parse(await readFile(path.join(logDirectory, 'index.json'), 'utf8'));
    const reports = (data as { reports?: unknown } | null)?.reports;
    return Array.isArray(reports) ? reports.filter(validEntry) : [];
  } catch {
    return [];
  }
}

/**
 * Insert or replace a run's entry and atomically rewrite the log index.
 * A lock makes concurrent CLI runs preserve one another's history.
 */
export async function recordLogIndex(logDirectory: string, entry: LogIndexEntry): Promise<LogIndexUpdate> {
  await mkdir(logDirectory, { recursive: true });
  const indexPath = path.join(logDirectory, 'index.json');
  const lockPath = await acquireLock(logDirectory);
  try {
    const { index, recoveredInvalidIndex } = await readIndex(indexPath);
    const reports = index.reports.filter(report => report.runId !== entry.runId);
    reports.push(entry);
    reports.sort(compareLogEntries);
    const temporary = `${indexPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    const data: LogIndex = { schemaVersion: 1, reports };
    try {
      await writeFile(temporary, JSON.stringify(data, null, 2) + '\n', 'utf8');
      await rename(temporary, indexPath);
    } finally {
      await rm(temporary, { force: true });
    }
    return { indexPath, ...(recoveredInvalidIndex ? { recoveredInvalidIndex } : {}) };
  } finally {
    await rm(lockPath, { force: true });
  }
}