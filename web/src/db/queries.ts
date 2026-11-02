import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';

/** The stats every page shows; `gamebreakers` is level 1 plus level 2. */
export type DefaultStat =
  | 'points' | 'assists' | 'rebounds' | 'steals' | 'blocks' | 'dunks' | 'trick_points' | 'gamebreakers';

/** The default stats in display order. */
export const DEFAULT_STATS: readonly DefaultStat[] = [
  'points', 'assists', 'rebounds', 'steals', 'blocks', 'dunks', 'trick_points', 'gamebreakers',
];

/** A schema-1 stats object: the 15 stat keys, by name. */
export type Stats = Record<string, number>;
export type Outcome = 'win' | 'loss' | 'left';
export type Court = { id: string; name: string | null };
export type Team = { id: number; name: string | null };

/**
 * One row of the standings. `key` is `acct:<discord_id>` for an account (all
 * its claimed names together) or `name:<normalized>` for an unclaimed name.
 * `avatar` is Discord's avatar hash, present only for an account that has one.
 */
export type StandingRow = {
  key: string;
  displayName: string;
  avatar?: string;
  wins: number;
  losses: number;
  games: number;
  winPct: number | null;
  lastPlayed: string;
};

/** What a list of games shows about one game. `score` and `teams` are by side. */
export type GameSummary = {
  id: string;
  playedAt: string;
  durationS: number;
  court: Court;
  teams: Team[];
  score: number[];
  winner: number;
};

/** A game in a list; on a player's log or a head-to-head, that player's side and outcome. */
export type GameLogRow = GameSummary & { side?: number; outcome?: Outcome };

export type PlayerPage = {
  key: string;
  displayName: string;
  avatar?: string;
  names: string[];
  record: StandingRow;
  averages: Record<DefaultStat, number>;
  log: GameLogRow[];
};

export type HeadToHead = { aWins: number; bWins: number; games: GameLogRow[] };

export type GameMeta = GameSummary & { serverMatch: string; round: number; rules: Record<string, unknown> };
export type GameSide = { side: number; score: number; stats: Stats; sideStats: Record<string, unknown> };
/** One `people` line as the file recorded it; `claimed` when `key` is an account. */
export type GamePerson = {
  slot: number; side: number; displayName: string; outcome: Outcome; key: string; claimed: boolean; stats: Stats;
};
export type GameComputer = { slot: number; side: number; outcome: Outcome; stats: Stats };
export type GameCharacter = { actor: number; side: number; recordId: number; name: string | null; stats: Stats };

export type GamePage = {
  meta: GameMeta;
  sides: GameSide[];
  people: GamePerson[];
  computer: GameComputer[];
  characters: GameCharacter[];
};

/** The game whose results and claims these queries read. */
const GAME = 'streetball';

/**
 * `seats`: every human participant row of this game's results with its
 * player key, worked out here and nowhere else (claims join at query time).
 */
const SEATS = `seats AS (
  SELECT p.game_id, p.slot, p.side, p.display_name, p.outcome, p.stats_json, g.played_at, c.discord_id,
    CASE WHEN c.discord_id IS NULL THEN 'name:' || p.name_normalized ELSE 'acct:' || c.discord_id END AS key
  FROM participants p
  JOIN games g ON g.id = p.game_id AND g.game = '${GAME}'
  LEFT JOIN name_claims c ON c.game = '${GAME}' AND c.name_normalized = p.name_normalized
  WHERE p.is_computer = 0
)`;

/**
 * `plays`: one row per (game, key, side) (Ruling R15). Rows of one key on one
 * side are one person who rejoined: their outcome is the side's result when any
 * row was seated at the end, else `left`; `stats_list` holds every row's stats.
 */
const PLAYS = `${SEATS},
plays AS (
  SELECT game_id, key, side, MAX(discord_id) AS discord_id, MAX(played_at) AS played_at,
    COALESCE(MAX(NULLIF(outcome, 'left')), 'left') AS outcome,
    json_group_array(json(stats_json) ORDER BY slot) AS stats_list
  FROM seats GROUP BY game_id, key, side
)`;

/** Each key's record, and the display name of its most recent seat (R7). */
const STANDING_SELECT = `WITH ${PLAYS},
records AS (
  SELECT key, MAX(discord_id) AS discord_id, SUM(outcome = 'win') AS wins, SUM(outcome = 'loss') AS losses,
    COUNT(*) AS games, MAX(played_at) AS last_played
  FROM plays GROUP BY key
),
latest AS (
  SELECT key, display_name,
    ROW_NUMBER() OVER (PARTITION BY key ORDER BY played_at DESC, game_id DESC, slot DESC) AS n
  FROM seats
)
SELECT r.key, COALESCE(a.display_name, l.display_name) AS display_name, a.avatar,
  r.wins, r.losses, r.games, r.last_played,
  CASE WHEN r.wins + r.losses > 0 THEN CAST(r.wins AS REAL) / (r.wins + r.losses) END AS win_pct
FROM records r
JOIN latest l ON l.key = r.key AND l.n = 1
LEFT JOIN accounts a ON a.discord_id = r.discord_id`;

