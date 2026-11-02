//! Who did what: each character's stats credited to the person driving it.
//!
//! The world keeps stats by character ([`street_sim::stats`]), but online a
//! seat's pad moves between characters (a switch on defence, a hand-off)
//! and a seat can change hands mid-game. The [`Ledger`] follows the pads:
//! each tick, whatever a character's stats gained goes to the person whose
//! seat drove it that tick, or to the computer of its side when no seat
//! did. A person is their machine's address, their seat and their name
//! together: a seat's side is fixed while a game runs, two people on one
//! machine always sit in different seats, and a machine that drops and
//! rejoins under another name is someone else in the same seat. So two who
//! share a name stay apart, on one side or both.

use std::net::SocketAddr;

use street_sim::stats::ACTOR_STATS;

/// One character's (or one person's) stats 0..14.
pub type Line = [i32; ACTOR_STATS];

/// Someone in a seat this tick.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seated<'a> {
    /// The seat, 0-based (1P = 0).
    pub seat: u8,
    pub addr: SocketAddr,
    pub name: &'a str,
    pub side: u8,
}

/// One person's stats over the game.
#[derive(Clone, Debug, PartialEq)]
pub struct Tally {
    pub addr: SocketAddr,
    /// The seat, 0-based (1P = 0).
    pub seat: u8,
    pub name: String,
    /// The side of the seat.
    pub side: u8,
    pub stats: Line,
}

/// Every person's stats, and the computer's for each side.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Ledger {
    people: Vec<Tally>,
    computer: [Line; 2],
}

impl Ledger {
    /// Credit one tick: each character `i`'s gain from `before[i]` to
    /// `after[i]` goes to the person in seat `seat_of(i)`, or, if no one
    /// in `seated` sits there, to the computer of side `side_of(i)`.
    /// Everyone in `seated` gets a tally, stats or not.
    pub fn credit(
        &mut self,
        before: &[Line],
        after: &[Line],
        side_of: impl Fn(usize) -> usize,
        seat_of: impl Fn(usize) -> Option<usize>,
        seated: &[Seated],
    ) {
        for s in seated {
            self.tally(s);
        }
        for (i, (was, now)) in before.iter().zip(after).enumerate() {
            let gain: Line = std::array::from_fn(|k| now[k] - was[k]);
            if gain.iter().all(|&g| g == 0) {
                continue;
            }
            let driver =
                seat_of(i).and_then(|seat| seated.iter().find(|s| usize::from(s.seat) == seat));
            let line = match driver {
                Some(s) => &mut self.tally(s).stats,
                None => &mut self.computer[side_of(i).min(1)],
            };
            for (total, g) in line.iter_mut().zip(gain) {
                *total += g;
            }
        }
    }

    /// Everyone who played, in the order they were first seen.
    pub fn people(&self) -> &[Tally] {
        &self.people
    }

    /// The computer's stats, by side.
    pub fn computer(&self) -> &[Line; 2] {
        &self.computer
    }

    /// The tally of the person in `s`, made if they are new.
    fn tally(&mut self, s: &Seated) -> &mut Tally {
        let k = match self
            .people
            .iter()
            .position(|p| p.addr == s.addr && p.seat == s.seat && p.name == s.name)
        {
            Some(k) => k,
            None => {
                self.people.push(Tally {
                    addr: s.addr,
                    seat: s.seat,
                    name: s.name.to_owned(),
                    side: s.side,
                    stats: [0; ACTOR_STATS],
                });
                self.people.len() - 1
            }
        };
        &mut self.people[k]
    }
}

#[cfg(test)]
mod tests {

    use street_sim::stats::{ACTOR_STATS, POINTS};

    use super::*;

    fn line(points: i32) -> Line {
        let mut l = [0; ACTOR_STATS];
        l[POINTS] = points;
        l
    }

    fn addr(last: u8) -> SocketAddr {
        SocketAddr::from(([10, 0, 0, last], 7375))
    }

    /// Actors 0..2 play for side 0, 3..5 for side 1.
    fn side_of(i: usize) -> usize {
        i / 3
    }

    fn zeros() -> Vec<Line> {
        vec![line(0); 6]
    }

    fn with(actor: usize, points: i32) -> Vec<Line> {
        let mut lines = zeros();
        lines[actor] = line(points);
        lines
    }

