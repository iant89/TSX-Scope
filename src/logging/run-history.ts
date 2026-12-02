import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { compareLogEntries, readLogIndex, type LogIndexEntry } from './log-index.js';

export type RunHistoryEntry = LogIndexEntry & { href?: string };
export interface RunHistory { entries: RunHistoryEntry[]; truncated: number }

/** Most recent saved runs listed in a report; older entries are summarized, not dropped silently. */
export const historyLimit = 50;

const relativeHtml = /\.html$/i;
function safeRelative(value: string): boolean {
  return !!value && !value.includes('\\') && !value.includes(':') && !path.isAbsolute(value) && !/^[A-Za-z]:/.test(value) &&
    !value.split('/').some(part => part === '' || part === '.') && relativeHtml.test(value);
}

/**
 * Resolve an index entry's report only when it stays inside the log directory and
 * is an existing regular file; otherwise the entry is listed without a link.
 */
async function linkTarget(logDirectory: string, reportPath: string, relative: string): Promise<string | undefined> {
  if (!safeRelative(relative)) return undefined;
  const target = path.resolve(logDirectory, relative);
  let resolvedTarget: string, resolvedDirectory: string;
  try {
    [resolvedTarget, resolvedDirectory] = await Promise.all([realpath(target), realpath(logDirectory)]);
    if (!resolvedTarget.startsWith(resolvedDirectory + path.sep)) return undefined;
    if (!(await lstat(resolvedTarget)).isFile()) return undefined;
  } catch { return undefined; }
  return path.relative(path.dirname(reportPath), resolvedTarget).split(path.sep).join('/');
}

/** Prior saved runs for one report, newest first, excluding the report's own run. */
export async function collectRunHistory(logDirectory: string, reportPath: string, currentRunId: string): Promise<RunHistory> {
  const entries: RunHistoryEntry[] = [];
  let truncated = 0;
  for (const entry of (await readLogIndex(logDirectory)).sort(compareLogEntries)) {
    if (entry.runId === currentRunId) continue;
    if (entries.length >= historyLimit) { truncated++; continue; }
    const href = await linkTarget(logDirectory, reportPath, entry.path);
    entries.push(href ? { ...entry, href } : { ...entry });
  }
  return { entries, truncated };
}
