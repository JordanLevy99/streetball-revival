# Plan 1 of 4: Server recorder (attribution, game records, result files)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `street-server --results <dir>` writes one JSON file per finished round, with each person's stats credited by who controlled which character, tick by tick.

**Architecture:** A pure `Ledger` (new `street-net/src/attribution.rs`) is fed one call per stepped tick from `Host::fix_tick`. When the server first sees a round over (the existing `over_at` hook), it builds a `GameRecord` (new `street-net/src/record.rs`) and emits `ServerEvent::Finished`. The `street-server` binary turns that into JSON (names resolved from its disc) and writes it atomically into the results directory. `street-net` stays storage-free.

**Tech Stack:** Rust 2024, the workspace's crates, `serde_json` (already in the lockfile via `street-sim`).

**Spec:** `docs/superpowers/specs/2026-11-01-phase-one-hosted-history-design.md` (sections "1. Recorder", "Per-person stats").

**Plans in this set:** 1 server recorder (this) → 2 client join + macOS → 3 site → 4 deployment. Plan 3 consumes the result-file format defined in Task 3 here.

## Global Constraints

- Compiler: **1.98.1**, the version upstream's CI pins ("a newer stable … could change float codegen between builds that play online together"). Task 1 adds `rust-toolchain.toml`.
- Before every commit: `cargo fmt --all`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`, `python tools/publish_check.py` → `publish check: clean`.
- No league/publisher names in code, comments, docs or fixtures; fixtures use **invented** names (e.g. teams "Harbor Hawks"/"Mesa Coyotes", court "Lot 9").
- Never `git add .`; add the files the task touched.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Rust style: match the surrounding code (doc comments in its voice, private helpers by visibility). Jordan's `_`/`__` helper prefixes apply to the TypeScript site (Plan 3), not here: in Rust a leading underscore means "unused".
- Keep upstream files' diffs small: new logic goes in new files; `server.rs` and `street-server/src/main.rs` get only the wiring.
- `protocol::VERSION` stays 24. No wire changes.

## Review Focus

1. **A seat changes hands mid-game** (A leaves, B takes the same seat later): A keeps what A earned, B earns only after sitting down. Test in Task 1.
2. **Two people type the same name** in one game ("Player"): they stay two separate people in the record. Test in Task 1.
3. **Everyone leaves before the end** (match closes without `Phase::Over`): nothing is recorded. Test in Task 2.
4. **The results directory is missing or unwritable:** the server logs one line and keeps refereeing. Test in Task 3.
5. **A match name with `/`, `..`, spaces or emoji:** the file name stays a single safe file inside the results directory. Test in Task 3.

---

### Task 1: Attribution ledger

**Files:**
- Create: `rust-toolchain.toml`
- Create: `crates/street-net/src/attribution.rs`
- Modify: `crates/street-net/src/lib.rs` (add `pub mod attribution;`)

**Interfaces:**
- Produces:
  - `pub type Line = [i32; street_sim::stats::ACTOR_STATS];`
  - `pub struct Seated<'a> { pub seat: u8, pub addr: SocketAddr, pub name: &'a str, pub side: u8 }`
  - `#[derive(Clone, Debug, PartialEq)] pub struct Tally { pub addr: SocketAddr, pub name: String, pub side: u8, pub stats: Line }`
  - `#[derive(Clone, Debug, Default, PartialEq)] pub struct Ledger` with:
    - `pub fn credit(&mut self, before: &[Line], after: &[Line], side_of: impl Fn(usize) -> usize, seat_of: impl Fn(usize) -> Option<usize>, seated: &[Seated])`
    - `pub fn people(&self) -> &[Tally]` (first-seen order)
    - `pub fn computer(&self) -> &[Line; 2]`
- A person is keyed by `(addr, name)`. Every `Seated` passed to `credit` gets a `Tally` (zero stats if nothing happened), so everyone who played appears.

- [ ] **Step 1: Pin the toolchain.** `rust-toolchain.toml`:

```toml
[toolchain]
channel = "1.98.1"
components = ["clippy", "rustfmt"]
```

Run: `rustup show active-toolchain` → `1.98.1-…`.

