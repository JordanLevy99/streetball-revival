import type { DatabaseSync } from 'node:sqlite';

import { normalizeName } from './db/importer.ts';

/** What claiming a name did. `invalid`: empty after normalizing, or too long. */
export type ClaimOutcome = 'claimed' | 'already-yours' | 'taken' | 'invalid';

/** What releasing a name did. */
export type ReleaseOutcome = 'released' | 'not-yours';

/** The game these claims are for; every `name_claims` row carries it. */
const GAME = 'streetball';

/** The longest claimable name, in code points of its normalized form. */
const MAX_NAME_LENGTH = 32;

/**
 * Claims the in-game `name` for the account `discordId`, which must already
 * exist (sign-in creates accounts). Names are matched normalized, so " JO "
 * and "jo" are one name. The table's UNIQUE (game, name_normalized) decides
 * who holds a name, so two racing claims cannot both win.
 */
export function claimName(db: DatabaseSync, discordId: string, name: string): ClaimOutcome {
  const normalized = normalizeName(name);
  if (!_isClaimable(normalized)) return 'invalid';
  if (_insertClaim(db, discordId, normalized)) return 'claimed';
  return _ownerOf(db, normalized) === discordId ? 'already-yours' : 'taken';
}

/** Releases `name` if `discordId` holds it; anyone else's (or no one's) is `not-yours`. */
export function releaseName(db: DatabaseSync, discordId: string, name: string): ReleaseOutcome {
  const result = db
    .prepare('DELETE FROM name_claims WHERE game = ? AND name_normalized = ? AND discord_id = ?')
    .run(GAME, normalizeName(name), discordId);
  return result.changes > 0 ? 'released' : 'not-yours';
}

/** The normalized names `discordId` holds, alphabetically. */
export function claimsOf(db: DatabaseSync, discordId: string): string[] {
  return db
    .prepare('SELECT name_normalized FROM name_claims WHERE game = ? AND discord_id = ? ORDER BY name_normalized')
    .all(GAME, discordId)
    .map((row) => row.name_normalized as string);
}

function _isClaimable(normalized: string): boolean {
  const length = [...normalized].length;
  return length > 0 && length <= MAX_NAME_LENGTH;
}

/** Inserts the claim unless the name is already held; true if it was inserted. */
function _insertClaim(db: DatabaseSync, discordId: string, normalized: string): boolean {
  const result = db
    .prepare(
      `INSERT INTO name_claims (game, name_normalized, discord_id, claimed_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (game, name_normalized) DO NOTHING`,
    )
    .run(GAME, normalized, discordId, _nowUtc());
  return result.changes > 0;
}

function _ownerOf(db: DatabaseSync, normalized: string): string | undefined {
  const row = db
    .prepare('SELECT discord_id FROM name_claims WHERE game = ? AND name_normalized = ?')
    .get(GAME, normalized);
  return row?.discord_id as string | undefined;
}

/** Now as ISO-8601 UTC to the second, like the result files' `played_at`. */
function _nowUtc(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}
