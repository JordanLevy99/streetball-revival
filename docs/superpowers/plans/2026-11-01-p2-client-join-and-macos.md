# Plan 2 of 4: Our client build (one-press join, macOS releases)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Play on Jordan's server" row that creates or joins the VPS match in one press, and Windows, Linux and macOS (Apple Silicon) releases from the fork.

**Architecture:** No protocol change. The server already treats a join that carries a setup for an existing match as a plain join (`server.rs` `join`), and the client already has a create-if-missing join (`OnlineArgs.create`, used by `--create`). The new row builds that join against one configured address. macOS packaging is a script (`tools/macos/bundle.sh`) that CI and a person can both run.

**Tech Stack:** Rust (Bevy client in `street-game`), GitHub Actions, a POSIX shell script.

**Spec:** `docs/superpowers/specs/2026-11-01-phase-one-hosted-history-design.md` (section "4. Our build: seamless joining and macOS").

## Global Constraints

- Same as Plan 1: compiler **1.98.1** (`rust-toolchain.toml`), `cargo fmt`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`, `python tools/publish_check.py` → clean; no league/publisher names; never `git add .`; `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- `protocol::VERSION` stays 24.
- The VPS address: `5.78.146.111`, port 7375 (`DEFAULT_PORT`). Row label: **`Play on Jordan's server`**. Help line: **`Join tonight's game on Jordan's server, or start it.`**
- The override for testing: environment variable `STREET_HOME_SERVER` (`host[:port]`).
- Upstream's Host 1 vs 1, Host 3 vs 3, Join With Code, Browse, Name and Watch rows stay.
- macOS: `aarch64-apple-darwin` only, unsigned. First-open text (copy verbatim): **`macOS blocks apps from unidentified developers the first time. Right-click Streetball Revival and choose Open, then Open again. (Or: System Settings → Privacy & Security → Open Anyway.)`**
- Pushing to GitHub (the fork) and running its workflows are outward actions: ask Jordan first.

## Review Focus

1. **The page is full** (a LAN match is visible): the new row and **Name** still show; something else gives way. Test in Task 1.
2. **Two friends press the row at the same moment:** one creates, both end up in the same match. Test in Task 2.
3. **The VPS is down:** pressing the row says so in plain words within the client's existing timeout instead of hanging. Check in Task 2.
4. **A friend's name is still the computer's login name** ("jordan", "admin"): the lobby shows it, and the Name row is one press away. Covered by Task 1's row order.
5. **The `.app` is moved** (Downloads → Applications) or its path has spaces: the launcher still finds `bin/street-game` inside the bundle. Check in Task 3.

---

### Task 1: The row

**Files:**
- Modify: `crates/street-game/src/online.rs` — `Row` enum (~line 154), `OnlineForm::row_list` (~line 174), `rows`/`help` (~lines 188–250), new `OnlineForm::args_home`, tests (~line 2014 `the_page_fits_the_main_menus_six_rows_and_hosts_at_home` and the one at ~line 2073)
- Modify: `crates/street-game/src/menu.rs` — the `(Page::Online, k)` match (~line 3234)
- Modify: `crates/street-game/src/main.rs` — `--home` flag (~line 384), usage text `crates/street-game/src/usage.txt`

**Interfaces:**
- Produces:
  - `Row::Home`
  - `pub const HOME_SERVER: &str = "5.78.146.111";` and `pub fn home_server() -> String` (env `STREET_HOME_SERVER` if set and non-empty, else `HOME_SERVER`)
  - `impl OnlineForm { pub fn args_home(&self) -> OnlineArgs }` → `server: Some(home_server())`, `create: true`, `people: 6`, `match_name: "street"`, `name: self.name`, `side: self.side`, `spectate: false`, rest default.
  - `--home` on the command line: same `OnlineArgs` as pressing the row (for scripts and a desktop shortcut); combinable with `--name`, `--side`, `--ready`, `--bot`.
- Row order (decided): `Home, Host(2), Host(6), [Lan], Code, Name, Browse, Spectate`, truncated to `ROWS` (6). So without a LAN match the page shows `Home, Host(2), Host(6), Code, Name, Browse`; with one, `Home, Host(2), Host(6), Lan, Code, Name`. Watch Only stays reachable on the command line (`--watch`) and is the row that gives way.