/** A game's summary columns, read from `games g`. */
const GAME_COLUMNS = `g.id, g.played_at, g.duration_s, g.meta_json,
  (SELECT json_group_array(s.score ORDER BY s.side) FROM sides s WHERE s.game_id = g.id) AS scores_json`;

const NEWEST_FIRST = 'g.played_at DESC, g.id DESC';

// ------------------------------------------------------------------- queries

/** Every human player key's record: best win rate, then most wins, then name. */
export function standings(db: DatabaseSync): StandingRow[] {
  const order = 'ORDER BY win_pct IS NULL, win_pct DESC, r.wins DESC, display_name COLLATE NOCASE, r.key';
  return _all(db, `${STANDING_SELECT} ${order}`).map(_toStandingRow);
}

/** A player key's page, or null when the key has no plays. */
export function player(db: DatabaseSync, key: string): PlayerPage | null {
  const record = _standing(db, key);
  if (record === null) return null;
  return {
    key,
    displayName: record.displayName,
    ...(record.avatar === undefined ? {} : { avatar: record.avatar }),
    names: _names(db, key),
    record,
    averages: _averages(db, key),
    log: _playerLog(db, key),
  };
}

/**
 * The games where a play of `a` and a play of `b` were on opposite sides,
 * newest first, from a's side. A game counts a win for whichever of them had a
 * winning play in it; a `left` play wins nothing. A key never plays itself.
 */
export function headToHead(db: DatabaseSync, a: string, b: string): HeadToHead {
  if (a === b) return { aWins: 0, bWins: 0, games: [] };
  const rows = _headToHeadRows(db, a, b);
  return {
    aWins: rows.filter((row) => row.a_won === 1).length,
    bWins: rows.filter((row) => row.b_won === 1).length,
    games: rows.map(_toLogRow),
  };
}

/** A game's page, or null when there is no such game. */
export function game(db: DatabaseSync, id: string): GamePage | null {
  const row = _get(db, `SELECT ${GAME_COLUMNS}, g.server_match, g.round FROM games g WHERE g.id = ? AND g.game = ?`, id, GAME);
  if (row === undefined) return null;
  return {
    meta: _toMeta(row),
    sides: _sides(db, id),
    people: _people(db, id),
    computer: _computer(db, id),
    characters: _characters(db, id),
  };
}

/** The `limit` most recent games, newest first. */
export function recentGames(db: DatabaseSync, limit = 20): GameLogRow[] {
  return _all(db, `SELECT ${GAME_COLUMNS} FROM games g WHERE g.game = ? ORDER BY ${NEWEST_FIRST} LIMIT ?`, GAME, limit)
    .map(_toLogRow);
}

/** A stats object's default stats; gamebreakers = level 1 + level 2. */
export function defaultStats(stats: Stats): Record<DefaultStat, number> {
  const { points, assists, rebounds, steals, blocks, dunks, trick_points } = stats;
  const gamebreakers = (stats.level1_gamebreakers ?? 0) + (stats.level2_gamebreakers ?? 0);
  return _zeroFilled({ points, assists, rebounds, steals, blocks, dunks, trick_points, gamebreakers });
}

// ------------------------------------------------------------------- helpers

type Row = Record<string, SQLOutputValue>;

function _all(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): Row[] {
  return db.prepare(sql).all(...params);
}

function _get(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): Row | undefined {
  return db.prepare(sql).get(...params);
}

function _json<T>(value: SQLOutputValue): T {
  return JSON.parse(value as string) as T;
}

function _standing(db: DatabaseSync, key: string): StandingRow | null {
  const row = _get(db, `${STANDING_SELECT} WHERE r.key = ?`, key);
  return row === undefined ? null : _toStandingRow(row);
}

function _toStandingRow(row: Row): StandingRow {
  return {
    key: row.key as string,
    displayName: row.display_name as string,
    ...(row.avatar === null ? {} : { avatar: row.avatar as string }),
    wins: row.wins as number,
    losses: row.losses as number,
    games: row.games as number,
    winPct: row.win_pct as number | null,
    lastPlayed: row.last_played as string,
  };
}

/** An account's claimed names, sorted; an unclaimed name is its own. */
function _names(db: DatabaseSync, key: string): string[] {
  if (!key.startsWith('acct:')) return [key.slice('name:'.length)];
  const sql = 'SELECT name_normalized FROM name_claims WHERE game = ? AND discord_id = ? ORDER BY name_normalized';
  return _all(db, sql, GAME, key.slice('acct:'.length)).map((row) => row.name_normalized as string);
}

/** Each default stat averaged over the key's plays (a rejoin's rows summed). */
function _averages(db: DatabaseSync, key: string): Record<DefaultStat, number> {
  const plays = _all(db, `WITH ${PLAYS} SELECT stats_list FROM plays WHERE key = ?`, key)
    .map((row) => defaultStats(_sumStats(_json<Stats[]>(row.stats_list))));
  const averages = _zeroFilled({});
  for (const stat of DEFAULT_STATS) {
    averages[stat] = plays.reduce((sum, play) => sum + play[stat], 0) / plays.length;
  }
  return averages;
}