    #[test]
    fn a_change_goes_to_the_person_driving_that_character() {
        let mut ledger = Ledger::default();
        let seated = [Seated {
            seat: 0,
            addr: addr(1),
            name: "Jo",
            side: 0,
        }];
        ledger.credit(
            &zeros(),
            &with(1, 2),
            side_of,
            |i| (i == 1).then_some(0),
            &seated,
        );
        assert_eq!(ledger.people().len(), 1);
        assert_eq!(ledger.people()[0].addr, addr(1));
        assert_eq!(ledger.people()[0].name, "Jo");
        assert_eq!(ledger.people()[0].side, 0);
        assert_eq!(ledger.people()[0].stats[POINTS], 2);
        assert_eq!(ledger.computer(), &[line(0); 2]);
    }

    #[test]
    fn a_change_on_an_undriven_character_goes_to_the_computer_of_its_side() {
        let mut ledger = Ledger::default();
        ledger.credit(&zeros(), &with(4, 3), side_of, |_| None, &[]);
        assert_eq!(ledger.computer()[1][POINTS], 3);
        assert_eq!(ledger.computer()[0], line(0));
        assert!(ledger.people().is_empty());
    }

    #[test]
    fn a_hand_off_moves_credit_with_the_pad() {
        let mut ledger = Ledger::default();
        let seated = [Seated {
            seat: 0,
            addr: addr(1),
            name: "Jo",
            side: 0,
        }];
        ledger.credit(
            &zeros(),
            &with(0, 2),
            side_of,
            |i| (i == 0).then_some(0),
            &seated,
        );
        let before = with(0, 2);
        let mut after = before.clone();
        after[2] = line(1);
        ledger.credit(&before, &after, side_of, |i| (i == 2).then_some(0), &seated);
        assert_eq!(ledger.people().len(), 1);
        assert_eq!(ledger.people()[0].stats[POINTS], 3);
        assert_eq!(ledger.computer(), &[line(0); 2]);
    }

    #[test]
    fn a_seat_that_changes_hands_keeps_each_persons_share() {
        let mut ledger = Ledger::default();
        let drives = |i: usize| (i == 3).then_some(3);
        let max = [Seated {
            seat: 3,
            addr: addr(2),
            name: "Max",
            side: 1,
        }];
        ledger.credit(&zeros(), &with(3, 2), side_of, drives, &max);
        let lee = [Seated {
            seat: 3,
            addr: addr(3),
            name: "Lee",
            side: 1,
        }];
        ledger.credit(&with(3, 2), &with(3, 3), side_of, drives, &lee);
        let people = ledger.people();
        assert_eq!(people.len(), 2);
        assert_eq!(
            (people[0].name.as_str(), people[0].stats[POINTS]),
            ("Max", 2)
        );
        assert_eq!(
            (people[1].name.as_str(), people[1].stats[POINTS]),
            ("Lee", 1)
        );
    }

    #[test]
    fn a_seat_handed_to_another_name_on_one_machine_splits() {
        let mut ledger = Ledger::default();
        let drives = |i: usize| (i == 0).then_some(0);
        let jo = [Seated {
            seat: 0,
            addr: addr(1),
            name: "Jo",
            side: 0,
        }];
        ledger.credit(&zeros(), &with(0, 2), side_of, drives, &jo);
        let max = [Seated {
            seat: 0,
            addr: addr(1),
            name: "Max",
            side: 0,
        }];
        ledger.credit(&with(0, 2), &with(0, 3), side_of, drives, &max);
        let people = ledger.people();
        assert_eq!(people.len(), 2);
        assert_eq!(
            (people[0].name.as_str(), people[0].stats[POINTS]),
            ("Jo", 2)
        );
        assert_eq!(
            (people[1].name.as_str(), people[1].stats[POINTS]),
            ("Max", 1)
        );
    }

    #[test]
    fn two_people_with_one_name_stay_apart() {
        let mut ledger = Ledger::default();
        let seated = [
            Seated {
                seat: 0,
                addr: addr(1),
                name: "Player",
                side: 0,
            },
            Seated {
                seat: 1,
                addr: addr(2),
                name: "Player",
                side: 0,
            },
        ];
        let mut after = with(0, 2);
        after[1] = line(3);
        ledger.credit(&zeros(), &after, side_of, |i| (i < 2).then_some(i), &seated);
        let people = ledger.people();
        assert_eq!(people.len(), 2);
        assert_eq!((people[0].addr, people[0].stats[POINTS]), (addr(1), 2));
        assert_eq!((people[1].addr, people[1].stats[POINTS]), (addr(2), 3));
    }

