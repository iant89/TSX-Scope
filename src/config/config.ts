import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import { assertCatalogPath } from '../catalog/safe-path.js';

export class ConfigurationError extends Error {}
export interface ScopeConfig {
  tests: { roots: string[]; patterns: string[]; fullSuite?: string };
  timeout: number;
  logging: { saveHtml: boolean; directory: string; openAfterRun?: boolean };
  git: { defaultBase?: string };
  resolver?: { tsconfig?: string };
  execution?: { aliases: Record<string, string>; suiteTimeout?: number };
  cache: { enabled: boolean; directory: string };
}
export interface ResolvedConfig { root: string; configFile?: string; config: ScopeConfig }
const configNames = ['tsx-scope.config.ts', 'tsx-scope.config.js', 'tsx-scope.config.mjs', 'tsx-scope.config.json'];
const defaultPatterns = ['**/*.{test,spec}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}'];

function findUp(start: string, names: string[]): string | undefined {
  let dir = start;
  while (true) {
    for (const name of names) { const file = path.join(dir, name); if (existsSync(file)) return file; }
    const parent = path.dirname(dir); if (parent === dir) return undefined; dir = parent;
  }
}
function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConfigurationError(`${label} must be an object`);
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: string[], label: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new ConfigurationError(`Unsupported ${label} option: ${key}`);
}
function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some(item => typeof item !== 'string' || !item.trim())) throw new ConfigurationError(`${label} must be a non-empty array of strings`);
  return value;
}
function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new ConfigurationError(`${label} must be a non-empty string`);
  return value;
}
function parse(value: unknown): ScopeConfig {
  const input = object(value, 'Configuration'); keys(input, ['tests', 'timeout', 'logging', 'git', 'resolver', 'execution', 'cache'], 'configuration');
  const tests = input.tests === undefined ? {} : object(input.tests, 'tests'); keys(tests, ['roots', 'patterns', 'fullSuite'], 'tests');
  const logging = input.logging === undefined ? {} : object(input.logging, 'logging'); keys(logging, ['saveHtml', 'directory', 'openAfterRun'], 'logging');
  const git = input.git === undefined ? {} : object(input.git, 'git'); keys(git, ['defaultBase'], 'git');
  const execution = input.execution === undefined ? {} : object(input.execution, 'execution'); keys(execution, ['aliases', 'suiteTimeout'], 'execution');
  const aliases = execution.aliases === undefined ? {} : object(execution.aliases, 'execution.aliases');
  for (const [specifier, target] of Object.entries(aliases)) {
    if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:') || specifier === 'tsx-scope' || specifier.startsWith('tsx-scope/')) throw new ConfigurationError(`Invalid execution alias: ${specifier}`);
    if (typeof target !== 'string' || !target.trim() || path.isAbsolute(target) || target.split(/[\\/]/).includes('..')) throw new ConfigurationError(`Invalid execution alias target: ${specifier}`);
  }
  const suiteTimeout = execution.suiteTimeout;
  if (suiteTimeout !== undefined && (typeof suiteTimeout !== 'number' || !Number.isSafeInteger(suiteTimeout) || suiteTimeout <= 0 || suiteTimeout > 2_147_483_647)) throw new ConfigurationError('execution.suiteTimeout must be an integer between 1 and 2147483647');
  const resolver = input.resolver === undefined ? {} : object(input.resolver, 'resolver'); keys(resolver, ['tsconfig'], 'resolver');
  const cache = input.cache === undefined ? {} : object(input.cache, 'cache'); keys(cache, ['enabled', 'directory'], 'cache');
  if (cache.enabled !== undefined && typeof cache.enabled !== 'boolean') throw new ConfigurationError('cache.enabled must be a boolean');
  if (cache.directory !== undefined && (typeof cache.directory !== 'string' || !cache.directory.trim() || path.isAbsolute(cache.directory) || cache.directory.split(/[\\/]/).includes('..'))) throw new ConfigurationError('cache.directory must be a relative path within the root');
  const timeout = input.timeout ?? 20000;
  if (typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2_147_483_647) throw new ConfigurationError('timeout must be an integer between 1 and 2147483647');
  if (logging.saveHtml !== undefined && typeof logging.saveHtml !== 'boolean') throw new ConfigurationError('logging.saveHtml must be a boolean');
  if (logging.openAfterRun !== undefined && typeof logging.openAfterRun !== 'boolean') throw new ConfigurationError('logging.openAfterRun must be a boolean');
  const roots = tests.roots === undefined ? ['tests'] : stringArray(tests.roots, 'tests.roots');
  for (const root of roots) if (path.isAbsolute(root) || root.split(/[\\/]/).includes('..')) throw new ConfigurationError('tests.roots must be relative paths within the root');
  const patterns = tests.patterns === undefined ? defaultPatterns : stringArray(tests.patterns, 'tests.patterns');
  for (const pattern of patterns) if (path.isAbsolute(pattern) || pattern.startsWith('!') || pattern.split(/[\\/]/).includes('..')) throw new ConfigurationError('tests.patterns must be positive relative globs');
  const fullSuite = tests.fullSuite === undefined ? undefined : text(tests.fullSuite, 'tests.fullSuite');
  if (fullSuite && (path.isAbsolute(fullSuite) || fullSuite.split(/[\\/]/).includes('..'))) throw new ConfigurationError('tests.fullSuite must be a relative path within the root');
  const tsconfig = resolver.tsconfig === undefined ? undefined : text(resolver.tsconfig, 'resolver.tsconfig');
  if (tsconfig && (path.isAbsolute(tsconfig) || tsconfig.split(/[\\/]/).includes('..'))) throw new ConfigurationError('resolver.tsconfig must be a relative path within the root');
  return { tests: { roots, patterns, fullSuite }, execution: {aliases: aliases as Record<string, string>, ...(suiteTimeout === undefined ? {} : {suiteTimeout: suiteTimeout as number})}, resolver: tsconfig ? {tsconfig} : undefined, timeout, logging: { saveHtml: logging.saveHtml as boolean | undefined ?? false, openAfterRun: logging.openAfterRun as boolean | undefined ?? false, directory: logging.directory === undefined ? '.tsx-scope/logs' : text(logging.directory, 'logging.directory') }, cache: { enabled: cache.enabled as boolean | undefined ?? true, directory: cache.directory === undefined ? '.tsx-scope/cache' : text(cache.directory, 'cache.directory') }, git: { defaultBase: git.defaultBase === undefined ? undefined : text(git.defaultBase, 'git.defaultBase') } };
}

