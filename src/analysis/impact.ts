import path from 'node:path';
import { realpathSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { minimatch } from 'minimatch';
import { validateCatalog } from '../catalog/validator.js';
import { calculateConfidence, repositoryCompleteness, type ConfidenceCalculation } from '../selection/confidence.js';
import { discoverWorkspaces, resolveWorkspace, workspaceName } from './workspaces.js';
import { auditNarrowing, type NarrowingAudit } from '../selection/readiness.js';
import { isUnmergedStatus } from '../git/changes.js';

export interface Change { status: string; path: string; oldPath?: string }
export interface Evidence { kind: string; score: number; path: string; pattern?: string; dependencyPath?: string[] }
export interface Uncertainty { code: string; path?: string; message: string }
/** Observed traversal counts only; these do not certify graph completeness. */
export interface GraphObservations {
  filesVisited: number; filesRead: number;
  edgeDecisions: Record<string, number>;
  fileIssues: Uncertainty[];
}
export interface ImpactSelection {
  suite: string; selected: true; reasons: string[]; evidence: Evidence[]; uncertainties: Uncertainty[];
  impactConfidence: number; analysisCompleteness: number; confidenceLevel: 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN'; confidenceCalculation?: ConfidenceCalculation; graphObservations?: GraphObservations; fallback: true;
}
interface Edge { from: string; specifier: string; to?: string; decision: string }
export interface ImpactAnalysis {
  selection: ImpactSelection[];
  analysis: { filesAnalyzed: number; edges: Edge[]; uncertainties: Uncertainty[]; graphObservations: GraphObservations; narrowingAudit: NarrowingAudit; completeness: number; fallback: string };
}

/** Collects useful evidence, but intentionally never narrows the candidate suite set. */
export async function analyzeImpact(root: string, suites: string[], changes: Change[], gitRoot = root, tsconfig?: string, readiness?: {catalogValidated?: boolean; scopeVerified?: boolean; submodules?: string[]; hiddenIndexPaths?: string[]}): Promise<ImpactAnalysis> {
  const uncertainty: Uncertainty[] = [{ code:'INCOMPLETE_GRAPH', message:'Static analysis is not yet complete enough for safe selection; all candidate suites are selected.' }];
  const projectRoot = realpathSync(root), repositoryRoot = realpathSync(gitRoot);
  const originalPaths = [...new Set(changes.flatMap(c => [c.path, ...(c.oldPath && c.status.includes('R') ? [c.oldPath] : [])]))].sort();
  const pathsByProjectPath = new Map<string, string>();
  for (const gitPath of originalPaths) {
    const projectPath = path.relative(projectRoot, path.resolve(repositoryRoot, gitPath));
    if (projectPath === '..' || projectPath.startsWith('..' + path.sep) || path.isAbsolute(projectPath)) {
      uncertainty.push({code:'OUTSIDE_ROOT_CHANGE',path:gitPath,message:'Changed file lies outside the configured project root'});
    } else pathsByProjectPath.set(projectPath.split(path.sep).join('/'), gitPath);
  }
  for (const flaggedPath of readiness?.hiddenIndexPaths ?? []) uncertainty.push({code:'HIDDEN_INDEX_CHANGE',path:flaggedPath,message:'Git index flags may hide working-tree changes'});
  for (const modulePath of readiness?.submodules ?? []) uncertainty.push({code:'SUBMODULE_SCOPE',path:modulePath,message:'Git submodule contents are not recursively analyzed'});
  for (const change of changes) if (isUnmergedStatus(change.status)) uncertainty.push({code:'UNMERGED_CHANGE',path:change.path,message:'Unmerged Git entries have unresolved change content'});
  const changedPaths = [...pathsByProjectPath.keys()].sort();
  const catalog = await validateCatalog(root, suites);
  for (const d of catalog.diagnostics) if (d.code !== 'MISSING_FULL_SUITE') uncertainty.push({code:'CATALOG_GAP', path:d.path, message:`${d.code}: ${d.message}`});
  const metadata = new Map(catalog.suites.map(s => [s.path, s]));
  const configPath = tsconfig ? path.resolve(root, tsconfig) : ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json');
  let options: ts.CompilerOptions = { allowJs:true, moduleResolution:ts.ModuleResolutionKind.Node10 };
  if (configPath) {
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
    const parsed = configFile.error ? undefined : ts.parseJsonConfigFileContent(configFile.config, ts.sys, path.dirname(configPath), undefined, configPath);
    const errors = configFile.error ? [configFile.error] : parsed?.errors ?? [];
    for (const error of errors) uncertainty.push({code:'CONFIGURATION_GAP', message:ts.flattenDiagnosticMessageText(error.messageText, '\n')});
    if (parsed) options = { ...options, ...parsed.options };
  }
  const workspaces = await discoverWorkspaces(projectRoot);
  uncertainty.push(...workspaces.uncertainties);
  const cache = new Map<string, string[]>(); const filesRead = new Set<string>(); const edges: Edge[] = [];
  const relative = (file: string) => path.relative(projectRoot, file).split(path.sep).join('/');
  function inside(file: string): boolean { const rel = path.relative(projectRoot, file); return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); }
  async function imports(file: string): Promise<string[]> {
    if (cache.has(file)) return cache.get(file)!;
    const dependencies: string[] = []; cache.set(file, dependencies);
    let content: string; try { content = await readFile(path.join(root, file), 'utf8'); }
    catch (error) { uncertainty.push({code:'MISSING_SOURCE', path:file, message:String(error)}); return dependencies; }
    filesRead.add(file);
    const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
    for (const diagnostic of (source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics) uncertainty.push({code:'PARSE_FAILURE', path:file, message:ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')});
    // Record common non-module inputs without claiming this detects every API,
    // alias, platform resource, or environment dependency.
    const fsModules = new Set(['fs','node:fs','fs/promises','node:fs/promises']);
    const resourceOperations = new Set(['readFile','readFileSync','readdir','readdirSync','opendir','opendirSync','stat','statSync','lstat','lstatSync','access','accessSync','exists','existsSync','open','openSync','readlink','readlinkSync','realpath','realpathSync','createReadStream','watch','glob','globSync']);
    const resourceFunctions = new Set<string>(), resourceNamespaces = new Set<string>();
    function fsRequire(node: ts.Node | undefined): boolean {
      return !!node && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require' && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]) && fsModules.has(node.arguments[0].text);
    }
    function collectBindings(node: ts.Node): void {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && fsModules.has(node.moduleSpecifier.text)) {
        const clause = node.importClause;
        if (clause?.name) resourceNamespaces.add(clause.name.text);
        const bindings = clause?.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) resourceNamespaces.add(bindings.name.text);
        if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) {
          if (resourceOperations.has((item.propertyName ?? item.name).text)) resourceFunctions.add(item.name.text);
          if ((item.propertyName ?? item.name).text === 'promises') resourceNamespaces.add(item.name.text);
        }
      } else if (ts.isVariableDeclaration(node) && fsRequire(node.initializer)) {
        if (ts.isIdentifier(node.name)) resourceNamespaces.add(node.name.text);
        else if (ts.isObjectBindingPattern(node.name)) for (const item of node.name.elements) {
          if (!ts.isIdentifier(item.name)) continue;
          const imported = item.propertyName && (ts.isIdentifier(item.propertyName) || ts.isStringLiteral(item.propertyName)) ? item.propertyName.text : item.name.text;
          if (resourceOperations.has(imported)) resourceFunctions.add(item.name.text);
          if (imported === 'promises') resourceNamespaces.add(item.name.text);
        }
      }
      ts.forEachChild(node,collectBindings);
    }
    collectBindings(source);
    let resourceReported = false, environmentReported = false, contextReported = false, loaderReported = false, codeReported = false, subprocessReported = false;
    function resourceCall(node: ts.CallExpression): boolean {
      const expr = node.expression;
      if (ts.isIdentifier(expr)) return resourceFunctions.has(expr.text);
      if (!ts.isPropertyAccessExpression(expr) || !resourceOperations.has(expr.name.text)) return false;
      let base: ts.Expression = expr.expression;
      if (ts.isPropertyAccessExpression(base) && base.name.text === 'promises') base = base.expression;
      return (ts.isIdentifier(base) && resourceNamespaces.has(base.text)) || fsRequire(base);
    }
    function envAccess(node: ts.Node): boolean {
      const base = ts.isPropertyAccessExpression(node) && node.name.text === 'env' ? node.expression :
        ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) && node.argumentExpression.text === 'env' ? node.expression : undefined;
      return !!base && ((ts.isIdentifier(base) && base.text === 'process') || (ts.isMetaProperty(base) && base.keywordToken === ts.SyntaxKind.ImportKeyword));
    }
    const specifiers: string[] = [];
    const stringLiteral = (node: ts.Node | undefined): string | undefined => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
    function walk(node: ts.Node): void {
      if (!subprocessReported && ts.isNewExpression(node) && ((ts.isIdentifier(node.expression) && node.expression.text === 'Worker') || (ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'globalThis' && node.expression.name.text === 'Worker'))) {
        subprocessReported = true; uncertainty.push({code:'SUBPROCESS_DEPENDENCY',path:file,message:'Child processes or workers may execute dependencies outside the module graph'});
      }
      if (!contextReported && ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'process' && ['cwd','argv','platform','arch','execPath','execArgv'].includes(node.name.text)) {
        contextReported = true; uncertainty.push({code:'RUNTIME_CONTEXT',path:file,message:'Process context may affect execution outside the module graph'});
      }
      if (!loaderReported && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const expr = node.expression, base = expr.expression;
        const loader = (ts.isIdentifier(base) && ((base.text === 'require' && ['resolve','context'].includes(expr.name.text)) || (base.text === 'module' && expr.name.text === 'require'))) ||
          (ts.isMetaProperty(base) && base.keywordToken === ts.SyntaxKind.ImportKeyword && ['glob','globEager','resolve'].includes(expr.name.text));
        if (loader) { loaderReported = true; uncertainty.push({code:'UNMODELED_LOADER',path:file,message:'A module loading or resolution API is not traced by the static dependency graph'}); }
      }
      if (!codeReported && (ts.isCallExpression(node) || ts.isNewExpression(node))) {
        const expr = node.expression;
        if ((ts.isIdentifier(expr) && (expr.text === 'eval' || expr.text === 'Function')) ||
            (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === 'globalThis' && (expr.name.text === 'eval' || expr.name.text === 'Function'))) {
          codeReported = true; uncertainty.push({code:'DYNAMIC_CODE',path:file,message:'Dynamically evaluated code may introduce unobserved dependencies'});
        }
      }
      if (!resourceReported && ts.isCallExpression(node) && resourceCall(node)) {
        resourceReported = true; uncertainty.push({code:'RUNTIME_RESOURCE',path:file,message:'Filesystem reads or metadata access may introduce dependencies not captured by the module graph'});
      }
      if (!environmentReported && envAccess(node)) {
        environmentReported = true; uncertainty.push({code:'ENVIRONMENT_DEPENDENCY',path:file,message:'Environment access may affect execution outside the module graph'});
      }
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        const specifier = stringLiteral(node.moduleSpecifier); if (specifier) specifiers.push(specifier);
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        const specifier = stringLiteral(node.moduleReference.expression); if (specifier) specifiers.push(specifier);
      } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
        const specifier = node.arguments.length === 1 ? stringLiteral(node.arguments[0]) : undefined;
        if (specifier) specifiers.push(specifier); else uncertainty.push({code:'DYNAMIC_IMPORT', path:file, message:'Dynamic import or require cannot be resolved statically'});
      }
      ts.forEachChild(node, walk);
    }
    walk(source);
    for (const specifier of specifiers) {
      // node:module exposes createRequire and loader APIs. An import alone is
      // conservative because aliasing and subsequent use are not fully tracked.
      if (!loaderReported && ['module','node:module'].includes(specifier)) {
        loaderReported = true; uncertainty.push({code:'UNMODELED_LOADER',path:file,message:'Node module loader APIs are not fully traced by the static dependency graph'});
      }
      if (!subprocessReported && ['child_process','node:child_process','worker_threads','node:worker_threads'].includes(specifier)) {
        subprocessReported = true; uncertainty.push({code:'SUBPROCESS_DEPENDENCY',path:file,message:'Child processes or workers may execute dependencies outside the module graph'});
      }
      const result = ts.resolveModuleName(specifier, path.join(root,file), options, ts.sys).resolvedModule;
      const workspace = workspaces.packages.get(workspaceName(specifier) ?? '');
      let unlinkedTarget: string | undefined;
      if (!result && workspace) {
        unlinkedTarget = resolveWorkspace(projectRoot,workspace,specifier,options);
        if (unlinkedTarget) uncertainty.push({code:'UNLINKED_WORKSPACE',path:file,message:`${specifier} resolved from declared workspace ${workspace.name}, but is not linked for this importer`});
      }
      if (!result && !unlinkedTarget) {
        const builtin = isBuiltin(specifier);
        edges.push({from:file,specifier,decision:builtin ? 'builtin' : 'unresolved'});
        if (!builtin) uncertainty.push({code:'UNRESOLVED_IMPORT', path:file, message:`Cannot resolve ${specifier}`});
      } else {
        let target: string;
        try { target = realpathSync(unlinkedTarget ?? result!.resolvedFileName); }
        catch { edges.push({from:file,specifier,decision:'unresolved-realpath'}); uncertainty.push({code:'MISSING_SOURCE',path:file,message:`Cannot resolve real path for ${specifier}`}); continue; }
        if (!inside(target)) { edges.push({from:file,specifier,decision:'outside-root'}); uncertainty.push({code:'CONFIGURATION_GAP',path:file,message:`Resolved outside root: ${specifier}`}); }
        else if (relative(target).split('/').includes('node_modules')) {
          edges.push({from:file,specifier,decision:'external'});
          if (workspace) uncertainty.push({code:'WORKSPACE_SHADOWED',path:file,message:`${specifier} resolves to an installed package rather than declared workspace ${workspace.name}`});
        }
        else if (!/\.[cm]?[jt]sx?$/.test(target)) { edges.push({from:file,specifier,to:relative(target),decision:'unsupported-file'}); uncertainty.push({code:'CONFIGURATION_GAP',path:file,message:`Unsupported dependency: ${specifier}`}); }
        else { const targetRel = relative(target); edges.push({from:file,specifier,to:targetRel,decision:unlinkedTarget ? 'workspace-unlinked' : 'resolved'}); if (!dependencies.includes(targetRel)) dependencies.push(targetRel); }
      }
    }
    dependencies.sort(); return dependencies;
  }
  // A changed test may import a registered suite, not just the other way around.
  // Traverse those tests separately so this evidence is not lost when suites do
  // not themselves import the changed file. The full fallback remains in force.
  const incomingTestPaths = new Map<string, { changed: string; chain: string[] }[]>();
  const suiteSet = new Set(suites);
  for (const changed of changedPaths.filter(file => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file))) {
    if (suiteSet.has(changed)) continue;
    const queue: string[][] = [[changed]], visited = new Set<string>();
    while (queue.length) {
      const chain = queue.shift()!, current = chain[chain.length - 1];
      if (visited.has(current)) continue;
      visited.add(current);
      if (suiteSet.has(current)) {
        const found = incomingTestPaths.get(current) ?? [];
        found.push({changed, chain}); incomingTestPaths.set(current, found);
      }
      for (const dep of await imports(current)) if (!visited.has(dep)) queue.push([...chain, dep]);
    }
  }
  const selection: ImpactSelection[] = [];
  const suiteFiles = new Map<string, Set<string>>();
  for (const suite of suites) {
    const evidence: Evidence[] = []; const queue: string[][] = [[suite]]; const visited = new Set<string>();
    while (queue.length) {
      const chain = queue.shift()!, current = chain[chain.length - 1]; if (visited.has(current)) continue; visited.add(current);
      if (changedPaths.includes(current)) {
        if (current === suite) evidence.push({kind:'SUITE_CHANGED',score:100,path:pathsByProjectPath.get(current)!});
        else if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(current)) evidence.push({kind:chain.length === 2 ? 'DIRECT_TEST_IMPORT' : 'TRANSITIVE_TEST_IMPORT',score:chain.length === 2 ? 100 : 95,path:pathsByProjectPath.get(current)!,dependencyPath:chain});
        else evidence.push({kind:'PRODUCTION_DEPENDENCY',score:90,path:pathsByProjectPath.get(current)!,dependencyPath:chain});
      }
      for (const dep of await imports(current)) if (!visited.has(dep)) queue.push([...chain, dep]);
    }
    suiteFiles.set(suite, visited);
    for (const {changed, chain} of incomingTestPaths.get(suite) ?? []) {
      evidence.push({kind:chain.length === 2 ? 'DIRECT_TEST_IMPORT' : 'TRANSITIVE_TEST_IMPORT',score:chain.length === 2 ? 100 : 95,path:pathsByProjectPath.get(changed)!,dependencyPath:chain});
    }
    for (const pattern of metadata.get(suite)?.covers ?? []) for (const changed of changedPaths) {
      if (!pattern.startsWith('!') && minimatch(changed, pattern, { dot:true })) {
        const glob = /[*?\[\]{}()!+@]/.test(pattern);
        evidence.push({kind:glob ? 'GLOB_COVERAGE_MATCH' : 'EXACT_COVERAGE_MATCH',score:glob ? 90 : 95,path:pathsByProjectPath.get(changed)!,pattern});
      }
    }
    const reasons = [...new Set(evidence.map(e => e.kind === 'SUITE_CHANGED' ? 'SUITE_CHANGED' : e.kind.includes('COVERAGE') ? 'EXPLICIT_COVERAGE' : e.kind.includes('TEST_IMPORT') ? 'TEST_IMPORT' : 'DEPENDENCY')), 'FALLBACK'];
    selection.push({suite,selected:true,reasons,evidence,uncertainties:[],impactConfidence:0,analysisCompleteness:0,confidenceLevel:'UNKNOWN',fallback:true});
  }
  for (const change of changes) if (change.status.includes('D') || (change.oldPath && change.status.includes('R'))) uncertainty.push({code:'DELETED_DEPENDENCY',path:change.oldPath ?? change.path,message:'Deleted or renamed paths may be absent from the current graph'});
  // Counts describe only paths reached by the current traversal, not unobserved
  // dependencies or repository-wide coverage; they must not authorize narrowing.
  function observe(files: Set<string>): GraphObservations {
    const edgeDecisions: Record<string, number> = Object.create(null);
    for (const edge of edges) if (files.has(edge.from)) edgeDecisions[edge.decision] = (edgeDecisions[edge.decision] ?? 0) + 1;
    return {filesVisited:files.size, filesRead:[...files].filter(file => filesRead.has(file)).length,
      edgeDecisions, fileIssues:uncertainty.filter(item => item.path !== undefined && files.has(item.path))};
  }
  // We cannot yet measure graph completeness, so its baseline is deliberately zero.
  for (const item of selection) {
    item.uncertainties = uncertainty;
    item.graphObservations = observe(suiteFiles.get(item.suite)!);
    const calculation = calculateConfidence(item.evidence, uncertainty, 0);
    item.impactConfidence = calculation.impactConfidence;
    item.confidenceLevel = calculation.confidenceLevel;
    item.analysisCompleteness = calculation.analysisCompleteness;
    item.confidenceCalculation = calculation;
  }
  const completeness = repositoryCompleteness(selection.map(item => item.analysisCompleteness), 0);
  const narrowingAudit = auditNarrowing({...readiness, uncertainties:uncertainty, suites:selection, changes});
  return {selection,analysis:{filesAnalyzed:cache.size,edges,uncertainties:uncertainty,graphObservations:observe(new Set(cache.keys())),narrowingAudit,completeness,fallback:'full-candidate-set'}};
}
