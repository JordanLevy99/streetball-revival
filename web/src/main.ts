import { mkdirSync, realpathSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { serve } from '@hono/node-server';

import { createApp } from './app.ts';
import { type Config, loadConfig } from './config.ts';
import { type ImportCounts, importPending } from './db/importer.ts';
import { openDb } from './db/schema.ts';

/** Where the process writes one line of news. */
export type Log = (line: string) => void;

/** How often the results folder is checked for new files. */
const IMPORT_INTERVAL_MS = 30_000;

/** Only the reverse proxy on this machine talks to the site. */
const HOSTNAME = '127.0.0.1';

/**
 * Runs `importPending` on `dir` every `intervalMs` until the returned function
 * is called. A tick that throws is logged and the next one runs as usual. A
 * tick logs one summary line when it moved a file, and nothing otherwise.
 */
export function startImportLoop(db: DatabaseSync, dir: string, intervalMs: number, log: Log): () => void {
  const timer = setInterval(() => _importTick(db, dir, log), intervalMs);
  return () => clearInterval(timer);
}

function _importTick(db: DatabaseSync, dir: string, log: Log): void {
  try {
    const counts = importPending(db, dir);
    if (counts.imported + counts.duplicate + counts.invalid > 0) log(_summary(counts));
  } catch (error) {
    log(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function _summary(counts: ImportCounts): string {
  return `Import: ${counts.imported} imported, ${counts.duplicate} duplicate, ${counts.invalid} rejected`;
}

/** Reads the config, imports what is waiting, then serves the site and keeps importing. */
function _main(): void {
  const config = _configOrExit();
  mkdirSync(config.resultsDir, { recursive: true });
  const db = openDb(config.dbPath);
  const log: Log = (line) => console.log(line);
  _importTick(db, config.resultsDir, log);
  startImportLoop(db, config.resultsDir, IMPORT_INTERVAL_MS, log);
  const app = createApp({ db, config, fetch, now: () => new Date() });
  serve({ fetch: app.fetch, port: config.port, hostname: HOSTNAME }, () => {
    log(`Listening on ${config.publicUrl}${config.basePath}/`);
  });
}

function _configOrExit(): Config {
  try {
    return loadConfig(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

/** True when Node was started on this file, false when it was imported (as by the tests). */
function _isEntryModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === import.meta.filename;
  } catch {
    return false;
  }
}

if (_isEntryModule()) _main();
