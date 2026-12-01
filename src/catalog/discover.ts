import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { minimatch } from 'minimatch';
import { ConfigurationError, type ScopeConfig } from '../config/config.js';

/** Patterns are relative to each configured test root, not the repository root. */
export async function discoverSuites(root: string, tests: ScopeConfig['tests']): Promise<string[]> {
  const found = new Set<string>();
  async function walk(dir: string, testRoot: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(absolute, testRoot);
      else if (entry.isFile()) {
        const relativeToTestRoot = path.relative(testRoot, absolute).split(path.sep).join('/');
        if (tests.patterns.some(pattern => minimatch(relativeToTestRoot, pattern, { dot: true }))) found.add(path.relative(root, absolute).split(path.sep).join('/'));
      }
    }
  }
  for (const testRoot of tests.roots) {
    const dir = path.resolve(root, testRoot);
    try { if (!(await stat(dir)).isDirectory()) throw new Error('not a directory'); }
    catch { throw new ConfigurationError(`Test root is not a directory: ${dir}`); }
    await walk(dir, dir);
  }
  return [...found].sort();
}
