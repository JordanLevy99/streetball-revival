//! A finished round, as the server records it the tick it is won: the
//! match's line-up and rules, the score, each character's and each side's
//! stats, and each person's, from the [`Ledger`] that followed their pads.
//! The won game's replay that follows holds the world, so none of it
//! changes after.

use std::net::SocketAddr;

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
    /// Each character's database record.
    pub roster: Vec<u16>,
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
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CharacterLine {
    pub actor: u8,
    pub side: u8,
    /// Its database record.
    pub record: u16,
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

/// The record of round `round` of `match_name`, played from `setup` to
/// `state`, its people's stats in `ledger`, and `seated_now` in their seats
/// now; `None` while the game is not over.
pub fn game_record(
    match_name: &str,
    round: u32,
    setup: &MatchSetup,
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
        roster: setup.roster.clone(),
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

#[cfg(test)]
mod tests {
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
            game_record("park", 0, &setup, &state, &Ledger::default(), &[]),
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

        let record = game_record("park", 2, &setup, &state, &ledger, &[jo]).unwrap();

        assert_eq!(record.match_name, "park");
        assert_eq!(record.round, 2);
        assert_eq!(record.ticks, 900);
        assert_eq!(record.court, "pier");
        assert_eq!(record.teams, [7, 9]);
        assert_eq!(record.roster, [10, 11, 12, 13, 14, 15]);
        assert_eq!((record.score, record.winner), ([17, 21], 1));
        assert_eq!(record.rules, setup.world.rules);
        assert_eq!(record.characters.len(), 6);
        let four = record.characters[4];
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
            game_record("park", 0, &setup, &state, &ledger, &[now])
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
