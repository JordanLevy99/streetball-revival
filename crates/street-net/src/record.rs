//! A finished round, as the server records it: the state at the tick the
//! round is won. The match's line-up, rules, seed and roster, the score,
//! each character's and each side's stats, and each person's, from the
//! [`Ledger`] that followed their pads.

use std::net::SocketAddr;

use street_assets::roster_share::MatchRoster;
use street_sim::stats::SIDE_STATS;
use street_sim::{Phase, Rules};

use crate::attribution::{Ledger, Line, Seated};
use crate::game::Match;
use crate::protocol::MatchSetup;

/// One finished round of a match.
#[derive(Clone, Debug, PartialEq)]
pub struct GameRecord {
    pub match_name: String,
    /// The round: 0 for the first game, one more for each rematch.
    pub round: u32,
    /// The network's ticks the round ran, to the tick it was won.
    pub ticks: u64,
    /// The court's id.
    pub court: String,
    /// The two teams' ids.
    pub teams: [u16; 2],
    /// The two teams' names, where the match's roster carries the team.
    pub team_names: [Option<String>; 2],
    /// Each character's database record.
    pub roster: Vec<u16>,
    /// The roster mod the match's roster was built on, its id in hex;
    /// `None` for the disc's own.
    pub roster_base: Option<String>,
    /// The seed the match's world was made with.
    pub seed: u32,
    pub score: [u32; 2],
    /// The side that won.
    pub winner: u8,
    pub rules: Rules,
    pub characters: Vec<CharacterLine>,
    pub sides: [SideLine; 2],
    /// Everyone who played, in the order they were first seen.
    pub people: Vec<PersonLine>,
    /// What the computer did, by side, with the characters no one drove.
    pub computer: [Line; 2],
}

/// One character's stats.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CharacterLine {
    pub actor: u8,
    pub side: u8,
    /// Its database record.
    pub record: u16,
    /// Its name in the match's line-up, if the match carries one.
    pub name: Option<String>,
    pub stats: Line,
}

/// One side's stats: 0..14, as its characters keep them, and 0x10..0x27.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SideLine {
    pub stats: Line,
    pub side_stats: [i32; SIDE_STATS],
}

/// One person's stats.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PersonLine {
    pub name: String,
    pub side: u8,
    /// Still in their seat the tick the round was won.
    pub seated_at_end: bool,
    pub stats: Line,
}

/// The record of round `round` of `match_name`, played from `setup` (its
/// roster unpacked as `roster`, if it carries one) to `state`, its people's
/// stats in `ledger`, and `seated_now` in their seats now; `None` while the
/// game is not over.
pub fn game_record(
    match_name: &str,
    round: u32,
    setup: &MatchSetup,
    roster: Option<&MatchRoster>,
    state: &Match,
    ledger: &Ledger,
    seated_now: &[Seated],
) -> Option<GameRecord> {
    let Phase::Over { winner } = state.world.phase else {
        return None;
    };
    let world = &state.world;
    let stats = &world.stats;
    let still_seated = |addr: SocketAddr, seat: u8, name: &str| {
        seated_now
            .iter()
            .any(|s| s.addr == addr && s.seat == seat && s.name == name)
    };
    Some(GameRecord {
        match_name: match_name.to_owned(),
        round,
        ticks: state.tick(),
        court: setup.court.clone(),
        teams: setup.teams,
        team_names: setup.teams.map(|id| _team_name(roster, id)),
        roster: setup.roster.clone(),
        roster_base: roster.and_then(|m| m.roster.base.mod_hex()),
        seed: setup.seed,
        score: world.score,
        winner: winner as u8,
        rules: world.rules,
        characters: stats
            .players
            .iter()
            .enumerate()
            .map(|(i, &line)| CharacterLine {
                actor: i as u8,
                side: world.team_of(i) as u8,
                record: setup.roster[i],
                name: _line_up_name(roster, i, setup.roster[i]),
                stats: line,
            })
            .collect(),
        sides: std::array::from_fn(|side| SideLine {
            stats: stats.teams[side],
            side_stats: stats.sides[side],
        }),
        people: ledger
            .people()
            .iter()
            .map(|p| PersonLine {
                name: p.name.clone(),
                side: p.side,
                seated_at_end: still_seated(p.addr, p.seat, &p.name),
                stats: p.stats,
            })
            .collect(),
        computer: *ledger.computer(),
    })
}

