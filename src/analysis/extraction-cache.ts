import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';

/** Bump when the extraction representation or semantics change. */
export const EXTRACTION_CACHE_VERSION = 1;

export interface ExtractionFinding {
  code: string;
  message: string;
}

export interface ExtractionRecord {
  parseDiagnostics: string[];
  findings: ExtractionFinding[];
  specifiers: string[];
}

export interface CacheStatistics {
  enabled: boolean;
  directory?: string;
  hits: number;
  misses: number;
  writes: number;
  errors: number;
}

export interface ExtractionCacheOptions {
  enabled?: boolean;
  root: string;
  directory?: string;
}

interface StoredExtraction extends ExtractionRecord {
  schemaVersion: number;
  typescriptVersion: string;
  file: string;
  contentHash: string;
}

function hash(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function validStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function validFindings(value: unknown): value is ExtractionFinding[] {
  return Array.isArray(value) && value.every(item => item && typeof item === 'object' &&
    typeof (item as ExtractionFinding).code === 'string' && typeof (item as ExtractionFinding).message === 'string');
}

/**
 * A content-addressed cache for syntax/AST-derived import specifiers and
 * observation findings. Module resolution, workspace state, Git state, and
 * coverage are deliberately recomputed for every run.
 */
export class ExtractionCache {
  readonly enabled: boolean;
  readonly directory?: string;
  readonly stats = { hits: 0, misses: 0, writes: 0, errors: 0 };
  private readonly memory = new Map<string, ExtractionRecord>();

  constructor(options: ExtractionCacheOptions) {
    this.enabled = options.enabled !== false;
    this.directory = this.enabled ? path.resolve(options.root, options.directory ?? '.tsx-scope/cache') : undefined;
  }

  private key(file: string, content: string): string {
    return createHash('sha256')
      .update(JSON.stringify([EXTRACTION_CACHE_VERSION, ts.version, file, content]))
      .digest('hex');
  }

  private fileFor(key: string): string {
    return path.join(this.directory!, 'ast-v' + EXTRACTION_CACHE_VERSION, key.slice(0, 2), key + '.json');
  }

  async read(file: string, content: string): Promise<ExtractionRecord | undefined> {
    if (!this.enabled) return undefined;
    const key = this.key(file, content);
    const local = this.memory.get(key);
    if (local) { this.stats.hits++; return local; }
    try {
      const stored: unknown = JSON.parse(await readFile(this.fileFor(key), 'utf8'));
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('Invalid cache entry');
      const entry = stored as Partial<StoredExtraction>;
      if (entry.schemaVersion !== EXTRACTION_CACHE_VERSION || entry.typescriptVersion !== ts.version ||
          entry.file !== file || entry.contentHash !== hash(content) ||
          !validStrings(entry.parseDiagnostics) || !validFindings(entry.findings) || !validStrings(entry.specifiers)) {
        throw new Error('Cache entry does not match the requested content');
      }
      const record: ExtractionRecord = { parseDiagnostics: [...entry.parseDiagnostics], findings: entry.findings.map(f => ({ ...f })), specifiers: [...entry.specifiers] };
      this.memory.set(key, record);
      this.stats.hits++;
      return record;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.stats.errors++;
      this.stats.misses++;
      return undefined;
    }
  }

  async write(file: string, content: string, record: ExtractionRecord): Promise<void> {
    if (!this.enabled) return;
    const key = this.key(file, content);
    const cached: ExtractionRecord = {
      parseDiagnostics: [...record.parseDiagnostics],
      findings: record.findings.map(f => ({ ...f })),
      specifiers: [...record.specifiers],
    };
    this.memory.set(key, cached);
    const target = this.fileFor(key);
    try {
      await mkdir(path.dirname(target), { recursive: true });
      const stored: StoredExtraction = {
        schemaVersion: EXTRACTION_CACHE_VERSION,
        typescriptVersion: ts.version,
        file,
        contentHash: hash(content),
        ...cached,
      };
      const temporary = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(stored), 'utf8');
        await rename(temporary, target);
      } finally {
        await rm(temporary, { force: true });
      }
      this.stats.writes++;
    } catch {
      // Cache persistence is best-effort and never changes analysis results.
      this.stats.errors++;
    }
  }

  statistics(): CacheStatistics {
    return { enabled: this.enabled, ...(this.directory ? { directory: this.directory } : {}), ...this.stats };
  }
}