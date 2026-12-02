import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { minimatch } from 'minimatch';
import { ConfigurationError, type ScopeConfig } from '../config/config.js';
import { assertCatalogPath } from './safe-path.js';

/** Patterns are relative to each configured test root, not the repository root. */
export async function discoverSuites(root: string, tests: ScopeConfig['tests']): Promise<string[]> {
  const found = new Set<string>();
  async function walk(dir: string, testRoot: string): Promise<void> {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); }
    catch (error) { throw new ConfigurationError(`Cannot read test directory ${dir}: ${error instanceof Error ? error.message : String(error)}`); }
    for (const entry of entries.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const absolute = path.join(dir, entry.name);
      // A skipped symlink could hide a suite (including a directory containing
      // suites). Fail rather than incorrectly treating discovery as complete.
      if (entry.isSymbolicLink()) throw new ConfigurationError(`Symlink encountered in test root: ${absolute}`);
      if (entry.isDirectory()) await walk(absolute, testRoot);
      else if (entry.isFile()) {
        const relativeToTestRoot = path.relative(testRoot, absolute).split(path.sep).join('/');
        if (tests.patterns.some(pattern => minimatch(relativeToTestRoot, pattern, { dot: true }))) found.add(path.relative(root, absolute).split(path.sep).join('/'));
      }
    }
  }
  for (const testRoot of tests.roots) {
    const dir = path.resolve(root, testRoot);
    try { await assertCatalogPath(root, testRoot); if (!(await stat(dir)).isDirectory()) throw new Error('not a directory'); }
    catch (error) { throw new ConfigurationError(`Invalid test root ${dir}: ${error instanceof Error ? error.message : String(error)}`); }
    await walk(dir, dir);
  }
  return [...found].sort();
}