/// The name of `roster`'s line-up player `i`, if it is `record`'s and has
/// one.
fn _line_up_name(roster: Option<&MatchRoster>, i: usize, record: u16) -> Option<String> {
    let p = roster?
        .lineup
        .get(i)
        .filter(|p| p.index == usize::from(record))?;
    let name = format!("{} {}", p.first_name, p.last_name);
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

/// Team `id`'s name, if `roster` carries the team (one it changed or added).
fn _team_name(roster: Option<&MatchRoster>, id: u16) -> Option<String> {
    roster?
        .roster
        .teams
        .iter()
        .find(|t| t.index == usize::from(id))
        .map(|t| t.name.trim())
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use street_assets::db::Team;
    use street_assets::roster_share::{Base, SharedRoster, blank};
    use street_sim::stats::{ACTOR_STATS, POINTS, REBOUNDS};

    use super::*;

    fn addr(last: u8) -> SocketAddr {
        SocketAddr::from(([10, 0, 0, last], 7375))
    }

    fn standard() -> MatchSetup {
        MatchSetup::standard(Default::default(), 1)
    }

    #[test]
    fn no_record_before_the_game_is_over() {
        let setup = standard();
        let state = setup.start();
        assert_eq!(
            game_record("park", 0, &setup, None, &state, &Ledger::default(), &[]),
            None
        );
    }

    #[test]
    fn a_won_game_records_its_characters_sides_and_people() {
        let mut setup = standard();
        setup.court = "pier".into();
        setup.teams = [7, 9];
        setup.roster = vec![10, 11, 12, 13, 14, 15];
        let mut state = setup.start();
        state.tick = 900;
        state.world.phase = Phase::Over { winner: 1 };
        state.world.score = [17, 21];
        let before = state.world.stats.players.clone();
        state.world.stats.players[0][POINTS] = 2;
        state.world.stats.players[4][REBOUNDS] = 3;
        state.world.stats.teams[1][REBOUNDS] = 3;
        state.world.stats.sides[1][0] = 6;
        // Jo drives character 0 from seat 0; the computer has character 4.
        let jo = Seated {
            seat: 0,
            addr: addr(1),
            name: "Jo",
            side: 0,
        };
        let mut ledger = Ledger::default();
        ledger.credit(
            &before,
            &state.world.stats.players,
            |i| state.world.team_of(i),
            |i| (i == 0).then_some(0),
            &[jo],
        );

        let record = game_record("park", 2, &setup, None, &state, &ledger, &[jo]).unwrap();

        assert_eq!(record.match_name, "park");
        assert_eq!(record.round, 2);
        assert_eq!(record.ticks, 900);
        assert_eq!(record.court, "pier");
        assert_eq!(record.teams, [7, 9]);
        assert_eq!(record.roster, [10, 11, 12, 13, 14, 15]);
        assert_eq!((record.score, record.winner), ([17, 21], 1));
        assert_eq!(record.rules, setup.world.rules);
        assert_eq!(record.characters.len(), 6);
        let four = &record.characters[4];
        assert_eq!((four.actor, four.side, four.record), (4, 1, 14));
        assert_eq!(four.stats[REBOUNDS], 3);
        assert_eq!(record.sides[1].stats[REBOUNDS], 3);
        assert_eq!(record.sides[1].side_stats[0], 6);
        assert_eq!(record.sides[0].stats, [0; ACTOR_STATS]);
        assert_eq!(record.people.len(), 1);
        let person = &record.people[0];
        assert_eq!((person.name.as_str(), person.side), ("Jo", 0));
        assert!(person.seated_at_end);
        assert_eq!(person.stats[POINTS], 2);
        assert_eq!(record.computer[1][REBOUNDS], 3);
        assert_eq!(record.computer[0], [0; ACTOR_STATS]);
    }

    /// A match roster built on `base`: its line-up records 10..16, each
    /// named "First<record> Quill" but the second, which has no name, and
    /// team 9 renamed.
    fn rostered(base: Base) -> MatchRoster {
        let lineup = (10..16)
            .map(|record| {
                let mut p = blank(record);
                if record != 11 {
                    p.first_name = format!("First{record}");
                    p.last_name = "Quill".into();
                }
                p
            })
            .collect();
        let owls = Team {
            index: 9,
            name: "Tin Owls".into(),
            city: "Tin".into(),
            nickname: "Owls".into(),
            roster: Vec::new(),
            logo: 9,
        };
        MatchRoster {
            roster: SharedRoster {
                base,
                teams: vec![owls],
                ..Default::default()
            },
            lineup,
        }
    }

    fn won(setup: &MatchSetup) -> Match {
        let mut state = setup.start();
        state.world.phase = Phase::Over { winner: 0 };
        state
    }

    #[test]
    fn a_won_game_records_its_seed_roster_base_and_line_up_names() {
        let mut setup = standard();
        setup.seed = 0xdead_beef;
        setup.teams = [7, 9];
        setup.roster = (10..16).collect();
        let state = won(&setup);
        let roster = rostered(Base::Mod([0xab; 32]));

        let record = game_record(
            "park",
            0,
            &setup,
            Some(&roster),
            &state,
            &Ledger::default(),
            &[],
        )
        .unwrap();

        assert_eq!(record.seed, 0xdead_beef);
        assert_eq!(record.roster_base, Some("ab".repeat(32)));
        assert_eq!(record.characters[0].name.as_deref(), Some("First10 Quill"));
        assert_eq!(record.characters[1].name, None, "a nameless record");
        assert_eq!(record.characters[5].name.as_deref(), Some("First15 Quill"));
        assert_eq!(record.team_names, [None, Some("Tin Owls".into())]);
    }

    #[test]
    fn the_disc_roster_names_nothing_and_has_no_base() {
        let mut setup = standard();
        setup.roster = (10..16).collect();
        let state = won(&setup);
        let names = |roster: Option<&MatchRoster>| {
            let record =
                game_record("park", 0, &setup, roster, &state, &Ledger::default(), &[]).unwrap();
            let characters: Vec<Option<String>> =
                record.characters.into_iter().map(|c| c.name).collect();
            (record.roster_base, characters, record.team_names)
        };
        assert_eq!(names(None), (None, vec![None; 6], [None, None]));
        // An original-based roster has no base either; its names still count.
        let (base, characters, _) = names(Some(&rostered(Base::Original)));
        assert_eq!(base, None);
        assert_eq!(characters[0].as_deref(), Some("First10 Quill"));
    }

    #[test]
    fn a_line_up_out_of_step_with_the_setup_names_nothing() {
        let mut setup = standard();
        setup.roster = (20..26).collect();
        let state = won(&setup);
        let roster = rostered(Base::Original);
        let record = game_record(
            "park",
            0,
            &setup,
            Some(&roster),
            &state,
            &Ledger::default(),
            &[],
        )
        .unwrap();
        assert!(record.characters.iter().all(|c| c.name.is_none()));
    }

    #[test]
    fn only_the_same_machine_seat_and_name_count_as_still_seated() {
        let setup = standard();
        let mut state = setup.start();
        state.world.phase = Phase::Over { winner: 0 };
        let stats = state.world.stats.players.clone();
        let jo = Seated {
            seat: 0,
            addr: addr(1),
            name: "Jo",
            side: 0,
        };
        let mut ledger = Ledger::default();
        ledger.credit(&stats, &stats, |i| i % 2, |_| None, &[jo]);
        let record = |now: Seated| {
            game_record("park", 0, &setup, None, &state, &ledger, &[now])
                .unwrap()
                .people[0]
                .seated_at_end
        };
        assert!(record(jo));
        assert!(!record(Seated { seat: 2, ..jo }));
        assert!(!record(Seated {
            addr: addr(2),
            ..jo
        }));
        assert!(!record(Seated { name: "Max", ..jo }));
    }
}
