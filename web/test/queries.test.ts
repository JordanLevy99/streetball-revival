import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { importResultFile } from '../src/db/importer.ts';
import { game, headToHead, player, recentGames, standings } from '../src/db/queries.ts';
import { openDb } from '../src/db/schema.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const GAME_A = join(FIXTURES, 'game-a.json');
const GAME_B = join(FIXTURES, 'game-b.json');
const GAME_C = join(FIXTURES, 'game-c.json');
const GAME_A_ID = '20261101T030405Z-park-r0';
const GAME_B_ID = '20261101T034210Z-park-r1';
const GAME_C_ID = '20261101T041500Z-park-r2';
const GAME_A_AT = '2026-11-01T03:04:05Z';
const GAME_B_AT = '2026-11-01T03:42:10Z';

/** Inserts an account (once) and its claim of `name`, as Task 3's claim API will. */
function claim(db: DatabaseSync, discordId: string, name: string, displayName = 'Harbor Jo', avatar: string | null = null): void {
  const now = '2026-11-01T05:00:00Z';
  db.prepare(
    `INSERT INTO accounts (discord_id, display_name, avatar, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT (discord_id) DO NOTHING`,
  ).run(discordId, displayName, avatar, now, now);
  db.prepare('INSERT INTO name_claims (game, name_normalized, discord_id, claimed_at) VALUES (?, ?, ?, ?)')
    .run('streetball', name, discordId, now);
}

/** Imports a copy of game-a under a new id and time, with `edit` applied. */
function importVariant(db: DatabaseSync, dir: string, edit: (file: Record<string, unknown>) => void): void {
  const file = JSON.parse(readFileSync(GAME_A, 'utf8')) as Record<string, unknown>;
  edit(file);
  const path = join(dir, `${String(file.id)}.json`);
  writeFileSync(path, JSON.stringify(file));
  expect(importResultFile(db, path)).toBe('imported');
}

function record(db: DatabaseSync, key: string) {
  const row = standings(db).find((r) => r.key === key);
  return row && { wins: row.wins, losses: row.losses, games: row.games, winPct: row.winPct };
}

let db: DatabaseSync;
let dir: string;

