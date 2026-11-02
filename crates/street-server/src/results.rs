//! Result files (`--results <dir>`): each finished round, written as one
//! schema-1 JSON file the moment it is won, for the site to import.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};
use street_net::GameRecord;
use street_net::attribution::Line;
use street_sim::Rules;
use street_sim::stats::{
    ACTOR_STATS, ALLEY_OOPS, ASSISTS, ATTEMPTS, BIGGEST_LEAD, BLOCKS, DUNKS, FIELD_GOALS, LEVEL1,
    LEVEL2, METER_DROPS, METER_DROPS_POCKETED, METER_FILLS, METER_FILLS_POCKETED, POINTS, REBOUNDS,
    SLAMS, STEALS, THREE_ATTEMPTS, THREES, TRICK_POINTS,
};

/// The result files' schema; the site imports exactly this.
const SCHEMA: u32 = 1;
/// The network's ticks a second.
const TICKS_PER_SECOND: f64 = 60.0;
/// Where the side-only stats start (`stats::SIDE_STATS`'s 0x10..0x27).
const FIRST_SIDE_STAT: usize = 0x10;

/// Stats 0..14, as every stats object names them.
const STAT_KEYS: [(usize, &str); ACTOR_STATS] = [
    (POINTS, "points"),
    (DUNKS, "dunks"),
    (ALLEY_OOPS, "alley_oops"),
    (ASSISTS, "assists"),
    (REBOUNDS, "rebounds"),
    (STEALS, "steals"),
    (BLOCKS, "blocks"),
    (FIELD_GOALS, "field_goals"),
    (THREES, "threes"),
    (THREE_ATTEMPTS, "three_attempts"),
    (ATTEMPTS, "attempts"),
    (TRICK_POINTS, "trick_points"),
    (LEVEL1, "level1_gamebreakers"),
    (LEVEL2, "level2_gamebreakers"),
    (SLAMS, "slams"),
];

/// The side-only stats a side's `side_stats` names; all 24 are in `raw`.
const SIDE_STAT_KEYS: [(usize, &str); 5] = [
    (METER_FILLS, "meter_fills"),
    (METER_DROPS, "meter_drops"),
    (METER_FILLS_POCKETED, "meter_fills_pocketed"),
    (METER_DROPS_POCKETED, "meter_drops_pocketed"),
    (BIGGEST_LEAD, "biggest_lead"),
];

/// The disc's names for the teams, courts and players a record holds by id.
#[derive(Debug, Default)]
pub struct Names {
    teams: HashMap<u16, String>,
    /// By the court's bare, upper-cased id ([`_court_key`]).
    courts: HashMap<String, String>,
    players: HashMap<u16, String>,
}

impl Names {
    /// The disc's team, court and player names.
    pub fn from_disc(path: &Path) -> Result<Names, String> {
        use street_assets::db;
        let what = |e: street_assets::Error| format!("{}: {e}", path.display());
        let mut iso = street_assets::iso::Iso::open(path).map_err(what)?;
        let teams = db::teams(&mut iso)
            .map_err(what)?
            .into_iter()
            .filter_map(|t| Some((u16::try_from(t.index).ok()?, t.name)))
            .collect();
        let courts = db::courts(&mut iso)
            .map_err(what)?
            .into_iter()
            .map(|c| (_court_key(&c.id), c.name))
            .collect();
        let players = db::players(&mut iso)
            .map_err(what)?
            .into_iter()
            .filter_map(|p| {
                let name = format!("{} {}", p.first_name, p.last_name);
                Some((u16::try_from(p.index).ok()?, name.trim().to_owned()))
            })
            .collect();
        Ok(Names {
            teams,
            courts,
            players,
        })
    }

    /// No names: every name in a result file is `null`.
    pub fn empty() -> Names {
        Names::default()
    }

    fn _court(&self, id: &str) -> Option<&String> {
        self.courts.get(&_court_key(id))
    }
}

/// A court's bare, upper-cased id, from either a bare id or its archive's
/// path (`/XF/<ID>.VIV`).
fn _court_key(id: &str) -> String {
    let base = id
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(id)
        .to_ascii_uppercase();
    match base.strip_suffix(".VIV") {
        Some(bare) => bare.to_owned(),
        None => base,
    }
}

