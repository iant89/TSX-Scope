import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';

export interface GitChange { status: string; path: string; oldPath?: string }
export class GitError extends Error {}
/** Porcelain conflict pairs and name-status U represent unmerged index entries. */
export function isUnmergedStatus(status: string): boolean {
  return ['DD','AU','UD','UA','DU','AA','UU'].includes(status) || /^U[0-9]*$/.test(status);
}

/** Parse Git's NUL-delimited porcelain v1 output, including the reversed rename pair. */
export function parsePorcelain(output: string): GitChange[] {
  if (!output) return [];
  const tokens = output.split('\0');
  if (tokens.pop() !== '') throw new GitError('Malformed Git status output: missing NUL terminator');
  const result: GitChange[] = [];
  for (let i = 0; i < tokens.length;) {
    const entry = tokens[i++];
    if (entry.length < 4 || entry[2] !== ' ') throw new GitError('Malformed Git status entry');
    const status = entry.slice(0,2).trim(), file = entry.slice(3);
    if (!status || !file) throw new GitError('Malformed Git status entry');
    if (/[RC]/.test(status)) {
      const oldPath = tokens[i++]; if (!oldPath) throw new GitError('Malformed Git rename or copy entry');
      result.push({status,path:file,oldPath});
    } else result.push({status,path:file});
  }
  return result;
}

/** Parse NUL-delimited diff --name-status output, including rename/copy scores. */
export function parseNameStatus(output: string): GitChange[] {
  if (!output) return [];
  const tokens = output.split('\0');
  if (tokens.pop() !== '') throw new GitError('Malformed Git diff output: missing NUL terminator');
  const result: GitChange[] = [];
  for (let i = 0; i < tokens.length;) {
    const status = tokens[i++], first = tokens[i++];
    if (!status || !first || !/^[ACDMRTUXB][0-9]*$/.test(status)) throw new GitError('Malformed Git diff entry');
    if (/^[RC]/.test(status)) {
      const destination = tokens[i++]; if (!destination) throw new GitError('Malformed Git rename or copy entry');
      result.push({status,path:destination,oldPath:first});
    } else result.push({status,path:first});
  }
  return result;
}

function invoke(root: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd: root, encoding:'utf8', maxBuffer:32 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new GitError((result.stderr || result.error?.message || 'Git command failed').trim());
  return result.stdout;
}

/** Returns paths relative to the actual Git repository root, even for nested project roots. */
export function discoverChanges(projectRoot: string, base?: string): { gitRoot: string; changes: GitChange[]; submodules: string[]; hiddenIndexPaths: string[] } {
  if (base?.startsWith('-')) throw new GitError('Git base must not start with a dash');
  const gitRoot = realpathSync(invoke(projectRoot,['rev-parse','--show-toplevel']).replace(/\r?\n$/, ''));
  // Git reports submodules as gitlinks, not their individual nested changes.
  // Inventory current and committed gitlinks so their presence cannot silently
  // certify scope, including staged deletions and base-side removals.
  const submodules = new Set<string>();
  function collectGitlinks(output: string): void {
    if (!output) return;
    const records = output.split('\0');
    if (records.pop() !== '') throw new GitError('Malformed Git tree output');
    for (const record of records) {
      const tab = record.indexOf('\t');
      if (tab < 0) throw new GitError('Malformed Git tree entry');
      if (record.startsWith('160000 ')) submodules.add(record.slice(tab + 1));
    }
  }
  collectGitlinks(invoke(gitRoot,['ls-files','--stage','-z']));
  const head = spawnSync('git',['rev-parse','--verify','--quiet','HEAD^{tree}'],{cwd:gitRoot,encoding:'utf8'});
  if (head.error || (head.status !== 0 && head.status !== 1)) throw new GitError(head.stderr || head.error?.message || 'Cannot inspect Git HEAD');
  if (head.status === 0) collectGitlinks(invoke(gitRoot,['ls-tree','-r','-z','HEAD']));
  if (base) collectGitlinks(invoke(gitRoot,['ls-tree','-r','-z',base]));
  const sortedSubmodules = [...submodules].sort();
  // Lowercase tags from -v indicate assume-unchanged; S/s indicates
  // skip-worktree. Both can hide working-tree edits from porcelain status.
  const flags = invoke(gitRoot,['ls-files','-v','-z']);
  const hiddenIndexPaths = new Set<string>();
  if (flags) {
    const records = flags.split('\0');
    if (records.pop() !== '') throw new GitError('Malformed Git index flags');
    for (const record of records) {
      if (record.length < 3 || record[1] !== ' ') throw new GitError('Malformed Git index flag entry');
      const tag = record[0];
      if (tag === 'S' || (tag >= 'a' && tag <= 'z')) hiddenIndexPaths.add(record.slice(2));
    }
  }
  const sortedHiddenPaths = [...hiddenIndexPaths].sort();
  const diffOptions = ['--name-status','-z','--find-renames','--find-copies','--find-copies-harder','--no-ext-diff','--no-textconv'];
  if (base) {
    const committed = parseNameStatus(invoke(gitRoot,['diff',...diffOptions,`${base}...HEAD`,'--']));
    const working = parsePorcelain(invoke(gitRoot,['status','--porcelain=v1','-z','--untracked-files=all','--find-renames','--ignore-submodules=none']));
    const byPath = new Map(committed.map(change => [change.path,change]));
    for (const change of working) {
      const existing = byPath.get(change.path);
      if (!existing) { committed.push(change); byPath.set(change.path,change); continue; }
      // Keep committed and working records when they differ, retaining both
      // rename sources and deletion evidence rather than silently losing one.
      if (existing.status !== change.status || existing.oldPath !== change.oldPath) committed.push(change);
    }
    return {gitRoot,changes:committed,submodules:sortedSubmodules,hiddenIndexPaths:sortedHiddenPaths};
  }
  const changes = parsePorcelain(invoke(gitRoot,['status','--porcelain=v1','-z','--untracked-files=all','--find-renames','--ignore-submodules=none']));
  // Porcelain status reports a staged copy as an addition. Enrich it using the
  // staged diff, preserving the worktree status column if the copy was edited.
  const copies = parseNameStatus(invoke(gitRoot,['diff','--cached',...diffOptions,'--'])).filter(change => change.status.startsWith('C'));
  const copyByPath = new Map(copies.map(copy => [copy.path,copy]));
  for (const change of changes) {
    const copy = copyByPath.get(change.path);
    if (copy && change.status.startsWith('A')) { change.status = 'C' + change.status.slice(1); change.oldPath = copy.oldPath; }
  }
  return {gitRoot,changes,submodules:sortedSubmodules,hiddenIndexPaths:sortedHiddenPaths};
}