function _sumStats(lines: Stats[]): Stats {
  const sum: Stats = {};
  for (const line of lines) {
    for (const [stat, value] of Object.entries(line)) sum[stat] = (sum[stat] ?? 0) + value;
  }
  return sum;
}

function _zeroFilled(stats: Partial<Record<DefaultStat, number>>): Record<DefaultStat, number> {
  return Object.fromEntries(DEFAULT_STATS.map((stat) => [stat, stats[stat] ?? 0])) as Record<DefaultStat, number>;
}

function _playerLog(db: DatabaseSync, key: string): GameLogRow[] {
  const sql = `WITH ${PLAYS}
    SELECT ${GAME_COLUMNS}, pl.side, pl.outcome
    FROM plays pl JOIN games g ON g.id = pl.game_id
    WHERE pl.key = ? ORDER BY ${NEWEST_FIRST}, pl.side`;
  return _all(db, sql, key).map(_toLogRow);
}

/** One row per game where `a` and `b` played on opposite sides, from a's lowest such side. */
function _headToHeadRows(db: DatabaseSync, a: string, b: string): Row[] {
  const sql = `WITH ${PLAYS},
    meetings AS (
      SELECT pa.game_id, MIN(pa.side) AS side, MAX(pa.outcome = 'win') AS a_won, MAX(pb.outcome = 'win') AS b_won
      FROM plays pa JOIN plays pb ON pb.game_id = pa.game_id AND pb.side <> pa.side
      WHERE pa.key = :a AND pb.key = :b
      GROUP BY pa.game_id
    )
    SELECT ${GAME_COLUMNS}, m.side, pa.outcome, m.a_won, m.b_won
    FROM meetings m
    JOIN games g ON g.id = m.game_id
    JOIN plays pa ON pa.game_id = m.game_id AND pa.key = :a AND pa.side = m.side
    ORDER BY ${NEWEST_FIRST}`;
  return db.prepare(sql).all({ a, b });
}

type StoredMeta = { court: Court; teams: Team[]; rules: Record<string, unknown>; winner: number };

function _toSummary(row: Row): GameSummary {
  const meta = _json<StoredMeta>(row.meta_json);
  return {
    id: row.id as string,
    playedAt: row.played_at as string,
    durationS: row.duration_s as number,
    court: meta.court,
    teams: meta.teams,
    score: _json<number[]>(row.scores_json),
    winner: meta.winner,
  };
}

function _toLogRow(row: Row): GameLogRow {
  const summary = _toSummary(row);
  if (typeof row.side !== 'number') return summary;
  return { ...summary, side: row.side, outcome: row.outcome as Outcome };
}

function _toMeta(row: Row): GameMeta {
  const { rules } = _json<StoredMeta>(row.meta_json);
  return { ..._toSummary(row), serverMatch: row.server_match as string, round: row.round as number, rules };
}

function _sides(db: DatabaseSync, id: string): GameSide[] {
  return _all(db, 'SELECT side, score, stats_json FROM sides WHERE game_id = ? ORDER BY side', id).map((row) => {
    const { stats, side_stats } = _json<{ stats: Stats; side_stats: Record<string, unknown> }>(row.stats_json);
    return { side: row.side as number, score: row.score as number, stats, sideStats: side_stats };
  });
}

/** The game's people, one per `people` line (a rejoin shows both lines), with their keys. */
function _people(db: DatabaseSync, id: string): GamePerson[] {
  const sql = `WITH ${SEATS} SELECT slot, side, display_name, outcome, key, discord_id, stats_json
    FROM seats WHERE game_id = ? ORDER BY slot`;
  return _all(db, sql, id).map((row) => ({
    slot: row.slot as number,
    side: row.side as number,
    displayName: row.display_name as string,
    outcome: row.outcome as Outcome,
    key: row.key as string,
    claimed: row.discord_id !== null,
    stats: _json<Stats>(row.stats_json),
  }));
}

function _computer(db: DatabaseSync, id: string): GameComputer[] {
  const sql = 'SELECT slot, side, outcome, stats_json FROM participants WHERE game_id = ? AND is_computer = 1 ORDER BY slot';
  return _all(db, sql, id).map((row) => ({
    slot: row.slot as number,
    side: row.side as number,
    outcome: row.outcome as Outcome,
    stats: _json<Stats>(row.stats_json),
  }));
}

function _characters(db: DatabaseSync, id: string): GameCharacter[] {
  const sql = 'SELECT actor, side, record_id, name, stats_json FROM streetball_characters WHERE game_id = ? ORDER BY actor';
  return _all(db, sql, id).map((row) => ({
    actor: row.actor as number,
    side: row.side as number,
    recordId: row.record_id as number,
    name: row.name as string | null,
    stats: _json<Stats>(row.stats_json),
  }));
}
