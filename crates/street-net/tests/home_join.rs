//! Two friends press "Play on Jordan's server" at the same moment: each
//! press is a create-join for the match "street", and both land in one
//! match. A server and two clients in one process, over an in-memory
//! network on a simulated clock, so the run is exact and fast.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use street_net::{
    Client, ClientConfig, Conditions, Disc, Join, Joiner, MatchSetup, MemoryNetwork, Server,
    ServerConfig, ServerEvent,
};

const SERVER: &str = "10.0.0.1:7375";
const MATCH: &str = "street";

#[test]
fn a_second_create_for_a_live_match_joins_it() {
    let net = MemoryNetwork::new(Conditions::default(), 7);
    let mut server = Server::new(
        Box::new(net.endpoint(addr(SERVER))),
        ServerConfig::default(),
        disc(),
    );
    let mut presses = [
        press(&net, "10.0.0.2:5000", "P1"),
        press(&net, "10.0.0.3:5000", "P2"),
    ];

    let events = run(&net, &mut server, &mut presses);

    assert_eq!(created(&events), 1, "one match created: {events:?}");
    assert_eq!(
        joined(&events),
        vec![addr("10.0.0.2:5000"), addr("10.0.0.3:5000")],
        "both presses joined it: {events:?}"
    );
    assert_eq!(server.matches().count(), 1);
    assert_eq!(server.host(MATCH).unwrap().seats().len(), 2);
}

/// A machine with no disc: this test plays the rules' stand-ins.
fn disc() -> Arc<Disc> {
    Arc::new(Disc::stand_ins())
}

fn addr(s: &str) -> SocketAddr {
    s.parse().unwrap()
}

/// One press of the Online page's first row, from the machine at `from`.
fn press(net: &MemoryNetwork, from: &str, name: &str) -> Client {
    Client::new(
        Box::new(net.endpoint(addr(from))),
        addr(SERVER),
        home_join(name),
        ClientConfig::default(),
        disc(),
    )
}

/// What the row sends: the match "street", created if nobody has yet.
fn home_join(name: &str) -> Join {
    Join {
        match_name: MATCH.into(),
        players: vec![Joiner {
            name: name.into(),
            team: None,
        }],
        create: Some(MatchSetup::standard(Default::default(), 1)),
        // The client sends its own disc's digest.
        disc: [0; 32],
    }
}

/// Both clients send on the same frame; a second of frames settles them.
fn run(net: &MemoryNetwork, server: &mut Server, clients: &mut [Client]) -> Vec<ServerEvent> {
    let mut events = Vec::new();
    for step in 0..250 {
        let now = Duration::from_millis(step * 4);
        net.set_time(now);
        for client in clients.iter_mut() {
            client.update(now);
        }
        events.extend(server.update(now));
    }
    events
}

fn created(events: &[ServerEvent]) -> usize {
    events
        .iter()
        .filter(|e| matches!(e, ServerEvent::Created { name } if name == MATCH))
        .count()
}

fn joined(events: &[ServerEvent]) -> Vec<SocketAddr> {
    let mut addrs: Vec<SocketAddr> = events
        .iter()
        .filter_map(|e| match e {
            ServerEvent::Joined { name, addr, .. } if name == MATCH => Some(*addr),
            _ => None,
        })
        .collect();
    addrs.sort();
    addrs
}