/// `record`, played (won) at `played_at_unix`, as a schema-1 result file.
pub fn to_json(record: &GameRecord, names: &Names, played_at_unix: u64) -> Value {
    let (played_at, _) = utc(played_at_unix);
    json!({
        "schema": SCHEMA,
        "game": "streetball",
        "id": _id(record, played_at_unix),
        "played_at": played_at,
        "duration_s": record.ticks as f64 / TICKS_PER_SECOND,
        "server_match": record.match_name,
        "round": record.round,
        "court": { "id": record.court, "name": names._court(&record.court) },
        "teams": _teams(record, names),
        "roster": { "base": record.roster_base },
        "rules": _rules(&record.rules),
        "seed": record.seed,
        "score": record.score,
        "winner": record.winner,
        "people": _people(record),
        "computer": _computer(record),
        "characters": _characters(record, names),
        "sides": _sides(record),
    })
}

/// The result file's name: `<stamp>-<match>-r<round>.json`.
pub fn file_name(record: &GameRecord, played_at_unix: u64) -> String {
    format!("{}.json", _id(record, played_at_unix))
}

/// Writes `value` to `dir/file_name` through a `.tmp` file and a rename,
/// so a reader never sees half a file.
pub fn write_atomic(dir: &Path, file_name: &str, value: &Value) -> std::io::Result<PathBuf> {
    let path = dir.join(file_name);
    let tmp = dir.join(format!("{file_name}.tmp"));
    let written = serde_json::to_vec_pretty(value)
        .map_err(std::io::Error::other)
        .and_then(|bytes| std::fs::write(&tmp, bytes))
        .and_then(|()| std::fs::rename(&tmp, &path));
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(path)
}

/// `secs` since the Unix epoch, in UTC: `2026-11-01T03:04:05Z` and the
/// compact `20261101T030405Z`.
fn utc(secs: u64) -> (String, String) {
    let (y, mo, d) = _civil_from_days(secs / 86_400);
    let t = secs % 86_400;
    let (h, mi, s) = (t / 3600, t / 60 % 60, t % 60);
    (
        format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}Z"),
        format!("{y:04}{mo:02}{d:02}T{h:02}{mi:02}{s:02}Z"),
    )
}

/// The civil (proleptic Gregorian) date `days` after 1970-01-01, by
/// Howard Hinnant's `civil_from_days`.
fn _civil_from_days(days: u64) -> (u64, u64, u64) {
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z % 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + u64::from(month <= 2);
    (year, month, day)
}

/// The round's id, the result file's stem: `<stamp>-<match>-r<round>`.
fn _id(record: &GameRecord, played_at_unix: u64) -> String {
    let (_, stamp) = utc(played_at_unix);
    format!("{stamp}-{}-r{}", _safe(&record.match_name), record.round)
}

/// The match's name as one safe piece of a file name: anything but ASCII
/// letters, digits, `_` and `-` becomes `_`.
fn _safe(match_name: &str) -> String {
    let safe: String = match_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if safe.is_empty() { "_".into() } else { safe }
}

/// The two teams: each named as the match's roster names it, else as the
/// disc does, else `null`.
fn _teams(record: &GameRecord, names: &Names) -> [Value; 2] {
    std::array::from_fn(|side| {
        let id = record.teams[side];
        let name = record.team_names[side]
            .as_ref()
            .or_else(|| names.teams.get(&id));
        json!({ "id": id, "name": name })
    })
}

fn _rules(rules: &Rules) -> Value {
    json!({
        "goal": format!("{:?}", rules.goal),
        "win_by": rules.win_by,
        "debug": format!("{rules:?}"),
    })
}

/// A stats object: stats 0..14 by name, in their order.
fn _stats(line: &Line) -> Value {
    let named: Map<String, Value> = STAT_KEYS
        .iter()
        .map(|&(k, key)| (key.to_owned(), line[k].into()))
        .collect();
    Value::Object(named)
}

/// A side's side-only stats by name, and all 24 as `raw`.
fn _side_stats(side_stats: &[i32]) -> Value {
    let mut named: Map<String, Value> = SIDE_STAT_KEYS
        .iter()
        .map(|&(k, key)| (key.to_owned(), side_stats[k - FIRST_SIDE_STAT].into()))
        .collect();
    named.insert("raw".into(), side_stats.into());
    Value::Object(named)
}

fn _people(record: &GameRecord) -> Value {
    record
        .people
        .iter()
        .map(|p| {
            json!({
                "name": p.name,
                "side": p.side,
                "seated_at_end": p.seated_at_end,
                "stats": _stats(&p.stats),
            })
        })
        .collect()
}