    #[test]
    fn one_name_on_both_sides_stays_two_people() {
        let mut ledger = Ledger::default();
        let seated = [
            Seated {
                seat: 0,
                addr: addr(1),
                name: "Player",
                side: 0,
            },
            Seated {
                seat: 3,
                addr: addr(1),
                name: "Player",
                side: 1,
            },
        ];
        let mut after = with(0, 2);
        after[3] = line(3);
        ledger.credit(
            &zeros(),
            &after,
            side_of,
            |i| (i % 3 == 0).then_some(i),
            &seated,
        );
        let people = ledger.people();
        assert_eq!(people.len(), 2);
        assert_eq!(
            (people[0].seat, people[0].side, people[0].stats[POINTS]),
            (0, 0, 2)
        );
        assert_eq!(
            (people[1].seat, people[1].side, people[1].stats[POINTS]),
            (3, 1, 3)
        );
        assert_eq!(ledger.computer(), &[line(0); 2]);
        assert_sides_match(&ledger, &zeros(), &after);
    }

    #[test]
    fn everyone_seated_appears_even_without_stats() {
        let mut ledger = Ledger::default();
        let seated = [
            Seated {
                seat: 0,
                addr: addr(1),
                name: "Jo",
                side: 0,
            },
            Seated {
                seat: 3,
                addr: addr(2),
                name: "Max",
                side: 1,
            },
        ];
        ledger.credit(&zeros(), &zeros(), side_of, Some, &seated);
        let people = ledger.people();
        assert_eq!(people.len(), 2);
        assert_eq!((people[0].name.as_str(), people[0].side), ("Jo", 0));
        assert_eq!((people[1].name.as_str(), people[1].side), ("Max", 1));
        assert!(people.iter().all(|p| p.stats == line(0)));
    }

    #[test]
    fn sums_match_the_characters() {
        // A fixed sequence (an LCG), so the test is the same every run.
        let mut state: u32 = 12345;
        let mut next = move |n: u32| {
            state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            (state >> 16) % n
        };
        let names = ["Jo", "Max", "Lee", "Player"];
        let first = zeros();
        let mut before = first.clone();
        let mut ledger = Ledger::default();
        for _ in 0..50 {
            let mut after = before.clone();
            for line in after.iter_mut() {
                for stat in line.iter_mut() {
                    if next(4) == 0 {
                        *stat += next(5) as i32;
                    }
                }
            }
            // Seat k sits on side k / 3; one machine and name may sit on
            // either side. Each actor is driven by a seat of its own side,
            // or by the computer.
            let people: Vec<(SocketAddr, &str)> = (0..6)
                .map(|_| (addr(next(3) as u8), names[next(4) as usize]))
                .collect();
            let seated: Vec<Seated> = (0..6u8)
                .filter(|_| next(3) != 0)
                .map(|k| Seated {
                    seat: k,
                    addr: people[usize::from(k)].0,
                    name: people[usize::from(k)].1,
                    side: k / 3,
                })
                .collect();
            let drivers: Vec<Option<usize>> = (0..6)
                .map(|i| {
                    let seat = side_of(i) * 3 + next(3) as usize;
                    seated
                        .iter()
                        .any(|s| usize::from(s.seat) == seat)
                        .then_some(seat)
                })
                .collect();
            ledger.credit(&before, &after, side_of, |i| drivers[i], &seated);
            before = after;
        }
        assert!(ledger.people().len() > 6, "seats changed hands");
        assert!(ledger.people().iter().any(|p| p.stats != line(0)));
        assert!(ledger.computer().iter().all(|c| *c != line(0)));
        assert_sides_match(&ledger, &first, &before);
    }

    /// For each side and stat, the side's people and its computer together
    /// gained what the side's characters did from `first` to `last`.
    fn assert_sides_match(ledger: &Ledger, first: &[Line], last: &[Line]) {
        for side in 0..2 {
            for stat in 0..ACTOR_STATS {
                let played: i32 = (0..first.len())
                    .filter(|&i| side_of(i) == side)
                    .map(|i| last[i][stat] - first[i][stat])
                    .sum();
                let credited: i32 = ledger
                    .people()
                    .iter()
                    .filter(|p| usize::from(p.side) == side)
                    .map(|p| p.stats[stat])
                    .sum::<i32>()
                    + ledger.computer()[side][stat];
                assert_eq!(credited, played, "side {side}, stat {stat}");
            }
        }
    }
}
