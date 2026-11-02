import { DatabaseSync } from 'node:sqlite';

/** The schema this code creates; recorded as SQLite's `user_version`. */
const SCHEMA_VERSION = 1;

/**
 * The tables. The core (`accounts` … `sides`, `sessions`) knows nothing about
 * basketball, so another game's importer can share it; `streetball_characters`
 * is this game's own. Timestamps are ISO-8601 UTC text. Accounts join to plays
 * through `name_claims` at query time, never by copying into `participants`.
 */
const TABLES = `
CREATE TABLE IF NOT EXISTS accounts (
  discord_id   TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  avatar       TEXT,
  created_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS name_claims (
  game            TEXT NOT NULL,
  name_normalized TEXT NOT NULL,
  discord_id      TEXT NOT NULL REFERENCES accounts (discord_id) ON DELETE CASCADE,
  claimed_at      TEXT NOT NULL,
  UNIQUE (game, name_normalized)
) STRICT;

CREATE TABLE IF NOT EXISTS games (
  id           TEXT PRIMARY KEY,
  game         TEXT NOT NULL,
  played_at    TEXT NOT NULL,
  duration_s   REAL NOT NULL,
  server_match TEXT NOT NULL,
  round        INTEGER NOT NULL,
  meta_json    TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS participants (
  game_id         TEXT NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  slot            INTEGER NOT NULL,
  side            INTEGER NOT NULL,
  display_name    TEXT NOT NULL,
  name_normalized TEXT,
  is_computer     INTEGER NOT NULL CHECK (is_computer IN (0, 1)),
  outcome         TEXT NOT NULL CHECK (outcome IN ('win', 'loss', 'left')),
  stats_json      TEXT NOT NULL,
  PRIMARY KEY (game_id, slot)
) STRICT;

CREATE INDEX IF NOT EXISTS participants_by_name ON participants (name_normalized);

CREATE TABLE IF NOT EXISTS sides (
  game_id    TEXT NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  side       INTEGER NOT NULL,
  score      INTEGER NOT NULL,
  stats_json TEXT NOT NULL,
  PRIMARY KEY (game_id, side)
) STRICT;

CREATE TABLE IF NOT EXISTS streetball_characters (
  game_id    TEXT NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  actor      INTEGER NOT NULL,
  side       INTEGER NOT NULL,
  record_id  INTEGER NOT NULL,
  name       TEXT,
  stats_json TEXT NOT NULL,
  PRIMARY KEY (game_id, actor)
) STRICT;

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  discord_id TEXT NOT NULL REFERENCES accounts (discord_id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
) STRICT;
`;

/**
 * Opens (or creates) the site's database at `path` (`':memory:'` in tests),
 * creating any missing table. node:sqlite enforces foreign keys by default.
 */
export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(TABLES);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  return db;
}
