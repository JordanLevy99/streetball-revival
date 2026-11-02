import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openDb } from '../src/db/schema.ts';
import { startImportLoop } from '../src/main.ts';

const GAME_A = join(import.meta.dirname, 'fixtures', 'game-a.json');
const GAME_A_ID = '20261101T030405Z-park-r0';
const INTERVAL_MS = 30_000;

let db: DatabaseSync;
let root: string;
let lines: string[];
let stop: (() => void) | undefined;

function gameIds(): unknown[] {
  return db.prepare('SELECT id FROM games').all().map((row) => row.id);
}

function start(dir: string): void {
  stop = startImportLoop(db, dir, INTERVAL_MS, (line) => lines.push(line));
}

beforeEach(() => {
  vi.useFakeTimers();
  db = openDb(':memory:');
  root = mkdtempSync(join(tmpdir(), 'streetball-loop-'));
  lines = [];
  stop = undefined;
});

afterEach(() => {
  stop?.();
  vi.useRealTimers();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

describe('startImportLoop', () => {
  it('imports_a_file_dropped_after_start_within_one_interval', () => {
    start(root);
    copyFileSync(GAME_A, join(root, 'a.json'));

    vi.advanceTimersByTime(INTERVAL_MS - 1);
    expect(gameIds()).toEqual([]);
    vi.advanceTimersByTime(1);

    expect(gameIds()).toEqual([GAME_A_ID]);
    expect(readdirSync(join(root, 'imported'))).toEqual(['a.json']);
    expect(lines).toEqual(['Import: 1 imported, 0 duplicate, 0 rejected']);
  });

  it('keeps_running_after_an_import_throws', () => {
    const dir = join(root, 'not-yet');
    start(dir);

    vi.advanceTimersByTime(INTERVAL_MS);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Import failed: .*ENOENT/);

    mkdirSync(dir);
    copyFileSync(GAME_A, join(dir, 'a.json'));
    vi.advanceTimersByTime(INTERVAL_MS);
    expect(gameIds()).toEqual([GAME_A_ID]);
    expect(lines[1]).toBe('Import: 1 imported, 0 duplicate, 0 rejected');
  });

  it('is_quiet_when_there_is_nothing_to_import', () => {
    start(root);
    vi.advanceTimersByTime(INTERVAL_MS * 3);
    expect(lines).toEqual([]);
  });

  it('reports_duplicates_and_rejections', () => {
    start(root);
    copyFileSync(GAME_A, join(root, 'a.json'));
    vi.advanceTimersByTime(INTERVAL_MS);
    copyFileSync(GAME_A, join(root, 'again.json'));
    writeFileSync(join(root, 'broken.json'), '{"schema":1,');
    vi.advanceTimersByTime(INTERVAL_MS);
    expect(lines[1]).toBe('Import: 0 imported, 1 duplicate, 1 rejected');
  });

  it('stops_when_told_to', () => {
    start(root);
    stop?.();
    copyFileSync(GAME_A, join(root, 'a.json'));
    vi.advanceTimersByTime(INTERVAL_MS * 2);
    expect(gameIds()).toEqual([]);
  });
});
