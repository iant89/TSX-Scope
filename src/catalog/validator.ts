import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { assertCatalogPath } from './safe-path.js';

export type CatalogDiagnostic = { code: string; path?: string; message: string };
export type SuiteMetadata = { path: string; name?: string; group?: string; desc?: string; covers: string[] };
export type CatalogResult = { suites: SuiteMetadata[]; diagnostics: CatalogDiagnostic[]; fullSuite?: string; registeredSuites?: string[]; expectedSuiteCount?: number; complete: false };
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
// Suites may use a single namespace separator, e.g. "core:time".
const suiteIdentifier = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?::[A-Za-z0-9][A-Za-z0-9_.-]*)?$/;
function validRelative(value: string): boolean {
  return !!value && !value.startsWith('/') && !value.startsWith('!') && !value.includes('\\') && !/^[A-Za-z]:/.test(value) && value.split('/').every(part => part !== '..' && part !== '' && part !== '.');
}
function unwrap(expression: ts.Expression): ts.Expression {
  while (ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression) || ts.isParenthesizedExpression(expression)) expression = expression.expression;
  return expression;
}
function stringValue(expression: ts.Expression | undefined): string | undefined {
  if (!expression) return undefined;
  const value = unwrap(expression);
  return ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value) ? value.text : undefined;
}