- [ ] **Step 2: Write the failing tests** in `attribution.rs` (`#[cfg(test)] mod tests`). Helper: `fn line(points: i32) -> Line` (only `POINTS` set). Tests:
  - `a_change_goes_to_the_person_driving_that_character`: actor 1 on side 0 goes 0→2 points, `seat_of(1) == Some(0)`, seated `[{seat 0, A, "Jo", side 0}]` → `people()[0].stats[POINTS] == 2`, computer all zero.
  - `a_change_on_an_undriven_character_goes_to_the_computer_of_its_side`: actor 4 (side 1) +3, `seat_of` → `None` → `computer()[1][POINTS] == 3`.
  - `a_hand_off_moves_credit_with_the_pad`: tick 1 seat 0 drives actor 0 (+2); tick 2 seat 0 drives actor 2 (+1) → one tally, `POINTS == 3`.
  - `a_seat_that_changes_hands_keeps_each_persons_share`: ticks with seat 3 = (B, "Max") +2, then seat 3 = (C, "Lee") +1 → two tallies, 2 and 1.
  - `two_people_with_one_name_stay_apart`: seats 0 and 1, both named "Player", different addrs → two tallies.
  - `everyone_seated_appears_even_without_stats`: one tick, no changes, two seated → two zero tallies.
  - `sums_match_the_characters`: random-ish sequence of 50 ticks over 6 actors → for each side and stat, Σ people on side + computer[side] == Σ (after_final − before_first) of that side's actors.

- [ ] **Step 3: Run to see them fail.** `cargo test -p street-net attribution` → FAIL (`Ledger` not found).

- [ ] **Step 4: Implement `Ledger::credit`.** Per actor `i`: elementwise `after[i] - before[i]`; skip if all zero; credit the `Seated` whose `seat == seat_of(i)`, else `computer[side_of(i).min(1)]`. Ensure a tally for every `Seated` first. Linear search over ≤ 6 tallies per call is fine.

- [ ] **Step 5: Run to see them pass.** `cargo test -p street-net attribution` → PASS.

- [ ] **Step 6: Commit.** `git add rust-toolchain.toml crates/street-net/src/attribution.rs crates/street-net/src/lib.rs` → `Attribution: credit each stat to the person driving its character`.

---

### Task 2: Game records and the `Finished` event

**Files:**
- Create: `crates/street-net/src/record.rs`
- Modify: `crates/street-net/src/lib.rs` (`pub mod record;`, re-export `GameRecord`)
- Modify: `crates/street-net/src/server.rs` — `ServerEvent` (~line 125), `Host` struct (~line 217) and its constructor, `fix_tick` (~line 415), the rematch restart (~line 945), the over-and-replayed branch in `run` (~line 997); tests in `mod validation_tests`.

**Interfaces:**
- Consumes: `Ledger`, `Seated`, `Line` (Task 1).
- Produces (`record.rs`):
  - `#[derive(Clone, Debug, PartialEq)] pub struct GameRecord { pub match_name: String, pub round: u32, pub ticks: u64, pub court: String, pub teams: [u16; 2], pub roster: Vec<u16>, pub score: [u32; 2], pub winner: u8, pub rules: street_sim::Rules, pub characters: Vec<CharacterLine>, pub sides: [SideLine; 2], pub people: Vec<PersonLine>, pub computer: [Line; 2] }`
  - `pub struct CharacterLine { pub actor: u8, pub side: u8, pub record: u16, pub stats: Line }`
  - `pub struct SideLine { pub stats: Line, pub side_stats: [i32; street_sim::stats::SIDE_STATS] }`
  - `pub struct PersonLine { pub name: String, pub side: u8, pub seated_at_end: bool, pub stats: Line }`
  - `pub fn game_record(match_name: &str, round: u32, setup: &MatchSetup, state: &Match, ledger: &Ledger, seated_now: &[Seated]) -> Option<GameRecord>`: `None` unless `state.world.phase` is `Phase::Over { winner }`. `seated_at_end` = the tally's `(addr, name)` is in `seated_now`. `characters[i].record = setup.roster[i]`.
  - `ServerEvent::Finished { name: String, record: Box<GameRecord> }`. Remove `Eq` from `ServerEvent`'s derive (`Rules` holds an `f32`); fix any test that needed `Eq`.

- [ ] **Step 1: Write the failing tests** in `server.rs`'s `validation_tests`, reusing `addr`, `join`, `stand_ins` and the `run` closure pattern from `a_finished_match_lingers_from_the_end_of_its_won_replay`:
  - `a_won_round_is_recorded_once_after_its_replay`: create "park", seat one, run 2 s, set `Phase::Over { winner: 0 }` and `world.score = [21, 17]`, run 15 s → collected events contain exactly one `Finished` with `name == "park"`, `record.round == 0`, `record.score == [21, 17]`, `record.winner == 0`, `record.people[0].name == "Tester"`, `seated_at_end == true`.
  - `a_rematch_records_its_own_round`: after the above, every seated remote votes `Rematch { round: 0 }`, play to over again → a second `Finished` with `round == 1`, and its people's stats are not the first round's (ledger reset).
  - `a_match_closed_before_its_end_records_nothing`: create, seat, run, `drop_remote` the only remote, run past the timeout → no `Finished` in events.
  - `people_who_left_are_recorded_as_not_seated`: two remotes, one leaves mid-game, round ends → their `PersonLine` has `seated_at_end == false`.
  - In `record.rs`: `no_record_before_the_game_is_over` (`game_record` on a fresh `MatchSetup::standard(Default::default(), 1).start()` → `None`).

