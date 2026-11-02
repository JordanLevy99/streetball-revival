import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import type { DiscordIdentity } from './discord.ts';

/** How long a sign-in lasts, in seconds (the `sid` cookie's Max-Age). */
export const SESSION_MAX_AGE_S = 30 * 24 * 60 * 60;

/** How long a sign-in attempt may take, in seconds (the `oauth_state` cookie's Max-Age). */
export const OAUTH_STATE_MAX_AGE_S = 10 * 60;

const SESSION_ID_BYTES = 32;
const OAUTH_STATE_BYTES = 16;

/**
 * Starts a session for `discordId` (an existing account) and returns its id:
 * 32 random bytes, base64url. Nothing is signed; the row is the session.
 */
export function createSession(db: DatabaseSync, discordId: string, now: Date): string {
  const sid = randomBytes(SESSION_ID_BYTES).toString('base64url');
  const expiresAt = new Date(now.getTime() + SESSION_MAX_AGE_S * 1000);
  db.prepare('INSERT INTO sessions (id, discord_id, expires_at) VALUES (?, ?, ?)').run(
    sid,
    discordId,
    _isoUtc(expiresAt),
  );
  return sid;
}

/**
 * The discord_id signed in as `sid`, or null if unknown or expired. An expired
 * row, or one whose expiry can't be read, is deleted.
 */
export function sessionAccount(db: DatabaseSync, sid: string, now: Date): string | null {
  const row = db.prepare('SELECT discord_id, expires_at FROM sessions WHERE id = ?').get(sid);
  if (row === undefined) return null;
  if (!(Date.parse(row.expires_at as string) > now.getTime())) {
    endSession(db, sid);
    return null;
  }
  return row.discord_id as string;
}

/** Signs `sid` out; unknown ids are ignored. */
export function endSession(db: DatabaseSync, sid: string): void {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
}

/** Records a sign-in: creates the account, or refreshes its name, avatar and last_seen_at. */
export function upsertAccount(db: DatabaseSync, identity: DiscordIdentity, now: Date): void {
  const seen = _isoUtc(now);
  db.prepare(
    `INSERT INTO accounts (discord_id, display_name, avatar, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (discord_id) DO UPDATE SET
       display_name = excluded.display_name, avatar = excluded.avatar, last_seen_at = excluded.last_seen_at`,
  ).run(identity.id, identity.name, identity.avatar, seen, seen);
}

/** A fresh OAuth `state`: 16 random bytes, base64url. */
export function newOAuthState(): string {
  return randomBytes(OAUTH_STATE_BYTES).toString('base64url');
}

/** Whether two states match, in constant time. Missing, empty or different-length values never match. */
export function sameState(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** ISO-8601 UTC to the second, like every other timestamp in the database. */
function _isoUtc(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
