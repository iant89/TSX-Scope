import path from 'node:path';
import { lstat, readFile, readdir } from 'node:fs/promises';
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';
import { minimatch, Minimatch } from 'minimatch';
import type { Uncertainty } from './impact.js';

export interface Workspace { name: string; directory: string }
export interface WorkspaceCatalog { packages: Map<string, Workspace | null>; uncertainties: Uncertainty[] }

/** Discover declared workspaces without executing repository code. */
export async function discoverWorkspaces(root: string): Promise<WorkspaceCatalog> {
  const packages = new Map<string, Workspace | null>();
  const uncertainties: Uncertainty[] = [];
  const declarations: { source: string; patterns: string[] }[] = [];
  function addPatterns(source: string, raw: unknown): void {
    if (!Array.isArray(raw) || raw.some(p => typeof p !== 'string' || !p.trim())) {
      uncertainties.push({code:'CONFIGURATION_GAP',path:source,message:'Workspace patterns must be an array of non-empty strings'});
    } else declarations.push({source,patterns:raw as string[]});
  }
  try {
    const manifest = JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
    if (manifest?.workspaces !== undefined) addPatterns('package.json', Array.isArray(manifest.workspaces) ? manifest.workspaces : manifest.workspaces?.packages);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') uncertainties.push({code:'CONFIGURATION_GAP',path:'package.json',message:`Cannot parse workspace configuration: ${String(error)}`});
  }
  try {
    const config = parseYaml(await readFile(path.join(root,'pnpm-workspace.yaml'),'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      uncertainties.push({code:'CONFIGURATION_GAP',path:'pnpm-workspace.yaml',message:'Workspace configuration must be a mapping'});
    } else if (config.packages !== undefined) addPatterns('pnpm-workspace.yaml', config.packages);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') uncertainties.push({code:'CONFIGURATION_GAP',path:'pnpm-workspace.yaml',message:`Cannot parse workspace configuration: ${String(error)}`});
  }
  // Different managers can define different membership. Do not silently discard either declaration.
  if (declarations.length > 1) uncertainties.push({code:'CONFIGURATION_GAP',message:'Multiple workspace declarations found; package membership may depend on the package manager'});
  const positives: string[] = [], negatives: string[] = [];
  for (const {source, patterns} of declarations) for (const rawPattern of patterns) {
    const negative = rawPattern.startsWith('!');
    const pattern = (negative ? rawPattern.slice(1) : rawPattern).replace(/^\.\//,'').replace(/\/+$/,'');
    if (!pattern || pattern.includes('\\') || path.posix.isAbsolute(pattern) || pattern.split('/').includes('..')) {
      uncertainties.push({code:'CONFIGURATION_GAP',path:source,message:`Invalid workspace pattern: ${rawPattern}`}); continue;
    }
    (negative ? negatives : positives).push(pattern);
  }
  const matchers = positives.map(pattern => new Minimatch(pattern,{dot:true}));
  const visited = new Set<string>();
  async function walk(relative: string): Promise<void> {
    const absolute = path.join(root,relative);
    if (visited.has(absolute)) return; visited.add(absolute);
    try {
      const info = await lstat(absolute);
      if (info.isSymbolicLink()) { uncertainties.push({code:'CONFIGURATION_GAP',path:relative,message:'Symlinked workspace directories are not scanned'}); return; }
      if (!info.isDirectory()) return;
      const normalized = relative.split(path.sep).join('/');
      if (normalized && positives.some(pattern => minimatch(normalized,pattern,{dot:true})) && !negatives.some(pattern => minimatch(normalized,pattern,{dot:true}))) {
        try {
          const data = JSON.parse(await readFile(path.join(absolute,'package.json'),'utf8'));
          if (typeof data.name !== 'string' || !/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i.test(data.name)) uncertainties.push({code:'CONFIGURATION_GAP',path:normalized,message:'Workspace package has a missing or invalid name'});
          else if (packages.has(data.name)) { packages.set(data.name,null); uncertainties.push({code:'AMBIGUOUS_ALIAS',path:normalized,message:`Multiple workspaces declare ${data.name}`}); }
          else packages.set(data.name,{name:data.name,directory:absolute});
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') uncertainties.push({code:'CONFIGURATION_GAP',path:normalized,message:`Cannot parse workspace package.json: ${String(error)}`});
        }
      }
      const entries = await readdir(absolute,{withFileTypes:true});
      for (const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))) {
        if (['node_modules','.git','.tsx-scope'].includes(entry.name)) continue;
        const child = relative ? path.join(relative,entry.name) : entry.name;
        const candidate = child.split(path.sep).join('/');
        if (!matchers.some(matcher => matcher.match(candidate,true))) continue;
        if (entry.isDirectory() || entry.isSymbolicLink()) await walk(child);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') uncertainties.push({code:'CONFIGURATION_GAP',path:relative,message:`Cannot inspect workspace path: ${String(error)}`});
    }
  }
  if (positives.length) await walk('');
  return {packages,uncertainties};
}

export function workspaceName(specifier: string): string | undefined {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:') || specifier.includes('\\')) return undefined;
  const parts = specifier.split('/');
  if (specifier.startsWith('@')) return parts.length >= 2 && parts[0].length > 1 && parts[1] ? `${parts[0]}/${parts[1]}` : undefined;
  return parts[0] || undefined;
}

/** Ask TypeScript to resolve an unlinked workspace as a virtual node_modules package. */
export function resolveWorkspace(root: string, workspace: Workspace, specifier: string, options: ts.CompilerOptions): string | undefined {
  const virtualBase = path.join(root,'node_modules',workspace.name);
  const moduleDir = path.join(root,'node_modules');
  const scopeDir = workspace.name.startsWith('@') ? path.dirname(virtualBase) : undefined;
  function translate(file: string): string {
    const normalized = path.resolve(file);
    const suffix = path.relative(virtualBase,normalized);
    return suffix === '' || (!suffix.startsWith('..' + path.sep) && suffix !== '..' && !path.isAbsolute(suffix)) ? path.join(workspace.directory,suffix) : normalized;
  }
  const host: ts.ModuleResolutionHost = {
    fileExists: file => ts.sys.fileExists(translate(file)),
    readFile: file => ts.sys.readFile(translate(file)),
    directoryExists: dir => {
      const normalized = path.resolve(dir);
      return normalized === moduleDir || normalized === scopeDir || !!ts.sys.directoryExists?.(translate(dir));
    },
    getCurrentDirectory: () => root,
    realpath: file => ts.sys.realpath ? ts.sys.realpath(translate(file)) : translate(file),
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
  };
  const result = ts.resolveModuleName(specifier,path.join(root,'__tsx_scope_workspace_resolver__.ts'),options,host).resolvedModule;
  if (!result) return undefined;
  const target = translate(result.resolvedFileName);
  const rel = path.relative(workspace.directory,target);
  return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) ? undefined : target;
}