- [ ] **Step 2: Run to see them fail.** `cargo test -p street-net` → the new tests FAIL.

- [ ] **Step 3: Wire the ledger.** Add `ledger: Ledger` to `Host` (default in its constructor). Add `fn seated(&self) -> Vec<Seated<'_>>` on `Host`: every `(remote, j)` with `seat = remote.seats[j]`, `name = &remote.names[j]`, `side = self.state.seats[seat].team`. In `fix_tick`, around `self.state.step(&frame)`: clone `self.state.world.stats.players` before, then `credit(&before, &after, |i| world.team_of(i), |i| self.state.seat_of(i), &seated)`. Split borrows as needed (compute `seated` before taking `&mut self.ledger`). Reset `host.ledger` in the rematch restart block.

- [ ] **Step 4: Implement `game_record` and the hook.** In `run`, in the `Phase::Over && !holding()` branch: note `first = host.over_at.is_none()` before `get_or_insert`; when `first`, build the record with `game_record(...)` into a local, then push `ServerEvent::Finished` after the `host` borrow ends.

- [ ] **Step 5: Log it.** In `crates/street-server/src/main.rs` `describe`: `Finished` → `match "park" round 0 finished 21-17`.

- [ ] **Step 6: Run to see them pass, then the whole suite.** `cargo test -p street-net` → PASS; `cargo test --workspace` → PASS; clippy clean (box the record if `large_enum_variant` fires; it is already boxed).

- [ ] **Step 7: Commit.** `git add crates/street-net/src/record.rs crates/street-net/src/lib.rs crates/street-net/src/server.rs crates/street-server/src/main.rs` → `Server: record each finished round with its people's stats`.

---

### Task 3: Result files from `street-server`

**Files:**
- Create: `crates/street-server/src/results.rs`
- Modify: `crates/street-server/src/main.rs` (`Options.results: Option<PathBuf>`, `--results <dir>` in `parse` and the usage text, read `Names` at startup when `--results` is given, write on `Finished`)
- Modify: `crates/street-server/Cargo.toml` (`serde_json = "1"`)

**Interfaces:**
- Consumes: `GameRecord` and friends (Task 2).
- Produces:
  - `pub struct Names { teams: HashMap<u16, String>, courts: HashMap<String, String>, players: HashMap<u16, String> }` with `pub fn from_disc(path: &Path) -> Result<Names, String>` (via `street_assets::iso::Iso::open`, `db::teams` → `Team.name` by `index`, `db::courts` → `Court.name` by `id`, `db::players` → `"{first_name} {last_name}"` by `index`) and `pub fn empty() -> Names` for tests. If `setup.court` and `Court.id` differ in form (archive path vs bare id), compare the bare upper-cased id; unknown → `null`.
  - `pub fn to_json(record: &GameRecord, names: &Names, played_at_unix: u64) -> serde_json::Value`
  - `pub fn file_name(record: &GameRecord, played_at_unix: u64) -> String`
  - `pub fn write_atomic(dir: &Path, file_name: &str, value: &serde_json::Value) -> std::io::Result<PathBuf>` (write `<name>.tmp`, then rename)
  - `fn utc(secs: u64) -> (String /* 2026-11-01T03:04:05Z */, String /* 20261101T030405Z */)`

**The result file, schema 1** (Plan 3 reads exactly this; all stat objects use these keys):

