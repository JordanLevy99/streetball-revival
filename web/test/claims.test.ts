import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { claimName, claimsOf, releaseName } from '../src/claims.ts';
import { importResultFile } from '../src/db/importer.ts';
import { standings } from '../src/db/queries.ts';
import { openDb } from '../src/db/schema.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const JO = '111';
const LEE = '222';

/** Inserts an account row, as sign-in (Task 4) will before any claim. */
function addAccount(db: DatabaseSync, discordId: string, displayName: string): void {
  const now = '2026-11-01T05:00:00Z';
  db.prepare('INSERT INTO accounts (discord_id, display_name, avatar, created_at, last_seen_at) VALUES (?, ?, NULL, ?, ?)')
    .run(discordId, displayName, now, now);
}

function claimRows(db: DatabaseSync): Record<string, unknown>[] {
  return db.prepare('SELECT game, name_normalized, discord_id, claimed_at FROM name_claims ORDER BY name_normalized').all();
}

let db: DatabaseSync;

beforeEach(() => {
  db = openDb(':memory:');
  addAccount(db, JO, 'Harbor Jo');
  addAccount(db, LEE, 'Lot 9 Lee');
});

afterEach(() => {
  db.close();
});

describe('claimName', () => {
  it('claims_a_free_name_then_reports_it_already_yours', () => {
    expect(claimName(db, JO, 'Jo')).toBe('claimed');
    expect(claimName(db, JO, 'Jo')).toBe('already-yours');
    expect(claimsOf(db, JO)).toEqual(['jo']);
  });

  it('a_second_account_cannot_take_the_same_name_padded_and_upper_cased', () => {
    expect(claimName(db, JO, 'Jo')).toBe('claimed');
    expect(claimName(db, LEE, ' JO ')).toBe('taken');
    expect(claimsOf(db, LEE)).toEqual([]);
  });

  it('names_differing_only_by_case_or_spaces_are_one_name', () => {
    expect(claimName(db, JO, 'JLevy ')).toBe('claimed');
    expect(claimName(db, LEE, 'jlevy')).toBe('taken');
    expect(claimName(db, JO, '  jLEVY')).toBe('already-yours');
    expect(claimRows(db)).toHaveLength(1);
  });

  it('collapses_inner_whitespace_like_the_importer', () => {
    expect(claimName(db, JO, 'Lot  \t Nine')).toBe('claimed');
    expect(claimsOf(db, JO)).toEqual(['lot nine']);
  });

  it('a_name_never_seen_in_a_game_can_be_claimed', () => {
    expect(claimName(db, JO, 'Harbor Hawk')).toBe('claimed');
    expect(claimsOf(db, JO)).toEqual(['harbor hawk']);
  });

  it('an_empty_or_blank_name_is_invalid', () => {
    expect(claimName(db, JO, '')).toBe('invalid');
    expect(claimName(db, JO, ' \t\n ')).toBe('invalid');
    expect(claimRows(db)).toEqual([]);
  });

  it('a_name_over_32_characters_after_normalizing_is_invalid', () => {
    expect(claimName(db, JO, 'a'.repeat(33))).toBe('invalid');
    expect(claimName(db, JO, `  ${'b'.repeat(32)}  `)).toBe('claimed');
    expect(claimRows(db)).toHaveLength(1);
  });

  it('measures_length_in_code_points_not_utf16_units', () => {
    expect(claimName(db, JO, '\u{1F3C0}'.repeat(32))).toBe('claimed');
    expect(claimName(db, JO, '\u{1F3C0}'.repeat(33))).toBe('invalid');
  });

  it('stores_rows_for_streetball_with_an_iso_utc_time', () => {
    claimName(db, JO, 'Jo');
    const [row] = claimRows(db);
    expect(row).toMatchObject({ game: 'streetball', name_normalized: 'jo', discord_id: JO });
    expect(row!.claimed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it('a_claim_of_the_same_name_in_another_game_does_not_block_streetball', () => {
    db.prepare("INSERT INTO name_claims (game, name_normalized, discord_id, claimed_at) VALUES ('other', 'jo', ?, '2026-11-01T05:00:00Z')")
      .run(LEE);
    expect(claimName(db, JO, 'Jo')).toBe('claimed');
  });

  it('does_not_create_an_account', () => {
    expect(() => claimName(db, '999', 'Jo')).toThrow();
    expect(db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE discord_id = '999'").get()).toEqual({ n: 0 });
  });

  it('links_past_games_to_the_account_retroactively', () => {
    importResultFile(db, join(FIXTURES, 'game-a.json'));
    importResultFile(db, join(FIXTURES, 'game-b.json'));
    const before = standings(db).find((r) => r.key === 'name:jo')!;

    expect(claimName(db, JO, ' JO ')).toBe('claimed');

    const rows = standings(db);
    expect(rows.find((r) => r.key === 'name:jo')).toBeUndefined();
    expect(rows.find((r) => r.key === `acct:${JO}`)).toMatchObject({
      displayName: 'Harbor Jo', wins: before.wins, losses: before.losses, games: before.games,
    });
  });
});

describe('releaseName', () => {
  it('a_non_owner_cannot_release_and_the_claim_stays', () => {
    claimName(db, JO, 'Jo');
    expect(releaseName(db, LEE, 'Jo')).toBe('not-yours');
    expect(claimsOf(db, JO)).toEqual(['jo']);
  });

  it('an_unclaimed_name_is_not_yours', () => {
    expect(releaseName(db, JO, 'Jo')).toBe('not-yours');
    expect(releaseName(db, JO, '')).toBe('not-yours');
  });

  it('the_owner_releases_with_any_spelling_and_the_other_account_can_then_claim', () => {
    claimName(db, JO, 'Jo');
    expect(releaseName(db, JO, ' JO ')).toBe('released');
    expect(claimsOf(db, JO)).toEqual([]);
    expect(claimName(db, LEE, 'jo')).toBe('claimed');
    expect(claimsOf(db, LEE)).toEqual(['jo']);
  });
});

describe('claimsOf', () => {
  it('lists_only_that_accounts_normalized_names_alphabetically', () => {
    claimName(db, JO, 'Max');
    claimName(db, JO, 'Jo');
    claimName(db, LEE, 'Lee');
    expect(claimsOf(db, JO)).toEqual(['jo', 'max']);
    expect(claimsOf(db, LEE)).toEqual(['lee']);
    expect(claimsOf(db, '999')).toEqual([]);
  });
});
