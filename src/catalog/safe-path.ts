import { lstat } from 'node:fs/promises';
import path from 'node:path';

/** Reject symlink components below the project root for authoritative catalog paths. */
export async function assertCatalogPath(root: string, relative: string): Promise<void> {
  const absoluteRoot = path.resolve(root), target = path.resolve(absoluteRoot, relative);
  const local = path.relative(absoluteRoot, target);
  if (local === '..' || local.startsWith('..' + path.sep) || path.isAbsolute(local)) throw new Error('Path is outside the project root');
  let current = absoluteRoot;
  for (const component of local.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    if ((await lstat(current)).isSymbolicLink()) throw new Error('Symlinked catalog paths are not supported');
  }
}
