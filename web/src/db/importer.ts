import { mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/** What importing one result file did. */
export type ImportOutcome = 'imported' | 'duplicate' | 'invalid';

/** How many files of a folder each outcome took. */
export type ImportCounts = Record<ImportOutcome, number>;

/** Where `importPending` moves a file once it has been read. */
const IMPORTED_DIR = 'imported';
const REJECTED_DIR = 'rejected';

/** The game every file this importer accepts is from. */
const GAME = 'streetball';

/** A computer row's display name. */
const COMPUTER_NAME = 'Computer';

/** Stats 0..14, as every schema-1 stats object names them. */
const STAT_KEYS = [
  'points', 'dunks', 'alley_oops', 'assists', 'rebounds', 'steals', 'blocks', 'field_goals',
  'threes', 'three_attempts', 'attempts', 'trick_points', 'level1_gamebreakers',
  'level2_gamebreakers', 'slams',
] as const;

type Stats = Record<(typeof STAT_KEYS)[number], number>;
type Person = { name: string; side: number; seated_at_end: boolean; stats: Stats };
type ComputerLine = { side: number; stats: Stats };
type Character = { actor: number; side: number; record: number; name: string | null; stats: Stats };
type SideLine = { side: number; score: number; stats: Stats; side_stats: object };

/** The parts of a schema-1 result file this importer reads. */
type ResultFile = {
  id: string;
  played_at: string;
  duration_s: number;
  server_match: string;
  round: number;
  /** The round's random seed (a u32); absent from files written before it was added. */
  seed?: number;
  /** The roster mod the round used (`base`: its id in lowercase hex, or null for none); may be absent. */
  roster?: { base: string | null };
  court: { id: string; name: string | null };
  teams: { id: number; name: string | null }[];
  rules: object;
  winner: number;
  people: Person[];
  computer: ComputerLine[];
  characters: Character[];
  sides: SideLine[];
};

/** SQLite's primary result code for a constraint violation. */
const SQLITE_CONSTRAINT = 19;

/**
 * A player's name as names are matched: NFKC, trimmed, inner whitespace
 * collapsed to one space, lower-cased.
 */
export function normalizeName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Imports the schema-1 result file at `path` in one transaction, keyed by the
 * file's `id`. A file that cannot be read, parsed or validated, or that breaks
 * a table's constraint, is `invalid` and leaves the database unchanged.
 */
export function importResultFile(db: DatabaseSync, path: string): ImportOutcome {
  const file = _parseResultFile(_readJson(path));
  return file === null ? 'invalid' : _store(db, file);
}

/**
 * Imports each `*.json` file directly in `resultsDir` (oldest name first),
 * then moves it to `imported/` (imported or duplicate) or `rejected/`
 * (invalid). In-flight `*.json.tmp` files and everything else stay put.
 */
export function importPending(db: DatabaseSync, resultsDir: string): ImportCounts {
  const counts: ImportCounts = { imported: 0, duplicate: 0, invalid: 0 };
  for (const name of _pendingFiles(resultsDir)) {
    const outcome = importResultFile(db, join(resultsDir, name));
    _moveInto(resultsDir, outcome === 'invalid' ? REJECTED_DIR : IMPORTED_DIR, name);
    counts[outcome] += 1;
  }
  return counts;
}

function _pendingFiles(resultsDir: string): string[] {
  return readdirSync(resultsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort();
}

function _moveInto(resultsDir: string, subdir: string, name: string): void {
  const target = join(resultsDir, subdir);
  mkdirSync(target, { recursive: true });
  renameSync(join(resultsDir, name), join(target, name));
}

/** The file's JSON, or `undefined` when it cannot be read or parsed. */
function _readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- validation

type Check = (value: unknown) => boolean;

function _isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const _isInt: Check = (value) => Number.isInteger(value);
const _isNumber: Check = (value) => typeof value === 'number' && Number.isFinite(value);
const _isString: Check = (value) => typeof value === 'string';
const _isId: Check = (value) => typeof value === 'string' && value.length > 0;
const _isNameOrNull: Check = (value) => value === null || typeof value === 'string';
const _isBoolean: Check = (value) => typeof value === 'boolean';
const _isSide: Check = (value) => value === 0 || value === 1;

/** Absent, or present and passing `check`. */
function _optional(check: Check): Check {
  return (value) => value === undefined || check(value);
}

function _arrayOf(check: Check): Check {
  return (value) => Array.isArray(value) && value.every(check);
}

/** `value` is an object whose every key in `shape` passes its check. */
function _shaped(shape: Record<string, Check>): Check {
  return (value) => _isObject(value) && Object.entries(shape).every(([key, check]) => check(value[key]));
}

const _isStats: Check = (value) => _isObject(value) && STAT_KEYS.every((key) => _isInt(value[key]));

const RESULT_FILE: Check = _shaped({
  schema: (value) => value === 1,
  game: (value) => value === GAME,
  id: _isId,
  played_at: _isString,
  duration_s: _isNumber,
  server_match: _isString,
  round: _isInt,
  seed: _optional(_isInt),
  roster: _optional(_shaped({ base: (value) => value === null || _isString(value) })),
  court: _shaped({ id: _isString, name: _isNameOrNull }),
  teams: _arrayOf(_shaped({ id: _isInt, name: _isNameOrNull })),
  rules: _isObject,
  score: _arrayOf(_isInt),
  winner: _isSide,
  people: _arrayOf(_shaped({ name: _isString, side: _isSide, seated_at_end: _isBoolean, stats: _isStats })),
  computer: _arrayOf(_shaped({ side: _isSide, stats: _isStats })),
  characters: _arrayOf(
    _shaped({ actor: _isInt, side: _isSide, record: _isInt, name: _isNameOrNull, stats: _isStats }),
  ),
  sides: _arrayOf(_shaped({ side: _isSide, score: _isInt, stats: _isStats, side_stats: _isObject })),
});

function _parseResultFile(json: unknown): ResultFile | null {
  return RESULT_FILE(json) ? (json as ResultFile) : null;
}

// ------------------------------------------------------------------- storage

/** Inserts `file` in one transaction; a constraint violation is `invalid`. */
function _store(db: DatabaseSync, file: ResultFile): ImportOutcome {
  db.exec('BEGIN');
  try {
    const outcome = _insertAll(db, file);
    db.exec(outcome === 'imported' ? 'COMMIT' : 'ROLLBACK');
    return outcome;
  } catch (error) {
    db.exec('ROLLBACK');
    if (_isConstraintViolation(error)) return 'invalid';
    throw error;
  }
}

function _isConstraintViolation(error: unknown): boolean {
  return _isObject(error) && typeof error.errcode === 'number' && (error.errcode & 0xff) === SQLITE_CONSTRAINT;
}

function _insertAll(db: DatabaseSync, file: ResultFile): ImportOutcome {
  if (!_insertGame(db, file)) return 'duplicate';
  _insertPeople(db, file);
  _insertComputer(db, file);
  _insertSides(db, file);
  _insertCharacters(db, file);
  return 'imported';
}

/** Inserts the `games` row; false when a game with this id is already in. */
function _insertGame(db: DatabaseSync, file: ResultFile): boolean {
  // JSON.stringify leaves out `seed` and `roster` when the file has neither.
  const meta = {
    court: file.court, teams: file.teams, rules: file.rules, winner: file.winner,
    seed: file.seed, roster: file.roster,
  };
  const { changes } = db
    .prepare(
      `INSERT INTO games (id, game, played_at, duration_s, server_match, round, meta_json)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
    )
    .run(file.id, GAME, file.played_at, file.duration_s, file.server_match, file.round, JSON.stringify(meta));
  return changes > 0;
}

const INSERT_PARTICIPANT = `INSERT INTO participants
  (game_id, slot, side, display_name, name_normalized, is_computer, outcome, stats_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

/** One row per person, `slot` = their index in `people`. */
function _insertPeople(db: DatabaseSync, file: ResultFile): void {
  const insert = db.prepare(INSERT_PARTICIPANT);
  file.people.forEach((person, slot) => {
    const outcome = person.seated_at_end ? _sideOutcome(person.side, file.winner) : 'left';
    insert.run(
      file.id, slot, person.side, person.name, normalizeName(person.name), 0, outcome,
      JSON.stringify(person.stats),
    );
  });
}

/** One row per side the computer played on, after the people's slots. */
function _insertComputer(db: DatabaseSync, file: ResultFile): void {
  const insert = db.prepare(INSERT_PARTICIPANT);
  for (const line of file.computer.filter((computer) => _played(computer.stats))) {
    insert.run(
      file.id, file.people.length + line.side, line.side, COMPUTER_NAME, null, 1,
      _sideOutcome(line.side, file.winner), JSON.stringify(line.stats),
    );
  }
}

function _insertSides(db: DatabaseSync, file: ResultFile): void {
  const insert = db.prepare('INSERT INTO sides (game_id, side, score, stats_json) VALUES (?, ?, ?, ?)');
  for (const side of file.sides) {
    insert.run(file.id, side.side, side.score, JSON.stringify({ stats: side.stats, side_stats: side.side_stats }));
  }
}

function _insertCharacters(db: DatabaseSync, file: ResultFile): void {
  const insert = db.prepare(
    `INSERT INTO streetball_characters (game_id, actor, side, record_id, name, stats_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const c of file.characters) {
    insert.run(file.id, c.actor, c.side, c.record, c.name, JSON.stringify(c.stats));
  }
}

function _sideOutcome(side: number, winner: number): 'win' | 'loss' {
  return side === winner ? 'win' : 'loss';
}

/** Any stat in the line is non-zero: the computer drove someone on that side. */
function _played(stats: Stats): boolean {
  return STAT_KEYS.some((key) => stats[key] !== 0);
}