beforeEach(() => {
  db = openDb(':memory:');
  dir = mkdtempSync(join(tmpdir(), 'streetball-queries-'));
  importResultFile(db, GAME_A);
  importResultFile(db, GAME_B);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('standings', () => {
  it('records_each_name_sorted_by_win_pct_then_wins_then_name', () => {
    expect(standings(db)).toEqual([
      { key: 'name:max', displayName: 'Max', wins: 1, losses: 0, games: 2, winPct: 1, lastPlayed: GAME_B_AT },
      { key: 'name:jo', displayName: 'Jo', wins: 1, losses: 1, games: 2, winPct: 0.5, lastPlayed: GAME_B_AT },
      { key: 'name:lee', displayName: 'Lee', wins: 1, losses: 1, games: 2, winPct: 0.5, lastPlayed: GAME_B_AT },
    ]);
  });

  it('the_computer_is_absent', () => {
    const rows = standings(db);
    expect(rows.map((r) => r.displayName)).not.toContain('Computer');
    expect(rows.every((r) => r.key.startsWith('name:') && r.key !== 'name:null')).toBe(true);
  });

  it('a_name_shows_the_display_name_of_its_most_recent_play', () => {
    importVariant(db, dir, (file) => {
      file.id = '20261101T050000Z-park-r3';
      file.played_at = '2026-11-01T05:00:00Z';
      (file.people as { name: string }[])[0]!.name = ' JO ';
    });
    expect(standings(db).find((r) => r.key === 'name:jo')?.displayName).toBe(' JO ');
  });

  it('a_name_with_only_left_plays_has_no_win_pct_and_sorts_last', () => {
    importVariant(db, dir, (file) => {
      file.id = '20261101T050000Z-park-r3';
      file.played_at = '2026-11-01T05:00:00Z';
      (file.people as { name: string; seated_at_end: boolean }[])[2] = {
        ...(file.people as { name: string; seated_at_end: boolean }[])[2]!, name: 'Ash', seated_at_end: false,
      };
    });
    const rows = standings(db);
    expect(rows.at(-1)).toMatchObject({ key: 'name:ash', wins: 0, losses: 0, games: 1, winPct: null });
  });

  it('a_name_on_both_sides_counts_both_plays', () => {
    importResultFile(db, GAME_C);
    expect(record(db, 'name:player')).toEqual({ wins: 1, losses: 1, games: 2, winPct: 0.5 });
  });

  it('a_claimed_name_shows_its_account_with_the_same_record', () => {
    const before = record(db, 'name:jo');
    claim(db, '111', 'jo', 'Harbor Jo', 'a1b2c3');
    const rows = standings(db);
    expect(rows.find((r) => r.key === 'name:jo')).toBeUndefined();
    const account = rows.find((r) => r.key === 'acct:111');
    expect(account).toMatchObject({ displayName: 'Harbor Jo', avatar: 'a1b2c3', lastPlayed: GAME_B_AT });
    expect(record(db, 'acct:111')).toEqual(before);
  });

  it('an_account_without_an_avatar_has_none', () => {
    claim(db, '111', 'jo');
    expect(standings(db).find((r) => r.key === 'acct:111')?.avatar).toBeUndefined();
  });

  it('an_account_with_two_names_adds_their_records', () => {
    claim(db, '111', 'jo');
    claim(db, '111', 'lee');
    expect(record(db, 'acct:111')).toEqual({ wins: 2, losses: 2, games: 4, winPct: 0.5 });
    expect(standings(db).map((r) => r.key)).toEqual(['name:max', 'acct:111']);
  });

  it('a_claim_in_another_game_is_ignored', () => {
    claim(db, '111', 'max');
    db.prepare("UPDATE name_claims SET game = 'chess'").run();
    expect(record(db, 'name:max')).toEqual({ wins: 1, losses: 0, games: 2, winPct: 1 });
  });
});

describe('a_person_who_rejoined_on_the_same_side (R15)', () => {
  const REJOIN_ID = '20261101T050000Z-park-r3';

  type PersonLine = { name: string; seated_at_end: boolean; stats: Record<string, number> };

  /** game-a again, with Jo's line split into two same-side rows: 4 points, then 5. */
  function importRejoin(firstSeated: boolean, secondSeated: boolean): void {
    importVariant(db, dir, (file) => {
      file.id = REJOIN_ID;
      file.played_at = '2026-11-01T05:00:00Z';
      const people = file.people as PersonLine[];
      const jo = people[0]!;
      people.splice(0, 1,
        { ...jo, seated_at_end: firstSeated, stats: { ...jo.stats, points: 4, level1_gamebreakers: 0 } },
        { ...jo, name: 'jo', seated_at_end: secondSeated, stats: { ...jo.stats, points: 5, level1_gamebreakers: 1 } });
    });
  }

  it('counts_one_play_with_the_seated_outcome', () => {
    importRejoin(false, true);
    expect(record(db, 'name:jo')).toEqual({ wins: 2, losses: 1, games: 3, winPct: 2 / 3 });
    expect(player(db, 'name:jo')!.log.map((g) => [g.id, g.side, g.outcome])).toEqual([
      [REJOIN_ID, 0, 'win'],
      [GAME_B_ID, 0, 'loss'],
      [GAME_A_ID, 0, 'win'],
    ]);
  });

  it('sums_the_stats_of_both_rows', () => {
    importRejoin(false, true);
    const averages = player(db, 'name:jo')!.averages;
    expect(averages.points).toBe((9 + 6 + (4 + 5)) / 3);
    expect(averages.gamebreakers).toBe((1 + 0 + 1) / 3);
  });

  it('a_play_whose_rows_all_left_is_left', () => {
    importRejoin(false, false);
    expect(record(db, 'name:jo')).toEqual({ wins: 1, losses: 1, games: 3, winPct: 0.5 });
    expect(player(db, 'name:jo')!.log[0]).toMatchObject({ id: REJOIN_ID, outcome: 'left' });
  });

  it('is_still_one_opposing_game_in_head_to_head', () => {
    importRejoin(false, true);
    const h2h = headToHead(db, 'name:jo', 'name:lee');
    expect([h2h.aWins, h2h.bWins]).toEqual([2, 1]);
    expect(h2h.games.map((g) => g.id)).toEqual([REJOIN_ID, GAME_B_ID, GAME_A_ID]);
  });

  it('shows_the_most_recent_rows_display_name', () => {
    importRejoin(false, true);
    expect(standings(db).find((r) => r.key === 'name:jo')?.displayName).toBe('jo');
  });
});

describe('headToHead', () => {
  it('counts_games_on_opposite_sides_newest_first', () => {
    const h2h = headToHead(db, 'name:jo', 'name:lee');
    expect([h2h.aWins, h2h.bWins]).toEqual([1, 1]);
    expect(h2h.games.map((g) => [g.id, g.side, g.outcome])).toEqual([
      [GAME_B_ID, 0, 'loss'],
      [GAME_A_ID, 0, 'win'],
    ]);
  });

  it('a_left_play_wins_nothing_and_the_opponent_still_wins', () => {
    expect(headToHead(db, 'name:max', 'name:lee')).toMatchObject({ aWins: 1, bWins: 1 });
    expect(headToHead(db, 'name:max', 'name:lee').games.map((g) => [g.id, g.outcome])).toEqual([
      [GAME_B_ID, 'left'],
      [GAME_A_ID, 'win'],
    ]);
    expect(headToHead(db, 'name:lee', 'name:max')).toMatchObject({ aWins: 1, bWins: 1 });
  });

  it('teammates_have_no_games', () => {
    expect(headToHead(db, 'name:jo', 'name:max')).toEqual({ aWins: 0, bWins: 0, games: [] });
  });

  it('a_name_against_itself_has_no_games_even_on_both_sides', () => {
    importResultFile(db, GAME_C);
    expect(headToHead(db, 'name:player', 'name:player')).toEqual({ aWins: 0, bWins: 0, games: [] });
  });

  it('an_unknown_key_has_no_games', () => {
    expect(headToHead(db, 'name:jo', 'name:nobody')).toEqual({ aWins: 0, bWins: 0, games: [] });
  });

  it('follows_claims', () => {
    claim(db, '111', 'jo');
    expect(headToHead(db, 'acct:111', 'name:lee').games).toHaveLength(2);
    expect(headToHead(db, 'name:jo', 'name:lee').games).toEqual([]);
  });
});

describe('player', () => {
  it('an_unknown_key_is_null', () => {
    expect(player(db, 'name:nobody')).toBeNull();
    expect(player(db, 'acct:999')).toBeNull();
    expect(player(db, 'jo')).toBeNull();
  });

  it('a_name_has_its_record_names_and_log_newest_first', () => {
    const page = player(db, 'name:jo')!;
    expect(page).toMatchObject({ key: 'name:jo', displayName: 'Jo', names: ['jo'] });
    expect(page.record).toEqual(standings(db).find((r) => r.key === 'name:jo'));
    expect(page.log.map((g) => [g.id, g.side, g.outcome])).toEqual([
      [GAME_B_ID, 0, 'loss'],
      [GAME_A_ID, 0, 'win'],
    ]);
  });

  it('a_log_row_carries_the_game_summary', () => {
    const row = player(db, 'name:jo')!.log[1]!;
    expect(row).toEqual({
      id: GAME_A_ID, playedAt: GAME_A_AT, durationS: 512.4,
      court: { id: 'LOT9', name: 'Lot 9' },
      teams: [{ id: 3, name: 'Harbor Hawks' }, { id: 7, name: 'Mesa Coyotes' }],
      score: [21, 17], winner: 0, side: 0, outcome: 'win',
    });
  });

  it('averages_every_default_stat_with_gamebreakers_as_both_levels', () => {
    expect(player(db, 'name:jo')!.averages).toEqual({
      points: 7.5, assists: 1.5, rebounds: 3, steals: 0.5, blocks: 0, dunks: 1, trick_points: 800, gamebreakers: 0.5,
    });
    expect(player(db, 'name:lee')!.averages.gamebreakers).toBe(1);
  });

  it('an_account_has_its_profile_and_every_claimed_name', () => {
    claim(db, '111', 'lee', 'Harbor Jo', 'a1b2c3');
    claim(db, '111', 'jo');
    const page = player(db, 'acct:111')!;
    expect(page).toMatchObject({ key: 'acct:111', displayName: 'Harbor Jo', avatar: 'a1b2c3', names: ['jo', 'lee'] });
    expect(page.record).toMatchObject({ wins: 2, losses: 2, games: 4 });
    expect(page.log.map((g) => g.id)).toEqual([GAME_B_ID, GAME_B_ID, GAME_A_ID, GAME_A_ID]);
  });

  it('a_claimed_name_key_is_null', () => {
    claim(db, '111', 'jo');
    expect(player(db, 'name:jo')).toBeNull();
  });

  it('a_name_on_both_sides_logs_each_play', () => {
    importResultFile(db, GAME_C);
    expect(player(db, 'name:player')!.log.map((g) => [g.id, g.side, g.outcome])).toEqual([
      [GAME_C_ID, 0, 'win'],
      [GAME_C_ID, 1, 'loss'],
    ]);
  });
});

describe('recentGames', () => {
  it('lists_games_newest_first_without_a_player_view', () => {
    importResultFile(db, GAME_C);
    const rows = recentGames(db);
    expect(rows.map((g) => g.id)).toEqual([GAME_C_ID, GAME_B_ID, GAME_A_ID]);
    expect(rows[1]).toEqual({
      id: GAME_B_ID, playedAt: GAME_B_AT, durationS: 287.15,
      court: { id: 'PIER', name: null },
      teams: [{ id: 3, name: 'Harbor Hawks' }, { id: 12, name: null }],
      score: [14, 21], winner: 1,
    });
  });

  it('honours_the_limit', () => {
    expect(recentGames(db, 1).map((g) => g.id)).toEqual([GAME_B_ID]);
  });
});

describe('game', () => {
  it('an_unknown_id_is_null', () => {
    expect(game(db, 'nope')).toBeNull();
  });

  it('has_the_meta', () => {
    expect(game(db, GAME_A_ID)!.meta).toMatchObject({
      id: GAME_A_ID, playedAt: GAME_A_AT, durationS: 512.4, serverMatch: 'park', round: 0,
      court: { id: 'LOT9', name: 'Lot 9' },
      teams: [{ id: 3, name: 'Harbor Hawks' }, { id: 7, name: 'Mesa Coyotes' }],
      score: [21, 17], winner: 0,
    });
  });

  it('has_its_people_with_keys_stats_and_claims', () => {
    claim(db, '111', 'jo');
    const people = game(db, GAME_A_ID)!.people;
    expect(people.map((p) => [p.slot, p.displayName, p.side, p.outcome, p.key, p.claimed])).toEqual([
      [0, 'Jo', 0, 'win', 'acct:111', true],
      [1, 'Max', 0, 'win', 'name:max', false],
      [2, 'Lee', 1, 'loss', 'name:lee', false],
    ]);
    expect(people[0]!.stats.points).toBe(9);
    expect(people[2]!.stats.level2_gamebreakers).toBe(1);
  });

  it('has_computer_rows_sides_and_characters', () => {
    const page = game(db, GAME_A_ID)!;
    expect(page.computer.map((c) => [c.slot, c.side, c.outcome, c.stats.points])).toEqual([
      [3, 0, 'win', 4],
      [4, 1, 'loss', 6],
    ]);
    expect(page.sides.map((s) => [s.side, s.score, s.stats.points, s.sideStats.biggest_lead])).toEqual([
      [0, 21, 21, 6],
      [1, 17, 17, 2],
    ]);
    expect(page.characters).toHaveLength(6);
    expect(page.characters[0]).toMatchObject({ actor: 0, side: 0, recordId: 41, name: 'Ada Reyes' });
    expect(page.characters[2]!.name).toBeNull();
  });
});