export async function validateCatalog(root: string, paths: string[], manifestPath?: string): Promise<CatalogResult> {
  const diagnostics: CatalogDiagnostic[] = [], suites: SuiteMetadata[] = [];
  const add = (code: string, message: string, file?: string) => diagnostics.push({ code, path: file, message });
  const seenNames = new Map<string, string>();
  for (const file of paths) {
    let text: string;
    try { if (!validRelative(file)) throw new Error('Suite path must be relative to the project root'); await assertCatalogPath(root, file); text = await readFile(path.resolve(root, file), 'utf8'); }
    catch (error) { add('INVALID_SUITE_PATH', `Cannot read suite: ${String(error)}`, file); continue; }
    const kind = /\.[cm]?jsx$/i.test(file) ? ts.ScriptKind.JSX : /\.[cm]?tsx$/i.test(file) ? ts.ScriptKind.TSX : /\.[cm]?js$/i.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const parseErrors = (source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics;
    if (parseErrors.length) { for (const error of parseErrors) add('PARSE_ERROR', ts.flattenDiagnosticMessageText(error.messageText, '\n'), file); continue; }
    const declarations: ts.VariableDeclaration[] = [];
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement) || !(statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))) continue;
      for (const declaration of statement.declarationList.declarations) if (ts.isIdentifier(declaration.name) && declaration.name.text === 'suite') declarations.push(declaration);
    }
    if (declarations.length !== 1 || !declarations[0].initializer || !ts.isObjectLiteralExpression(unwrap(declarations[0].initializer))) { add('MISSING_MANIFEST', 'Expected one exported, statically defined suite object', file); continue; }
    const node = unwrap(declarations[0].initializer!) as ts.ObjectLiteralExpression;
    const fields = new Map<string, ts.Expression>(); let invalidField = false;
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) { invalidField = true; continue; }
      const name = property.name.text;
      if (fields.has(name)) { add('INVALID_MANIFEST', `Duplicate manifest field: ${name}`, file); invalidField = true; }
      fields.set(name, property.initializer);
    }
    if (invalidField) add('INVALID_MANIFEST', 'Manifest fields must be unique static property assignments', file);
    const name = stringValue(fields.get('name')), group = stringValue(fields.get('group')), desc = stringValue(fields.get('desc'));
    const coverNode = fields.get('covers'), coverArray = coverNode && unwrap(coverNode);
    const covers = coverArray && ts.isArrayLiteralExpression(coverArray) ? coverArray.elements.map(element => ts.isExpression(element) ? stringValue(element) : undefined) : [];
    if (!name || !suiteIdentifier.test(name)) add('INVALID_NAME', 'Manifest name must be a non-empty valid suite name with an optional namespace (namespace:name)', file);
    else if (seenNames.has(name)) add('DUPLICATE_SUITE', `Suite name ${name} is also used by ${seenNames.get(name)}`, file);
    else seenNames.set(name, file);
    if (!group || !identifier.test(group)) add('INVALID_GROUP', 'Manifest group must be a non-empty valid group name', file);
    if (!desc) add('INVALID_DESCRIPTION', 'Manifest desc must be a non-empty static string', file);
    if (!covers.length || covers.some(cover => !cover)) add('MISSING_COVERAGE', 'Manifest covers must be a non-empty array of static strings', file);
    const validCovers = covers.filter((cover): cover is string => typeof cover === 'string' && !!cover);
    for (const cover of validCovers) {
      if (!validRelative(cover)) { add('INVALID_COVERAGE', `Invalid coverage path: ${cover}`, file); continue; }
      const parts = cover.split('/'); const prefix: string[] = [];
      for (const part of parts) { if (/[?*\[\]{}()!+@]/.test(part)) break; prefix.push(part); }
      if (prefix.length) { try { await stat(path.resolve(root, ...prefix)); } catch { add('INVALID_COVERAGE', `Coverage path does not exist: ${cover}`, file); } }
    }
    const metadata: SuiteMetadata = { path: file, name, group, desc, covers: validCovers }; suites.push(metadata);
    // Only header comments before the first statement are treated as metadata.
    const firstStatement = source.statements[0]?.getStart(source) ?? text.length;
    const header = text.slice(0, firstStatement);
    for (const match of header.matchAll(/^\s*\*\s*@(suite|group|desc|covers)\s+(.+?)\s*$/gm)) {
      const [, directive, value] = match;
      const actual = directive === 'suite' ? name : directive === 'group' ? group : directive === 'desc' ? desc : validCovers;
      // Some repositories escape glob separators in JSDoc (`**\/`), while
      // their manifests use ordinary slashes; compare normalized coverage.
      const normalized = directive === 'covers' ? value.replaceAll('\\/', '/') : value;
      if (Array.isArray(actual) ? !actual.includes(normalized) : actual !== normalized) add('HEADER_MANIFEST_MISMATCH', `@${directive} disagrees with the suite manifest`, file);
    }
  }
  let registeredSuites: string[] | undefined;
  let expectedSuiteCount: number | undefined;
  if (!manifestPath) add('MISSING_FULL_SUITE', 'Configure tests.fullSuite to validate full-suite registration');
  else {
    try {
      if (!validRelative(manifestPath)) throw new Error('Full-suite manifest path must be relative to the project root');
      await assertCatalogPath(root, manifestPath);
      const data: unknown = JSON.parse(await readFile(path.resolve(root, manifestPath), 'utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray((data as { suites?: unknown }).suites)) throw new Error('Expected an object with a suites array');
      const count = (data as {suiteCount?: unknown}).suiteCount;
      if (count !== undefined) {
        if (!Number.isSafeInteger(count) || (count as number) < 1) add('INVALID_FULL_SUITE_COUNT', 'suiteCount must be a positive safe integer', manifestPath);
        else expectedSuiteCount = count as number;
      }
      const entries = (data as { suites: unknown[] }).suites, registered = new Set<string>();
      if (expectedSuiteCount !== undefined && expectedSuiteCount !== entries.length) add('FULL_SUITE_COUNT_MISMATCH', `suiteCount ${expectedSuiteCount} does not match ${entries.length} registered entries`, manifestPath);
      for (const entry of entries) {
        if (typeof entry !== 'string' || !validRelative(entry)) { add('INVALID_FULL_SUITE_PATH', `Invalid full-suite entry: ${String(entry)}`, manifestPath); continue; }
        if (registered.has(entry)) add('DUPLICATE_FULL_SUITE_PATH', `Duplicate full-suite entry: ${entry}`, manifestPath);
        registered.add(entry);
        if (!paths.includes(entry)) add('UNKNOWN_FULL_SUITE_PATH', `Registered suite was not discovered: ${entry}`, manifestPath);
      }
      registeredSuites = [...registered];
      for (const file of paths) if (!registered.has(file)) add('ORPHANED_SUITE', 'Discovered suite is missing from the full-suite manifest', file);
    } catch (error) { add('INVALID_FULL_SUITE', `Cannot read full-suite manifest: ${error instanceof Error ? error.message : String(error)}`, manifestPath); }
  }
  return { suites, diagnostics, fullSuite: manifestPath, registeredSuites, expectedSuiteCount, complete: false };
}