export async function resolveConfiguration(cwd: string, rootOption?: string, configOption?: string): Promise<ResolvedConfig> {
  const explicitRoot = rootOption ? path.resolve(cwd, rootOption) : undefined;
  const configFile = configOption ? path.resolve(cwd, configOption) : explicitRoot ? configNames.map(name => path.join(explicitRoot, name)).find(existsSync) : findUp(cwd, configNames);
  if (configOption && !existsSync(configFile!)) throw new ConfigurationError(`Configuration file not found: ${configFile}`);
  let root = explicitRoot;
  if (!root && configFile) root = path.dirname(configFile);
  if (!root) {
    const git = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' });
    root = git.status === 0 ? path.resolve(git.stdout.replace(/\r?\n$/, '')) : undefined;
  }
  if (!root) { const pkg = findUp(cwd, ['package.json']); root = pkg ? path.dirname(pkg) : cwd; }
  try { if (!(await stat(root)).isDirectory()) throw new Error('not a directory'); } catch { throw new ConfigurationError(`Root is not a directory: ${root}`); }
  let raw: unknown = {};
  if (configFile) {
    try {
      if (configFile.endsWith('.json')) raw = JSON.parse(await readFile(configFile, 'utf8'));
      else {
        // Configuration is trusted executable code, but its output must not corrupt JSON stdout.
        const originalWrite = process.stdout.write;
        process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
        try {
          const module = await tsImport(pathToFileURL(configFile).href, import.meta.url);
          raw = module.default;
          if (raw && typeof raw === 'object' && '__esModule' in raw && (raw as { __esModule?: boolean }).__esModule === true) raw = (raw as { default?: unknown }).default;
        } finally { process.stdout.write = originalWrite; }
      }
    } catch (error) { throw new ConfigurationError(`Cannot load configuration ${configFile}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  const config = parse(raw);
  // Adapter modules are trusted code, but an invalid or symlinked target must
  // fail configuration rather than silently loading a different module.
  for (const [specifier, target] of Object.entries(config.execution?.aliases ?? {})) {
    try {
      await assertCatalogPath(root, target);
      if (!(await stat(path.resolve(root, target))).isFile()) throw new Error('not a file');
    } catch (error) {
      throw new ConfigurationError(`Invalid execution alias target for ${specifier}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { root, configFile, config };
}