fn _computer(record: &GameRecord) -> Value {
    record
        .computer
        .iter()
        .enumerate()
        .map(|(side, line)| json!({ "side": side, "stats": _stats(line) }))
        .collect()
}

fn _characters(record: &GameRecord, names: &Names) -> Value {
    record
        .characters
        .iter()
        .map(|c| {
            json!({
                "actor": c.actor,
                "side": c.side,
                "record": c.record,
                "name": c.name.as_ref().or_else(|| names.players.get(&c.record)),
                "stats": _stats(&c.stats),
            })
        })
        .collect()
}

fn _sides(record: &GameRecord) -> Value {
    record
        .sides
        .iter()
        .enumerate()
        .map(|(side, s)| {
            json!({
                "side": side,
                "score": record.score[side],
                "stats": _stats(&s.stats),
                "side_stats": _side_stats(&s.side_stats),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use street_net::record::{CharacterLine, PersonLine, SideLine};
    use street_sim::stats::{ACTOR_STATS, SIDE_STATS};

    use super::*;

    /// The schema's stat keys, in the stats' index order.
    const SCHEMA_STAT_KEYS: [&str; ACTOR_STATS] = [
        "points",
        "dunks",
        "alley_oops",
        "assists",
        "rebounds",
        "steals",
        "blocks",
        "field_goals",
        "threes",
        "three_attempts",
        "attempts",
        "trick_points",
        "level1_gamebreakers",
        "level2_gamebreakers",
        "slams",
    ];

    fn line(points: i32) -> Line {
        let mut l = [0; ACTOR_STATS];
        l[POINTS] = points;
        l
    }

    fn record(match_name: &str) -> GameRecord {
        let mut side_stats = [0; SIDE_STATS];
        side_stats[BIGGEST_LEAD - 0x10] = 6;
        GameRecord {
            match_name: match_name.into(),
            round: 0,
            ticks: 30_744,
            court: "LOT9".into(),
            teams: [3, 7],
            roster: vec![41, 42, 43, 44, 45, 46],
            score: [21, 17],
            winner: 0,
            rules: Rules::default(),
            characters: vec![
                CharacterLine {
                    actor: 0,
                    side: 0,
                    record: 41,
                    name: None,
                    stats: line(9),
                },
                CharacterLine {
                    actor: 1,
                    side: 0,
                    record: 42,
                    name: None,
                    stats: line(0),
                },
            ],
            sides: [
                SideLine {
                    stats: line(21),
                    side_stats,
                },
                SideLine {
                    stats: line(17),
                    side_stats: [0; SIDE_STATS],
                },
            ],
            people: vec![PersonLine {
                name: "Jo".into(),
                side: 0,
                seated_at_end: true,
                stats: line(9),
            }],
            computer: [line(12), line(17)],
            seed: 0xdead_beef,
            roster_base: None,
            team_names: [None, None],
        }
    }

    fn names() -> Names {
        Names {
            teams: HashMap::from([(3, "Harbor Hawks".into()), (7, "Mesa Coyotes".into())]),
            courts: HashMap::from([("LOT9".into(), "Lot 9".into())]),
            players: HashMap::from([(41, "Ada Reyes".into())]),
        }
    }

    /// A fresh, empty directory of this test's own.
    fn temp_dir(test: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "street-server-results-{test}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn utc_formats_both_ways() {
        assert_eq!(
            utc(1793502245),
            ("2026-11-01T03:04:05Z".into(), "20261101T030405Z".into())
        );
    }

    #[test]
    fn the_json_has_schema_1_and_named_stats() {
        let v = to_json(&record("park"), &names(), 1793502245);
        assert_eq!(v["schema"], 1);
        assert_eq!(v["game"], "streetball");
        assert_eq!(v["id"], "20261101T030405Z-park-r0");
        assert_eq!(v["played_at"], "2026-11-01T03:04:05Z");
        assert_eq!(v["duration_s"], 512.4);
        assert_eq!(v["server_match"], "park");
        assert_eq!(v["court"]["name"], "Lot 9");
        assert_eq!(v["people"][0]["stats"]["points"], 9);
        assert_eq!(v["teams"][0]["name"], "Harbor Hawks");
        assert_eq!(v["characters"][0]["name"], "Ada Reyes");
        assert_eq!(v["computer"][1]["side"], 1);
        assert_eq!(v["computer"][1]["stats"]["points"], 17);
        assert_eq!(v["sides"][0]["score"], 21);
        assert_eq!(v["sides"][0]["side_stats"]["biggest_lead"], 6);
        assert_eq!(
            v["sides"][0]["side_stats"]["raw"].as_array().unwrap().len(),
            SIDE_STATS
        );
        assert_eq!(v["rules"]["win_by"], Rules::default().win_by);
        let keys: Vec<&str> = v["people"][0]["stats"]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys, SCHEMA_STAT_KEYS, "all 15, in the stats' order");
        // A u32: a JSON number, exact in JavaScript.
        assert_eq!(v["seed"], 0xdead_beef_u32);
        assert!(v["seed"].is_u64());
        assert!(v["roster"]["base"].is_null(), "the disc's own roster");
    }

    #[test]
    fn the_match_rosters_names_win_over_the_discs() {
        let mut r = record("park");
        r.roster_base = Some("ab".repeat(32));
        r.characters[0].name = Some("Bo Lantern".into());
        r.team_names = [None, Some("Tin Owls".into())];
        let v = to_json(&r, &names(), 1793502245);
        assert_eq!(v["roster"]["base"], "ab".repeat(32));
        assert_eq!(v["characters"][0]["name"], "Bo Lantern");
        assert_eq!(v["teams"][1]["name"], "Tin Owls");
        // Not carried: the disc's, else null.
        assert_eq!(v["teams"][0]["name"], "Harbor Hawks");
        assert!(v["characters"][1]["name"].is_null(), "neither has one");
        r.characters[1].name = Some("Cy Marsh".into());
        let v = to_json(&r, &Names::empty(), 1793502245);
        assert_eq!(v["characters"][1]["name"], "Cy Marsh");
        assert!(v["teams"][0]["name"].is_null());
    }

    #[test]
    fn unknown_names_are_null() {
        let v = to_json(&record("park"), &Names::empty(), 1793502245);
        assert!(v["teams"][0]["name"].is_null());
        assert!(v["court"]["name"].is_null());
        assert!(v["characters"][0]["name"].is_null());
    }

    #[test]
    fn a_court_is_named_by_its_bare_id_or_its_archive() {
        let names = names();
        for id in ["LOT9", "lot9", "/XF/LOT9.VIV", "/xf/lot9.viv"] {
            assert_eq!(names._court(id).map(String::as_str), Some("Lot 9"), "{id}");
        }
        assert_eq!(names._court("PIER"), None);
    }

    #[test]
    fn file_names_stay_one_safe_file() {
        let safe = |name: &str| {
            let stamp = name.get(..16).unwrap_or_default();
            let Some(rest) = name.get(16..).and_then(|r| r.strip_prefix('-')) else {
                return false;
            };
            let Some(rest) = rest.strip_suffix(".json") else {
                return false;
            };
            let Some((matched, round)) = rest.rsplit_once("-r") else {
                return false;
            };
            stamp
                .chars()
                .all(|c| c.is_ascii_digit() || c == 'T' || c == 'Z')
                && !matched.is_empty()
                && matched
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                && !round.is_empty()
                && round.chars().all(|c| c.is_ascii_digit())
        };
        for match_name in ["../etc", "a/b c", "🏀 night", ""] {
            let name = file_name(&record(match_name), 1793502245);
            assert!(safe(&name), "{match_name:?} -> {name:?}");
            assert!(!name.contains('/'), "{name:?}");
        }
        assert_eq!(
            file_name(&record("park"), 1793502245),
            "20261101T030405Z-park-r0.json"
        );
    }

    #[test]
    fn writes_are_atomic() {
        let dir = temp_dir("atomic");
        let value = to_json(&record("park"), &names(), 1793502245);
        let path = write_atomic(&dir, "round.json", &value).unwrap();
        assert_eq!(path, dir.join("round.json"));
        let read: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(read, value);
        let left: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left, ["round.json"], "no .tmp remains");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_unwritable_directory_is_an_error_not_a_panic() {
        let dir = std::env::temp_dir().join(format!(
            "street-server-results-missing-{}/no such dir",
            std::process::id()
        ));
        let value = serde_json::json!({ "schema": 1 });
        assert!(write_atomic(&dir, "round.json", &value).is_err());
    }
}
