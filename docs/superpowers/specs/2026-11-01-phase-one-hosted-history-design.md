# Phase one: a hosted server, recorded history, and a Discord-login site

Status: draft for approval · 2026-11-01 · fork `JordanLevy99/streetball-revival`

## Why

Jordan wants game nights with a group of friends to feel continuous: play on
one always-up server, then see afterwards who won, the box scores, and how
everyone stacks up against each other over weeks. Later this feeds a bigger
idea (a Discord league bot that tracks results across several games, weekly
competition, maybe incentives), so the history is kept in a shape that isn't
tied to this game.

Online 3 vs 3 already works in upstream (verified locally on 2026-11-01: a
server plus two bot clients played a full match with no resyncs). What is
missing is everything after the final whistle: nothing is recorded, and
there is nowhere to look at it.

**Success:** host a game night on the VPS; the next day everyone opens the site
and sees who won, the box scores, and their records against each other.

## Goals

1. `street-server` runs permanently on Jordan's VPS as a hardened service.
   Friends play on it with **our own build** of the fork.
2. Every finished game (each round, rematches included) is recorded with its
   setup, score, each seat's typed name, and **every** stat the simulation
   keeps.
3. A public read-only site at `https://jordanlevy.xyz/streetball` shows
   standings, player profiles with game logs, head-to-head records, and a page
   per game.
4. Sign in with Discord; a signed-in player claims the in-game names they play
   under, and games under claimed names count toward their account.