```json
{
  "schema": 1,
  "game": "streetball",
  "id": "20261101T030405Z-park-r0",
  "played_at": "2026-11-01T03:04:05Z",
  "duration_s": 512.4,
  "server_match": "park",
  "round": 0,
  "court": { "id": "LOT9", "name": "Lot 9" },
  "teams": [ { "id": 3, "name": "Harbor Hawks" }, { "id": 7, "name": "Mesa Coyotes" } ],
  "rules": { "goal": "<Debug of rules.goal>", "win_by": 2, "debug": "<Debug of rules>" },
  "score": [21, 17],
  "winner": 0,
  "people": [ { "name": "Jo", "side": 0, "seated_at_end": true, "stats": { "points": 9, "...": 0 } } ],
  "computer": [ { "side": 0, "stats": { } }, { "side": 1, "stats": { } } ],
  "characters": [ { "actor": 0, "side": 0, "record": 41, "name": "Ada Reyes", "stats": { } } ],
  "sides": [ { "side": 0, "score": 21, "stats": { }, "side_stats": { "meter_fills": 0, "meter_drops": 0, "meter_fills_pocketed": 0, "meter_drops_pocketed": 0, "biggest_lead": 6, "raw": [ /* 24 ints */ ] } } ]
}
```

Stat keys, in `stats.rs` index order 0–14: `points, dunks, alley_oops, assists, rebounds, steals, blocks, field_goals, threes, three_attempts, attempts, trick_points, level1_gamebreakers, level2_gamebreakers, slams`. `duration_s = ticks / 60`. Side-stat names map `stats::METER_FILLS` … `BIGGEST_LEAD` (indices `0x11`–`0x15`, i.e. `side_stats[k - 0x10]`).

- [ ] **Step 1: Write the failing tests** in `results.rs`:
  - `utc_formats_both_ways`: `utc(1793502245) == ("2026-11-01T03:04:05Z", "20261101T030405Z")`.
  - `the_json_has_schema_1_and_named_stats`: a hand-built `GameRecord` (invented names via a `Names` built in the test) → `v["schema"] == 1`, `v["game"] == "streetball"`, `v["people"][0]["stats"]["points"] == 9`, `v["teams"][0]["name"] == "Harbor Hawks"`, `v["sides"][0]["side_stats"]["biggest_lead"] == 6`, all 15 stat keys present.
  - `unknown_names_are_null`: `Names::empty()` → `v["teams"][0]["name"].is_null()`.
  - `file_names_stay_one_safe_file`: match names `"../etc"`, `"a/b c"`, `"🏀 night"` → result matches `^[0-9TZ]{16}-[A-Za-z0-9_-]+-r\d+\.json$` and contains no `/`.
  - `writes_are_atomic`: `write_atomic` into a temp dir → the `.json` exists, parses, and no `.tmp` remains.
  - `an_unwritable_directory_is_an_error_not_a_panic`: dir that doesn't exist → `Err`.

- [ ] **Step 2: Run to see them fail.** `cargo test -p street-server` → FAIL.

- [ ] **Step 3: Implement** `results.rs` (civil-from-days for `utc`, no new date crate) and the `main.rs` wiring: on `Finished`, if `--results` was given, `write_atomic(dir, &file_name(..), &to_json(..))`; on `Err`, log `results: could not write <file>: <err>` and carry on. Startup with `--results` creates the directory if missing (`create_dir_all`); a failure there is logged, not fatal.

- [ ] **Step 4: Run to see them pass.** `cargo test -p street-server` → PASS; whole-workspace checks from Global Constraints → clean.

- [ ] **Step 5: Commit.** `git add crates/street-server/src/results.rs crates/street-server/src/main.rs crates/street-server/Cargo.toml Cargo.lock` → `street-server: --results writes each finished round as JSON`.

---

### Task 4: End-to-end check against the real disc

No new code; proves Tasks 1–3 with real matches. Needs `STREET_ISO` (Jordan's image, `/Users/jordanlevy/Downloads/NBA Street Vol. 2 (USA).iso`). The image is only read, never copied into the repo.

- [ ] **Step 1: Build.** `cargo build -p street-server -p street-game` → success.
- [ ] **Step 2: Run a short recorded game.** Start `target/debug/street-server --vol2 "$STREET_ISO" --bind 127.0.0.1 --results /tmp/sr-results` in the background; start two clients: `street-game --iso "$STREET_ISO" --create 127.0.0.1 --players 6 --match e2e --name Home1 --side home --ready --bot --play-to 3` and `street-game --iso "$STREET_ISO" --join 127.0.0.1 --match e2e --name Away1 --side away --ready --bot`. Wait for the server log line `match "e2e" round 0 finished` (cap: 15 minutes).
- [ ] **Step 3: Check the file.** Exactly one `/tmp/sr-results/*-e2e-r0.json`; `python3 -I -c` loads it; `schema == 1`; people are `Home1` (side 0) and `Away1` (side 1); for each side and stat, people + computer == sum of that side's characters; the winner's score ≥ 3; team and court names are non-null.
- [ ] **Step 4: Clean up.** Stop the server and clients; delete `/tmp/sr-results`. Nothing to commit.