- [ ] **Step 1: Write the failing tests** in `online.rs`'s tests:
  - Update `the_page_fits_the_main_menus_six_rows_and_hosts_at_home` to expect `[Home, Host(2), Host(6), Code, Name, Browse]`.
  - Update the LAN-case test (~line 2073) to expect `[Home, Host(2), Host(6), Lan(0), Code, Name]`.
  - `the_home_row_creates_or_joins_on_the_home_server`: `args_home()` → `server == Some("5.78.146.111")`, `create`, `people == 6`, `match_name == "street"`.
  - `the_home_server_can_be_overridden`: with `STREET_HOME_SERVER=127.0.0.1:7400`, `home_server() == "127.0.0.1:7400"` (set/remove the variable inside the test; mark it `#[serial]`-free by using a private `home_server_from(env: Option<String>)` helper that `home_server()` calls, and test the helper).
  - `the_home_row_reads_its_label_and_help`: `rows()[0] == "Play on Jordan's server"`, `help(0) == "Join tonight's game on Jordan's server, or start it."`.
  - In `main.rs` tests (or the args parser's): `--home` parses to the same `server`/`create`/`people`/`match_name` as `args_home()`.

- [ ] **Step 2: Run to see them fail.** `cargo test -p street-game online` → FAIL.

- [ ] **Step 3: Implement.** Add the row, label, help and `args_home`. In `menu.rs`, `Row::Home` does what `Row::Host` does to the setup (`setup.seats.clear(); setup.demo = false;`), sets `menus.online.people = 6`, and sets `menus.go_online = Some(menus.online.args_home())`. Do not set `hosting` (no built-in server).

- [ ] **Step 4: Run to see them pass.** `cargo test -p street-game` → PASS; workspace checks → clean.

- [ ] **Step 5: Commit.** `git add crates/street-game/src/online.rs crates/street-game/src/menu.rs crates/street-game/src/main.rs crates/street-game/src/usage.txt` → `Online: Play on Jordan's server creates or joins in one press`.

---

### Task 2: Prove create-or-join against a local server

Uses the disc (`STREET_ISO`); no new production code unless a check fails.

- [ ] **Step 1: Write the failing server test** in `server.rs` tests (no disc needed): `a_second_create_for_a_live_match_joins_it`: two `join("street", Some(MatchSetup::standard(Default::default(), 1)))` from two addresses → one `Created` event, two `Joined`, one match. If it already passes, keep it as a guard and note that in the commit.
- [ ] **Step 2: Run it.** `cargo test -p street-net a_second_create` → PASS (or fix `join` so it does).
- [ ] **Step 3: Simultaneous presses, for real.** Start `street-server --vol2 "$STREET_ISO" --bind 127.0.0.1`. Launch two clients within the same second: `STREET_HOME_SERVER=127.0.0.1 street-game --iso "$STREET_ISO" --home --name P1 --ready --bot` and the same with `--name P2`. Server log shows `match "street" created` once and two `joined`; the match starts.
- [ ] **Step 4: Server down.** Stop the server; run one client with `--home` and no `--bot`; the Online page shows the existing unreachable/timeout message within the client's timeout (record what it says; if it hangs, fix and add a test).
- [ ] **Step 5: Commit** (if anything changed). `git add crates/street-net/src/server.rs` → `Server: a create for a live match joins it`.

---

### Task 3: macOS bundle and release job

**Files:**
- Create: `tools/macos/bundle.sh` (args: `<release-dir> <out-dir> <version>`; makes `<out-dir>/Streetball Revival.app` and `<out-dir>/streetball-revival-<version>-macos.zip`)
- Create: `tools/macos/Info.plist` (template: `CFBundleName` `Streetball Revival`, `CFBundleIdentifier` `io.github.jordanlevy99.streetball-revival`, `CFBundleExecutable` `StreetballRevival`, `CFBundleShortVersionString` `__VERSION__`, `LSMinimumSystemVersion` `13.0`, `NSHighResolutionCapable` true)
- Create: `docs/MACOS.md` (the first-open text from Global Constraints, plus where saves live: `~/Documents/Streetball Revival`)
- Modify: `.github/workflows/release.yml` (a `macos-14` matrix entry; a bash step that runs the script; upload and release the zip like the others)

**Interfaces:**
- Bundle layout (the launcher looks for `bin/street-game` next to itself, `crates/street-launcher/src/main.rs:116`):
  `Streetball Revival.app/Contents/{Info.plist, MacOS/StreetballRevival, MacOS/bin/street-game, MacOS/bin/street-server, MacOS/bin/street-export, Resources/docs/{README.md, LEGAL.md, LICENSE, HOW TO PLAY ONLINE.md, MACOS.md}}`
- After assembling: `codesign --force --deep -s - "<app>"` (ad-hoc; required for Apple Silicon, not notarization), then `ditto -c -k --keepParent "<app>" "<zip>"`.

- [ ] **Step 1: Write the check first.** `tools/macos/check_bundle.sh <app>`: exits non-zero unless every path in the layout exists, `plutil -lint` passes on the plist, and `codesign -v` passes. Run it against a missing app → non-zero.
- [ ] **Step 2: Write `bundle.sh` and the plist.** `cargo build --release -p street-launcher -p street-game -p street-server -p street-export`, then `tools/macos/bundle.sh target/release dist 0.0.0-local` → `check_bundle.sh "dist/Streetball Revival.app"` exits 0.
- [ ] **Step 3: It runs from a path with spaces.** Copy the app to `/tmp/Space Test/`, `open` it → the launcher window appears; pick the disc; **Play** starts the game (screenshot or Jordan's eyes).
- [ ] **Step 4: Add the CI job.** Matrix entry: `os: macos-14, platform: macos, launcher: StreetballRevival, binary: street-game, server: street-server, export: street-export`. Skip the Windows-only one-file step and the Linux library step for it; add a `bash` step `tools/macos/bundle.sh target/release dist "${{ github.ref_name }}"`; upload `streetball-revival-${{ github.ref_name }}-macos.zip` and add it to the release `files`. Keep `dtolnay/rust-toolchain@1.98.1`.
- [ ] **Step 5: Validate the workflow file.** `actionlint .github/workflows/release.yml` if installed, else `python3 -I -c "import yaml,sys;yaml.safe_load(open(sys.argv[1]))" .github/workflows/release.yml` → no error.
- [ ] **Step 6: Commit.** `git add tools/macos/bundle.sh tools/macos/check_bundle.sh tools/macos/Info.plist docs/MACOS.md .github/workflows/release.yml` → `Release: an Apple Silicon app for macOS`.
- [ ] **Step 7: First real release (ask Jordan first).** Push the branch to `origin`, merge to the fork's `main`, tag `v0.1.0-jl.1`, push the tag. The fork's release workflow produces Windows, Linux and macOS downloads. Download the macOS zip on Jordan's Mac, follow `docs/MACOS.md`, play a match.
