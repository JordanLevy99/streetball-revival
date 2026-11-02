import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { importPending, importResultFile, normalizeName } from '../src/db/importer.ts';
import { openDb } from '../src/db/schema.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const GAME_A = join(FIXTURES, 'game-a.json');
const GAME_B = join(FIXTURES, 'game-b.json');
const GAME_A_ID = '20261101T030405Z-park-r0';
const GAME_B_ID = '20261101T034210Z-park-r1';

type Row = Record<string, unknown>;

function rows(db: DatabaseSync, sql: string, ...params: (string | number)[]): Row[] {
  return db.prepare(sql).all(...params) as Row[];
}

function participants(db: DatabaseSync, gameId: string): Row[] {
  return rows(db, 'SELECT * FROM participants WHERE game_id = ? ORDER BY slot', gameId);
}

function fixture(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

let db: DatabaseSync;
let dir: string;

beforeEach(() => {
  db = openDb(':memory:');
  dir = mkdtempSync(join(tmpdir(), 'streetball-import-'));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('openDb', () => {
  it('creates_every_table_and_records_user_version_1', () => {
    const tables = rows(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => r.name);
    expect(tables).toEqual([
      'accounts', 'games', 'name_claims', 'participants', 'sessions', 'sides', 'streetball_characters',
    ]);
    expect(rows(db, 'PRAGMA user_version')[0]?.user_version).toBe(1);
  });

  it('opening_an_existing_database_keeps_its_games', () => {
    const path = join(dir, 'site.db');
    const first = openDb(path);
    importResultFile(first, GAME_A);
    first.close();
    const again = openDb(path);
    expect(rows(again, 'SELECT id FROM games')).toEqual([{ id: GAME_A_ID }]);
    again.close();
  });
});

describe('importResultFile', () => {
  it('imports_a_game_and_its_people', () => {
    expect(importResultFile(db, GAME_A)).toBe('imported');

    const games = rows(db, 'SELECT * FROM games');
    expect(games).toHaveLength(1);
    expect(games[0]).toMatchObject({
      id: GAME_A_ID, game: 'streetball', played_at: '2026-11-01T03:04:05Z',
      duration_s: 512.4, server_match: 'park', round: 0,
    });

    const people = participants(db, GAME_A_ID).filter((p) => p.is_computer === 0);
    expect(people.map((p) => [p.slot, p.display_name, p.name_normalized, p.side, p.outcome])).toEqual([
      [0, 'Jo', 'jo', 0, 'win'],
      [1, 'Max', 'max', 0, 'win'],
      [2, 'Lee', 'lee', 1, 'loss'],
    ]);
    const joStats = JSON.parse(people[0]?.stats_json as string) as Record<string, number>;
    const fileStats = (fixture(GAME_A).people as { stats: Record<string, number> }[])[0]?.stats;
    expect(joStats).toEqual(fileStats);
    expect(joStats.points).toBe(9);
  });

  it('records_a_computer_row_per_side_that_played', () => {
    importResultFile(db, GAME_A);
    const computer = participants(db, GAME_A_ID).filter((p) => p.is_computer === 1);
    expect(computer.map((c) => [c.slot, c.side, c.display_name, c.name_normalized, c.outcome])).toEqual([
      [3, 0, 'Computer', null, 'win'],
      [4, 1, 'Computer', null, 'loss'],
    ]);
    expect((JSON.parse(computer[1]?.stats_json as string) as Record<string, number>).points).toBe(6);
  });

  it('a_side_whose_computer_never_played_has_no_computer_row', () => {
    importResultFile(db, GAME_B);
    const computer = participants(db, GAME_B_ID).filter((p) => p.is_computer === 1);
    expect(computer.map((c) => [c.slot, c.side])).toEqual([[3, 0]]);
  });

  it('records_the_meta_sides_and_characters', () => {
    importResultFile(db, GAME_A);
    const meta = JSON.parse(rows(db, 'SELECT meta_json FROM games')[0]?.meta_json as string) as Row;
    expect(meta).toEqual({
      court: { id: 'LOT9', name: 'Lot 9' },
      teams: [{ id: 3, name: 'Harbor Hawks' }, { id: 7, name: 'Mesa Coyotes' }],
      rules: fixture(GAME_A).rules,
      winner: 0,
      seed: 3735928559,
      roster: { base: null },
    });

    const sides = rows(db, 'SELECT side, score, stats_json FROM sides WHERE game_id = ? ORDER BY side', GAME_A_ID);
    expect(sides.map((s) => [s.side, s.score])).toEqual([[0, 21], [1, 17]]);
    const side0 = JSON.parse(sides[0]?.stats_json as string) as { stats: Row; side_stats: Row };
    expect(side0.stats.points).toBe(21);
    expect(side0.side_stats.biggest_lead).toBe(6);

    const characters = rows(db, 'SELECT actor, side, record_id, name FROM streetball_characters ORDER BY actor');
    expect(characters).toHaveLength(6);
    expect(characters[0]).toEqual({ actor: 0, side: 0, record_id: 41, name: 'Ada Reyes' });
    expect(characters[2]?.name).toBeNull();
  });

  it('a_roster_mod_id_is_kept_in_the_meta', () => {
    const path = join(dir, 'modded.json');
    writeFileSync(path, JSON.stringify({ ...fixture(GAME_A), seed: 7, roster: { base: '00c0ffee' } }));
    expect(importResultFile(db, path)).toBe('imported');
    const meta = JSON.parse(rows(db, 'SELECT meta_json FROM games')[0]?.meta_json as string) as Row;
    expect(meta).toMatchObject({ seed: 7, roster: { base: '00c0ffee' } });
  });

  it('a_file_without_seed_or_roster_still_imports', () => {
    expect(importResultFile(db, GAME_B)).toBe('imported');
    const meta = JSON.parse(rows(db, 'SELECT meta_json FROM games')[0]?.meta_json as string) as Row;
    expect(Object.keys(meta).sort()).toEqual(['court', 'rules', 'teams', 'winner']);
  });

  it('importing_twice_is_a_duplicate', () => {
    expect(importResultFile(db, GAME_A)).toBe('imported');
    expect(importResultFile(db, GAME_A)).toBe('duplicate');
    expect(rows(db, 'SELECT id FROM games')).toHaveLength(1);
    expect(participants(db, GAME_A_ID)).toHaveLength(5);
  });

  it('a_person_who_left_is_recorded_as_left', () => {
    expect(importResultFile(db, GAME_B)).toBe('imported');
    const people = participants(db, GAME_B_ID).filter((p) => p.is_computer === 0);
    expect(people.map((p) => [p.display_name, p.outcome])).toEqual([
      ['Jo', 'loss'],
      ['Max', 'left'],
      ['Lee', 'win'],
    ]);
  });

  it('unknown_names_from_the_writer_are_accepted', () => {
    expect(importResultFile(db, GAME_B)).toBe('imported');
    const meta = JSON.parse(rows(db, 'SELECT meta_json FROM games')[0]?.meta_json as string) as Row;
    expect(meta.court).toEqual({ id: 'PIER', name: null });
  });

  it.each([
    ['truncated_json', () => '{"schema":1,'],
    ['an_unknown_schema', () => JSON.stringify({ ...fixture(GAME_A), schema: 2 })],
    ['another_game', () => JSON.stringify({ ...fixture(GAME_A), game: 'chess' })],
    ['a_missing_key', () => JSON.stringify({ ...fixture(GAME_A), people: undefined })],
    ['a_wrong_type', () => JSON.stringify({ ...fixture(GAME_A), score: '21-17' })],
    ['a_person_without_a_name', () => {
      const file = fixture(GAME_A);
      delete (file.people as { name?: string }[])[0]!.name;
      return JSON.stringify(file);
    }],
    ['a_stat_that_is_not_a_number', () => {
      const file = fixture(GAME_A);
      (file.people as { stats: Record<string, unknown> }[])[0]!.stats.points = 'nine';
      return JSON.stringify(file);
    }],
    ['a_missing_stat', () => {
      const file = fixture(GAME_A);
      delete (file.people as { stats: Record<string, unknown> }[])[0]!.stats.rebounds;
      return JSON.stringify(file);
    }],
    ['a_side_that_is_not_0_or_1', () => {
      const file = fixture(GAME_A);
      (file.people as { side: number }[])[2]!.side = 2;
      return JSON.stringify(file);
    }],
    ['two_characters_in_one_actor_slot', () => {
      const file = fixture(GAME_A);
      (file.characters as { actor: number }[])[1]!.actor = 0;
      return JSON.stringify(file);
    }],
    ['a_seed_that_is_not_an_integer', () => JSON.stringify({ ...fixture(GAME_A), seed: '3735928559' })],
    ['a_roster_that_is_not_an_object', () => JSON.stringify({ ...fixture(GAME_A), roster: null })],
    ['a_roster_base_that_is_not_a_string', () => JSON.stringify({ ...fixture(GAME_A), roster: { base: 12 } })],
    ['not_an_object', () => '[1, 2, 3]'],
  ])('a_file_with_%s_is_invalid', (_what, contents) => {
    const path = join(dir, 'bad.json');
    writeFileSync(path, contents());
    expect(importResultFile(db, path)).toBe('invalid');
    expect(rows(db, 'SELECT id FROM games')).toHaveLength(0);
    expect(rows(db, 'SELECT game_id FROM participants')).toHaveLength(0);
  });
});

describe('importPending', () => {
  it('broken_files_are_rejected_and_the_rest_import', () => {
    writeFileSync(join(dir, '0-truncated.json'), '{"schema":1,');
    writeFileSync(join(dir, '1-future.json'), JSON.stringify({ ...fixture(GAME_B), schema: 2 }));
    copyFileSync(GAME_A, join(dir, 'z-good.json'));

    expect(importPending(db, dir)).toEqual({ imported: 1, duplicate: 0, invalid: 2 });
    expect(readdirSync(join(dir, 'imported'))).toEqual(['z-good.json']);
    expect(readdirSync(join(dir, 'rejected')).sort()).toEqual(['0-truncated.json', '1-future.json']);
    expect(readdirSync(dir).sort()).toEqual(['imported', 'rejected']);
    expect(rows(db, 'SELECT id FROM games')).toEqual([{ id: GAME_A_ID }]);
  });

  it('a_duplicate_moves_to_imported', () => {
    importResultFile(db, GAME_A);
    copyFileSync(GAME_A, join(dir, 'again.json'));
    expect(importPending(db, dir)).toEqual({ imported: 0, duplicate: 1, invalid: 0 });
    expect(readdirSync(join(dir, 'imported'))).toEqual(['again.json']);
  });

  it('only_finished_json_files_directly_in_the_folder_are_read', () => {
    writeFileSync(join(dir, 'in-flight.json.tmp'), '{"schema":1,');
    writeFileSync(join(dir, 'notes.txt'), 'hello');
    importPending(db, join(dir));
    expect(readdirSync(dir).sort()).toEqual(['in-flight.json.tmp', 'notes.txt']);
    expect(existsSync(join(dir, 'imported'))).toBe(false);
    expect(existsSync(join(dir, 'rejected'))).toBe(false);
  });

  it('files_already_moved_are_not_read_again', () => {
    copyFileSync(GAME_A, join(dir, 'a.json'));
    importPending(db, dir);
    expect(importPending(db, dir)).toEqual({ imported: 0, duplicate: 0, invalid: 0 });
  });
});

describe('normalizeName', () => {
  it('names_normalize', () => {
    expect(normalizeName('  JLevy\t ')).toBe('jlevy');
    expect(normalizeName('ＪＬｅｖｙ')).toBe('jlevy');
    expect(normalizeName('Big   \t Jo')).toBe('big jo');
  });
});
