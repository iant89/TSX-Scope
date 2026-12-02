import ts from 'typescript';
import type { ExtractionFinding, ExtractionRecord } from './extraction-cache.js';

/**
 * Parse a source file and extract only information intrinsic to its content:
 * parse diagnostics, import/require specifiers, and conservative observations
 * of runtime inputs. Resolution and repository state are intentionally absent.
 */
export function extractSyntax(file: string, content: string): ExtractionRecord {
  const findings: ExtractionFinding[] = [];
  const add = (code: string, message: string) => findings.push({ code, message });
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const parseDiagnostics = (source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics
    .map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
  // Record common non-module inputs without claiming this detects every API,
  // alias, platform resource, or environment dependency.
  const fsModules = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);
  const resourceOperations = new Set(['readFile', 'readFileSync', 'readdir', 'readdirSync', 'opendir', 'opendirSync', 'stat', 'statSync', 'lstat', 'lstatSync', 'access', 'accessSync', 'exists', 'existsSync', 'open', 'openSync', 'readlink', 'readlinkSync', 'realpath', 'realpathSync', 'createReadStream', 'watch', 'glob', 'globSync']);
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
    ts.forEachChild(node, collectBindings);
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
      subprocessReported = true; add('SUBPROCESS_DEPENDENCY', 'Child processes or workers may execute dependencies outside the module graph');
    }
    if (!contextReported && ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'process' && ['cwd', 'argv', 'platform', 'arch', 'execPath', 'execArgv'].includes(node.name.text)) {
      contextReported = true; add('RUNTIME_CONTEXT', 'Process context may affect execution outside the module graph');
    }
    if (!loaderReported && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const expr = node.expression, base = expr.expression;
      const loader = (ts.isIdentifier(base) && ((base.text === 'require' && ['resolve', 'context'].includes(expr.name.text)) || (base.text === 'module' && expr.name.text === 'require'))) ||
        (ts.isMetaProperty(base) && base.keywordToken === ts.SyntaxKind.ImportKeyword && ['glob', 'globEager', 'resolve'].includes(expr.name.text));
      if (loader) { loaderReported = true; add('UNMODELED_LOADER', 'A module loading or resolution API is not traced by the static dependency graph'); }
    }
    if (!codeReported && (ts.isCallExpression(node) || ts.isNewExpression(node))) {
      const expr = node.expression;
      if ((ts.isIdentifier(expr) && (expr.text === 'eval' || expr.text === 'Function')) ||
          (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === 'globalThis' && (expr.name.text === 'eval' || expr.name.text === 'Function'))) {
        codeReported = true; add('DYNAMIC_CODE', 'Dynamically evaluated code may introduce unobserved dependencies');
      }
    }
    if (!resourceReported && ts.isCallExpression(node) && resourceCall(node)) {
      resourceReported = true; add('RUNTIME_RESOURCE', 'Filesystem reads or metadata access may introduce dependencies not captured by the module graph');
    }
    if (!environmentReported && envAccess(node)) {
      environmentReported = true; add('ENVIRONMENT_DEPENDENCY', 'Environment access may affect execution outside the module graph');
    }
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const specifier = stringLiteral(node.moduleSpecifier); if (specifier) specifiers.push(specifier);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const specifier = stringLiteral(node.moduleReference.expression); if (specifier) specifiers.push(specifier);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const specifier = node.arguments.length === 1 ? stringLiteral(node.arguments[0]) : undefined;
      if (specifier) specifiers.push(specifier); else add('DYNAMIC_IMPORT', 'Dynamic import or require cannot be resolved statically');
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
  return { parseDiagnostics, findings, specifiers };
}