5. **Seamless joining:** from the Main Menu, one entry ("Play on Jordan's
   server") creates the night's match on the VPS or joins it if it exists.
   No codes, addresses or command lines.
6. **Official macOS support:** our releases ship for Windows, Linux and
   macOS (Apple Silicon), built by the fork's release workflow.

## Non-goals (phase one)

- Lobby changes: rotation, queues, "winner stays", team shuffle. Designed after
  a real game night on the hosted server.
- Changes to the network protocol (`protocol::VERSION` stays upstream's).
  Client changes are limited to the join entry and what macOS needs.
- The in-game account link code (see "Later").
- The Discord bot, leagues, seasons, incentives.
- Playing in the browser. Considered on 2026-11-01 and set aside in favour
  of our own downloadable build.
- Choosing the "headline" stats. All stats are stored; the site shows a small
  default set until Jordan picks.

## Anti-goals (would be a failure even if it works)

- Joining takes more than: download our build, pick your own disc, choose
  "Play on Jordan's server".
- A game played on the VPS goes unrecorded because of how it was started.
- Any game data reaches the repository or the website: no disc image, no
  extracted files, no art. The site never serves anything read from the disc
  except plain facts recorded per game (team and court names as text).
- The fork drifts far from upstream. Upstream commits several times a day;
  changes to existing upstream files stay small and isolated so merges stay
  trivial.
- A site or recorder failure takes down the match server or loses a game's
  result.

## Constraints

- **Upstream rules apply to everything in this repo** (`CONTRIBUTING.md`):
  `python tools/publish_check.py` must say `clean`. No league/publisher names
  in code, comments or docs (say "the original game"); no `.png`/`.jpg` files
  (site icons are SVG or inline). `cargo fmt`, `cargo clippy -D warnings`,
  `cargo test --workspace` must pass.
- **Jordan's conventions:** test first (red, green, refactor), SOLID, large
  functions split into `_`/`__`-prefixed helpers, never `git add .`.
- **VPS** (surveyed 2026-11-01, read-only): Ubuntu 24.04 x86_64, 2 vCPU,
  1.9 GB RAM (~950 MB free), 26 GB free disk. nginx with Certbot TLS serves
  `jordanlevy.xyz` (static site in `/var/www/personal-website/dist`) and
  proxies other apps on 127.0.0.1:3001, :3002, :8010. ufw allows only SSH and
  80/443. Has git, node, python3, sqlite3; no Rust. Only `root` exists as a
  login. Other apps already run there and must not be disturbed.
- **Measured load:** `street-server` used ~50 MB RSS and ~3% CPU during a
  3 vs 3 on an M3 Max. The VPS can hold many matches at once.
- **The server needs the disc** (`--vol2 <iso>`) as referee. Jordan's own image
  (USA release, SLUS-206.51) is copied to the VPS for private use only.

## Decided (by Jordan)

- Host the server and a website on the VPS; players run the downloaded game.
- History plus a Discord-login site first; the lobby comes after a real game
  night.
- Accounts are linked on the site by claiming in-game names (server-side
  only). The game client is unchanged.
- Sign-in with Discord.
- Per-person stats are attributed on the server by tracking who controlled
  each character, tick by tick (not side totals, not records-only).
- The site is TypeScript.
- Work happens in a fork of upstream (`origin` = the fork, `upstream` =
  luckvj, with push to upstream disabled).
- Friends download **our** build from the fork; joining must be seamless;
  macOS is officially supported. No browser version.

## Design

### Overview

```
 friends' clients (our build) ─UDP 7375─▶ street-server (Rust, fork)
                                            │ on each finished round
                                            ▼
                         /var/lib/streetball/results/<id>.json   (outbox)
                                            │ imported by
                                            ▼
          nginx ──/streetball──▶ site (TypeScript, Node) ──▶ SQLite db
                                            ▲
                                  Discord OAuth (identify)
```

Four pieces: the recorder and the site, with one narrow contract between
them (the **result file**), accounts on the site, and our client build.

### 1. Recorder (Rust, in the fork)

**Change to upstream code, kept minimal:** a new event in
`crates/street-net/src/server.rs`:

```rust
ServerEvent::Finished { name: String, record: GameRecord }
```

pushed once per round, in the same update as the tick at which the round's
phase first becomes over. The score and stats are already final then, because
the win replay holds the world. A per-round `recorded` flag on the host, reset
when a rematch restarts the round, keeps it to once. Recording at the win
rather than after the replay means a rematch voted during the replay, or
everyone leaving during it, cannot lose the round. `ticks` and
`seated_at_end` therefore describe the moment the game was won.

`GameRecord` is plain data built from state the server already holds:

- match name, round number, the server's wall-clock end time, game length in
  ticks;
- the setup: court id, the two team ids, the roster's database records, the
  seed (`MatchSetup`), and the rules (`world.rules`);
- the match's own roster: its base (a roster mod's id, or none for the
  disc's tables) and the lineup names the server checked at setup. Character
  and team names come from it first, then from the disc, so edited rosters,
  mods and created players are named as they were played;
- final score (`world.score`) and winner (`Phase::Over { winner }`);
- per person: the typed name (`Remote::names`), side, whether they were
  still seated at the end, and their **attributed stats** (below);
- per character (the six world players): database record and
  `world.stats.players` line, i.e. the game's own box score;
- per side: `world.stats.teams` and `world.stats.sides` (including meter
  fills/drops and biggest lead), and time on court.

The 15 per-character stats are: points, dunks, alley-oops, assists,
rebounds, steals, blocks, field goals, threes, three attempts, attempts,
trick points, level 1 and level 2 gamebreakers, slams.

#### Per-person stats: who controlled whom (decided by Jordan)

The simulation keeps stats per **character**, not per controller
(`street-sim/src/stats.rs`: controller scope "not modelled"). A person alone
on a side does not own a character: control moves between the side's three
characters during play (the switch on defence, the hand-off at passes;
`street-net/src/game.rs`, `w.person_on(team)`). Only when 2–3 people share a
side does each keep one character.

So the server **attributes** stats as it referees. After each confirmed tick
it steps, it compares `world.stats.players` with the previous tick's and
credits each change to the person whose pad drove that character on that
tick. A change on a character no human drove goes to "computer". Side-only
stats stay per side.

- The server steps only **confirmed** inputs (no prediction, no rollback),
  so attribution is exact and deterministic. Clients are not involved.
- It lives in a new module (e.g. `crates/street-net/src/attribution.rs`):
  an accumulator per match, reset when a round starts, fed one call per
  stepped tick from the server's step loop, and read when building the
  `GameRecord`. The upstream diff in `server.rs` stays at a few lines.
- Cost: one 6 × 15 integer comparison per tick per match. Negligible.
- A person who leaves keeps what they earned while seated. A late joiner
  earns from when they sit down.
- Attribution covers every stat that changes on a character, including
  trick points and gamebreakers.
- A check the builder must keep: for each stat, the sum of a side's people
  plus its "computer" bucket equals the side's per-character total.

The builder-friendly part of this is pure: `GameRecord::from(&Host)` (or a
free function taking the pieces) is unit-testable with the server's existing
test helpers, which already force `Phase::Over { winner: 0 }`.

**Writing it** lives in `crates/street-server` (the binary), not in
`street-net`, so the library stays storage-free:

- New flag `--results <dir>`. Without it, behaviour is exactly upstream's.
- On `Finished`, serialize the record to JSON and write
  `<dir>/<utc-timestamp>-<match>-<round>.json` atomically (write a temp
  file, then rename). Write failures are logged and never stop the server.
- The JSON carries a `schema` version and a `game: "streetball"` key (see
  Data model).
- Team and court **names** are resolved from the server's disc at write time
  and included as text, so the site never needs the disc. Ids are kept too.
  Team names are already in the server's `DiscTables`; court names need
  `db::courts`, read once at startup.
- `ServerEvent` derives `Eq` today, and `Rules` holds an `f32`, so the record
  can't derive `Eq`. Drop `Eq` from the enum (tests compare with
  `PartialEq`), or carry the record outside the enum. Builder's choice; keep
  the upstream diff small.
- Test fixtures (Rust and site) use **invented** team, court and player names,
  never real ones, to keep the publish check clean.

### 2. Site (TypeScript)

Lives in the fork under `web/`, so it shares the repo, CI, and publish check,
without touching upstream files.

- **Runtime:** Node (version ≥ 22.13 for the built-in `node:sqlite` without a flag). The site
  uses its own Node under `/srv/streetball/` (a self-contained LTS binary),
  never upgrading the system Node that Jordan's other apps run on. Official
  `typescript` 7 for type checking. Not ts-rust (see Notes).
- **Framework (builder's call within these bounds):** a small server-rendered
  app. Hono on Node with server-side JSX is the suggested fit. No client
  framework; pages work without JavaScript.
- **Import:** on startup and on a short interval (or `fs.watch`), the site
  imports any new files from the results directory into SQLite, idempotently
  (each file's game id is a unique key). Imported files are moved to
  `results/imported/` rather than deleted.
- **Base path:** served under `/streetball` behind nginx, so every link and
  redirect respects a configurable base path.

**Pages (all public):**

| Page | Shows |
|---|---|
| Standings | every player (claimed accounts and unclaimed names) with W, L, win %, games, last played |
| Player | Discord name/avatar if claimed, claimed names, record, averages of the default stats, game log |
| Head-to-head | pick two players: games where they were on opposite sides, record, recent games |
| Game | date, court, teams, score, winner, a box score by **person** (attributed stats) and by **character** (the game's own), all recorded stats behind a "more" toggle |
| Recent games | the latest games, newest first |
| Play | download links to our latest release per OS, the three steps to join, the macOS first-open step if unsigned |

**Default stats shown** until Jordan chooses: points, assists, rebounds,
steals, blocks, dunks, trick points, gamebreakers (level 1 + 2).

**Signed-in pages:**

- *My names:* claim a name (exact, case-insensitive match against names seen
  in recorded games, or a name not seen yet), release a claim.
- *Claim from a game:* on a game page, a signed-in player may claim an
  unclaimed seat's name.

### 3. Accounts and sign-in

- Discord OAuth2 authorization-code flow with the `identify` scope only. The
  Discord user id is the account key. Display name and avatar are refreshed at
  each sign-in.
- Sessions: an opaque random id in a `Secure; HttpOnly; SameSite=Lax` cookie
  scoped to `/streetball`, stored server-side in SQLite with an expiry. OAuth
  `state` is checked.
- Secrets (Discord client id/secret, session secret) come from an env file
  readable only by the service user and never committed. Jordan registers the
  Discord application; the builder documents the exact redirect URL.
- **Name claims:** a name belongs to at most one account. Claiming a name
  retroactively links every recorded seat with that name. Note that the
  game's default online name is the computer's login name (`$USER`), so
  expect names like "jordan" and "admin"; the site's join instructions tell
  friends to set a name.

### Data model (game-agnostic core)

So a future cross-game league bot can read it, the core tables do not know
about basketball:

- `accounts (discord_id PK, display_name, avatar, created_at, last_seen_at)`
- `name_claims (game, name_normalized, discord_id, claimed_at)`, unique on
  `(game, name_normalized)`
- `games (id PK, game, played_at, duration_s, server_match, round, meta_json)`.
  `game = 'streetball'`; `meta_json` holds court, teams, rules, seed, roster base.
- `participants (game_id, slot, side, display_name, name_normalized,
  is_computer, outcome ∈ {win, loss, left}, stats_json)`: one row per person
  plus one "computer" row per side that had computer-driven play;
  `stats_json` holds the attributed stats
- `sides (game_id, side, score, stats_json)`
- `streetball_characters (game_id, actor, side, record_id, name, stats_json)`:
  the game's own per-character lines (game-specific, outside the core)
- `sessions (id PK, discord_id, expires_at)`

Accounts join to participants through `name_claims` at query time (not copied
into rows), so claims and releases apply retroactively without rewriting
games.

### 4. Our build: seamless joining and macOS

**Why a client change is needed** (what the code does today,
`crates/street-game/src/online.rs`, `crates/street-net/src/code.rs`,
`crates/street-launcher/src/main.rs`):

- **Join With Code** joins a match on a server but never creates one; a
  server with no match by that name refuses ("The server has no match by
  that name.").
- **Host 1 vs 1 / Host 3 vs 3** hosts on the player's own PC with a built-in
  server. It never touches the VPS, so those games would not be recorded.
- Creating on a remote server is possible only from the command line
  (`street-game --create <server>`), and the launcher passes the game only
  `--iso`, so even that is out of reach for a normal player.

**The join entry.** A new first row on the Online page, "Play on Jordan's
server" (label configurable), that connects to the configured server and:

- **joins** the match if it exists, or
- **creates** it if not (the creator then sets teams, court and rules in the
  lobby exactly as a host does today), using the same create path that
  `--create` uses.

Behaviour details:

- The server address lives in one place (a constant with a
  `--server`/environment override for testing), not scattered through the
  UI. The fork is public, so the VPS address being in the code is fine.
- One standing match name for the night (`street`, the existing default).
  If two people press it at the same moment, one creates and the other
  joins; the builder confirms the server already handles a create for a
  match that now exists as a join, and adds that handling if not.
- 3 vs 3 (`--players 6`) is the default for a created match.
- If the server is unreachable or refuses, the page says why in plain words
  (unreachable, wrong disc/version, full) using the existing refusal texts.
- **Host 3 vs 3 / Join With Code stay** as upstream has them, for playing
  without the VPS. The VPS entry is first and highlighted.

**macOS.**

- Add a macOS (Apple Silicon, `aarch64-apple-darwin`) job to the fork's
  `.github/workflows/release.yml`, next to Windows and Linux.
- Package as a `.app` bundle (launcher plus game inside), zipped. The game
  already runs on Apple Silicon (verified 2026-11-01: demo match, Metal
  backend, and an online match against a local server).
- **Unsigned** (decided by Jordan: no Apple Developer account). The release
  notes and the Play page give the one-time first-open step (right-click →
  Open, or System Settings → Privacy & Security → Open Anyway).
- The launcher already handles macOS for links; the builder checks its
  disc picker, save folder (`~/Documents/Streetball Revival`), and controller
  support on a Mac.

**Where friends get it.** The fork's GitHub Releases page. The site's
**Play** page links to the latest release for each OS and lists the three
steps: download, pick your own disc, choose "Play on Jordan's server".

**Staying close to upstream.** Client changes are confined to the Online
page's rows and handlers plus the release workflow. Each upstream merge is
followed by a release of ours, because the VPS server and our clients must
share upstream's protocol version.

### Deployment (VPS)

- Build `street-server` on Jordan's Mac for `x86_64-unknown-linux-gnu`
  (`cargo-zigbuild` suggested) and copy the single binary over. Nothing is
  compiled on the VPS.
- A system user `streetball` (no login shell). Directories:
  `/srv/streetball/` (binary, disc image mode 600), `/var/lib/streetball/`
  (results, SQLite db), `/etc/streetball/site.env` (secrets, mode 600).
- Two systemd units, `streetball-server` and `streetball-site`, both as
  `streetball`, `Restart=always`, with basic hardening (`NoNewPrivileges`,
  `ProtectSystem=strict` with the needed write paths, `PrivateTmp`).
- ufw: allow UDP 7375 (the only firewall change).
- nginx: one `location /streetball/` block added to the existing
  `jordanlevy.xyz` server, proxying to the site on a free 127.0.0.1 port. The
  existing config is backed up first and checked with `nginx -t` before reload.
- A short `docs/HOSTING.md` (or `web/README.md`) describing how to deploy,
  update, and roll back.

**Every VPS change needs Jordan's go-ahead at the time**, since the box runs
his live website and other apps.

### Testing

- Rust: unit tests for building `GameRecord` (from a forced `Phase::Over`),
  for "exactly once per round" across a rematch, for the atomic writer, and
  for attribution: a stat change is credited to the driving person; a
  change on an undriven character goes to "computer"; a hand-off between
  characters mid-game moves credit with the pad; the per-side sums check
  holds; the accumulator resets on a rematch;
  plus one integration test in `street-net/tests/online.rs` style (simulated
  clock, loopback) asserting a `Finished` event with the right score and
  names. No disc needed for these tests.
- Client: tests for the join entry's decision (join when the match exists,
  create on `NoMatch`, the plain-words errors), for the configured address
  and its override, and the two-presses-at-once case against a loopback
  server.
- Release: the macOS job produces a `.app` zip that launches on a clean
  Apple Silicon Mac (checked by hand on Jordan's Mac for the first release).
- Site: tests for import idempotency, outcome/standings math, head-to-head
  filtering, claim/release rules, and the OAuth callback (Discord mocked).
- End to end before deploying: local server with `--results`, two `--bot`
  clients, the site importing the result. The game page must show the match.

## Left to the builder

- Exact Rust types and JSON field names (keep a `schema` version).
- Seat-to-world-player mapping details (`seat_teams` and the server's seat
  handling).
- The site framework within the bounds above, the page styling, and the port.
- Polling vs `fs.watch` for import.

## Calls I made (Jordan can override)

- **People who leave mid-game** are recorded with outcome `left`: they keep
  the stats they earned but get no win or loss. Fine among friends; revisit
  if quitting to dodge losses becomes a thing.
- **Computer seats** are recorded but excluded from standings and personal
  stats.
- **Public to view**; sign-in only to claim names.
- **Results outbox (files) instead of the server writing to the database:**
  keeps the Rust side dependency-light, lets the site be down without losing
  results, and keeps the two programs independent.
- **Site in the fork under `web/`** rather than a separate repo. If the
  cross-game league becomes real, the game-agnostic tables move out with it.
- **No admin UI**; Jordan fixes data on the server directly.
- **Apple Silicon only** for macOS at first; Intel Macs later if needed.
- **Upstream's Host and Join With Code stay** beside the new entry, for
  playing without the VPS.

## Later (not this phase)

- The session lobby: rotation, queue, "winner stays", shuffle. Designed
  after a real game night.
- The in-game account link code: since everyone runs our build, a one-time
  code from the site could sign games as the player. Names-on-the-site stays
  as the fallback.
- An Intel Mac build, if a friend needs one.
- The cross-game Discord league bot, reading the game-agnostic tables.

## Notes

- Upstream protocol `VERSION = 24` gates clients. We never change it, so our
  server stays compatible with upstream's official clients too (useful for a
  friend who already has it, though only our build has the one-press join).
- ts-rust (an experimental Rust port of the TypeScript 7 checker) was
  considered. It only speeds up type checking, which takes well under a second
  at this site's size, and its code is unreviewed by its author. Not used. It
  is a one-line swap later if checks ever get slow.
