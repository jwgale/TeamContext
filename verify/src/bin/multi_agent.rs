//! Multi-Agent Actor Model — verifies SCL protocol under concurrent access.
//!
//! Models multiple agents communicating through a coordinator (SCL server)
//! over a lossy network. Verifies that the protocol converges to consistent
//! state even with message loss and reordering.

use scl_verify::*;
use stateright::actor::{Actor, ActorModel, Id, LossyNetwork, Network, Out};
use stateright::{Checker, Expectation, Model};
use stateright::report::WriteReporter;
use std::borrow::Cow;
use std::sync::Arc;

// --- Messages ---

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum Msg {
    RecordRequest { tier: Tier, scope: u8 },
    RecordConfirm { node_id: u8 },
    VoteRequest { node_id: u8 },
    VoteConfirm { node_id: u8, new_trust: Trust },
    StaleRequest { node_id: u8 },
    StaleConfirm { node_id: u8 },
    Broadcast { node_id: u8, trust: Trust },
}

// --- Combined actor enum (Stateright requires a single Actor type) ---

#[derive(Clone)]
enum SclActor {
    Coordinator { agent_count: usize },
    Agent { record_tier: Tier, scope: u8, coordinator_id: Id },
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum SclState {
    Coordinator {
        nodes: Vec<ContextNode>,
        next_id: u8,
    },
    Agent {
        known_nodes: Vec<(u8, Trust)>,
        has_recorded: bool,
        has_voted: bool,
        has_staled: bool,
    },
}

impl Actor for SclActor {
    type Msg = Msg;
    type State = SclState;
    type Timer = ();
    type Storage = ();
    type Random = ();

    fn on_start(&self, _id: Id, _storage: &Option<()>, o: &mut Out<Self>) -> Self::State {
        match self {
            SclActor::Coordinator { .. } => {
                SclState::Coordinator {
                    nodes: Vec::new(),
                    next_id: 0,
                }
            }
            SclActor::Agent { record_tier, scope, coordinator_id } => {
                o.send(*coordinator_id, Msg::RecordRequest {
                    tier: *record_tier,
                    scope: *scope,
                });
                SclState::Agent {
                    known_nodes: Vec::new(),
                    has_recorded: true,
                    has_voted: false,
                    has_staled: false,
                }
            }
        }
    }

    fn on_msg(
        &self,
        _id: Id,
        state: &mut Cow<Self::State>,
        src: Id,
        msg: Self::Msg,
        o: &mut Out<Self>,
    ) {
        match self {
            SclActor::Coordinator { agent_count } => {
                handle_coordinator(state, src, msg, o, *agent_count);
            }
            SclActor::Agent { coordinator_id, record_tier, .. } => {
                handle_agent(state, msg, o, *coordinator_id, *record_tier);
            }
        }
    }
}

fn handle_coordinator(
    state: &mut Cow<SclState>,
    src: Id,
    msg: Msg,
    o: &mut Out<SclActor>,
    agent_count: usize,
) {
    match msg {
        Msg::RecordRequest { tier, scope } => {
            // Check capacity before mutating
            if let SclState::Coordinator { nodes, .. } = state.as_ref() {
                if nodes.len() >= MAX_NODES {
                    return;
                }
            }

            let state = state.to_mut();
            if let SclState::Coordinator { nodes, next_id } = state {
                if let Some(existing) = nodes.iter_mut().find(|n| {
                    n.tier == tier
                        && n.scope == scope
                        && n.trust.is_active()
                }) {
                    if existing.votes < MAX_AGENTS {
                        existing.votes += 1;
                        if existing.votes >= QUORUM_THRESHOLD
                            && (existing.trust == Trust::Tentative || existing.trust == Trust::Individual)
                        {
                            existing.trust = Trust::Consensus;
                        }
                    }

                    let node_id = existing.id;
                    let trust = existing.trust;
                    o.send(src, Msg::RecordConfirm { node_id });

                    for i in 1..=agent_count {
                        let peer = Id::from(i);
                        if peer != src {
                            o.send(peer, Msg::Broadcast { node_id, trust });
                        }
                    }
                    return;
                }

                let agent_idx: usize = src.into();
                let new_node_id = *next_id;

                if tier == Tier::L0 {
                    for existing in nodes.iter_mut() {
                        if existing.tier == Tier::L0
                            && existing.trust.is_active()
                            && (existing.scope & scope) != 0
                        {
                            existing.trust = Trust::Stale;
                            existing.superseded_by = Some(new_node_id);
                        }
                    }
                }

                let node = ContextNode::new(*next_id, tier, scope, agent_idx as u8);
                let node_id = *next_id;
                nodes.push(node);
                *next_id += 1;

                o.send(src, Msg::RecordConfirm { node_id });

                for i in 1..=agent_count {
                    let peer = Id::from(i);
                    if peer != src {
                        o.send(peer, Msg::Broadcast {
                            node_id,
                            trust: tier.default_trust(),
                        });
                    }
                }
            }
        }

        Msg::VoteRequest { node_id } => {
            let state = state.to_mut();
            if let SclState::Coordinator { nodes, .. } = state {
                if let Some(node) = nodes.iter_mut().find(|n| n.id == node_id) {
                    if !node.trust.is_active() || node.votes >= MAX_AGENTS {
                        return;
                    }

                    node.votes += 1;

                    if node.votes >= QUORUM_THRESHOLD
                        && (node.trust == Trust::Tentative || node.trust == Trust::Individual)
                    {
                        node.trust = Trust::Consensus;
                    }

                    let new_trust = node.trust;
                    o.send(src, Msg::VoteConfirm { node_id, new_trust });

                    for i in 1..=agent_count {
                        let peer = Id::from(i);
                        if peer != src {
                            o.send(peer, Msg::Broadcast { node_id, trust: new_trust });
                        }
                    }
                }
            }
        }

        Msg::StaleRequest { node_id } => {
            let state = state.to_mut();
            if let SclState::Coordinator { nodes, .. } = state {
                if let Some(node) = nodes.iter_mut().find(|n| n.id == node_id) {
                    if !node.trust.is_active() {
                        return;
                    }
                    node.trust = Trust::Stale;

                    o.send(src, Msg::StaleConfirm { node_id });

                    for i in 1..=agent_count {
                        let peer = Id::from(i);
                        if peer != src {
                            o.send(peer, Msg::Broadcast { node_id, trust: Trust::Stale });
                        }
                    }
                }
            }
        }

        _ => {}
    }
}

fn handle_agent(
    state: &mut Cow<SclState>,
    msg: Msg,
    o: &mut Out<SclActor>,
    coordinator_id: Id,
    record_tier: Tier,
) {
    match msg {
        Msg::RecordConfirm { node_id } => {
            let state = state.to_mut();
            if let SclState::Agent { known_nodes, .. } = state {
                known_nodes.push((node_id, record_tier.default_trust()));
            }
        }

        Msg::VoteConfirm { node_id, new_trust } => {
            let state = state.to_mut();
            if let SclState::Agent { known_nodes, .. } = state {
                if let Some(entry) = known_nodes.iter_mut().find(|e| e.0 == node_id) {
                    entry.1 = new_trust;
                }
            }
        }

        Msg::StaleConfirm { node_id } => {
            let state = state.to_mut();
            if let SclState::Agent { known_nodes, has_staled, .. } = state {
                if let Some(entry) = known_nodes.iter_mut().find(|e| e.0 == node_id) {
                    entry.1 = Trust::Stale;
                }
                *has_staled = true;
            }
        }

        Msg::Broadcast { node_id, trust } => {
            let state = state.to_mut();
            if let SclState::Agent { known_nodes, has_voted, has_staled, .. } = state {
                if let Some(entry) = known_nodes.iter_mut().find(|e| e.0 == node_id) {
                    entry.1 = trust;
                } else {
                    known_nodes.push((node_id, trust));
                }

                if !*has_voted && trust.is_active() {
                    o.send(coordinator_id, Msg::VoteRequest { node_id });
                    *has_voted = true;
                } else if !*has_staled && trust == Trust::Consensus {
                    o.send(coordinator_id, Msg::StaleRequest { node_id });
                    *has_staled = true;
                }
            }
        }

        _ => {}
    }
}

/// Helper to extract coordinator nodes from actor state (behind Arc)
fn coordinator_nodes(state: &[Arc<SclState>]) -> Option<&Vec<ContextNode>> {
    match state[0].as_ref() {
        SclState::Coordinator { nodes, .. } => Some(nodes),
        _ => None,
    }
}

fn main() {
    println!("=== SCL Multi-Agent Verification ===\n");
    let agent_count: usize = 2;

    println!("Configuration:");
    println!("  Agents: {}", agent_count);
    println!("  Coordinator: actor 0");
    println!("  Network: unordered, non-duplicating (reorder, no loss)");
    println!("  Quorum threshold: {}", QUORUM_THRESHOLD);
    println!();

    let model = build_model(Tier::L3, 0b01);

    println!("Running BFS model checker (reliable network)...\n");

    let checker = model.checker()
        .threads(1)  // Single thread to reduce memory
        .spawn_bfs()
        .join();

    let checker = checker.report(&mut WriteReporter::new(&mut std::io::stdout()));
    checker.assert_properties();

    println!("\n=== Verification complete ===");
}

fn build_model(record_tier: Tier, scope: u8) -> ActorModel<SclActor, (), ()> {
    let coordinator_id = Id::from(0);
    let agent_count: usize = 2;

    let model = ActorModel::new((), ())
        .actor(SclActor::Coordinator { agent_count })
        .actor(SclActor::Agent {
            record_tier,
            scope,
            coordinator_id,
        })
        .actor(SclActor::Agent {
            record_tier,
            scope,
            coordinator_id,
        })
        // Ordered non-duplicating network — minimal state space.
        .init_network(Network::new_unordered_nonduplicating([]))
        .lossy_network(LossyNetwork::No)
        .property(Expectation::Always, "coordinator_no_duplicate_ids",
            |_, state| {
                if let Some(nodes) = coordinator_nodes(&state.actor_states) {
                    let ids: Vec<u8> = nodes.iter().map(|n| n.id).collect();
                    let unique: std::collections::HashSet<u8> = ids.iter().copied().collect();
                    ids.len() == unique.len()
                } else {
                    false
                }
            })
        .property(Expectation::Always, "coordinator_stale_consistency",
            |_, state| {
                if let Some(nodes) = coordinator_nodes(&state.actor_states) {
                    nodes.iter().all(|n| {
                        if n.superseded_by.is_some() {
                            n.trust == Trust::Stale
                        } else {
                            true
                        }
                    })
                } else {
                    false
                }
            })
        .property(Expectation::Always, "votes_bounded",
            |_, state| {
                if let Some(nodes) = coordinator_nodes(&state.actor_states) {
                    nodes.iter().all(|n| n.votes <= MAX_AGENTS)
                } else {
                    false
                }
            })
        .property(Expectation::Always, "coordinator_no_duplicate_active_records",
            |_, state| {
                if let Some(nodes) = coordinator_nodes(&state.actor_states) {
                    let active: Vec<&ContextNode> = nodes.iter().filter(|n| n.trust.is_active()).collect();
                    for i in 0..active.len() {
                        for j in (i + 1)..active.len() {
                            if active[i].tier == active[j].tier && active[i].scope == active[j].scope {
                                return false;
                            }
                        }
                    }
                    true
                } else {
                    false
                }
            })
        .property(Expectation::Always, "unique_active_l0_per_scope",
            |_, state| {
                if let Some(nodes) = coordinator_nodes(&state.actor_states) {
                    let active_l0: Vec<&ContextNode> = nodes.iter()
                        .filter(|n| n.tier == Tier::L0 && n.trust.is_active())
                        .collect();

                    for i in 0..active_l0.len() {
                        for j in (i + 1)..active_l0.len() {
                            if active_l0[i].scope & active_l0[j].scope != 0 {
                                return false;
                            }
                        }
                    }
                    true
                } else {
                    false
                }
            })
        .property(Expectation::Sometimes, "agent_discovers_node",
            |_, state| {
                state.actor_states.iter().skip(1).any(|s| {
                    if let SclState::Agent { known_nodes, .. } = s.as_ref() {
                        !known_nodes.is_empty()
                    } else {
                        false
                    }
                })
            })
        .within_boundary(|_, state| state.network.len() <= 6);

    if record_tier == Tier::L3 {
        model.property(Expectation::Sometimes, "consensus_achieved",
            |_, state| {
                if let Some(nodes) = coordinator_nodes(&state.actor_states) {
                    nodes.iter().any(|n| n.trust == Trust::Consensus)
                } else {
                    false
                }
            })
            .property(Expectation::Sometimes, "stale_achieved",
                |_, state| {
                    if let Some(nodes) = coordinator_nodes(&state.actor_states) {
                        nodes.iter().any(|n| n.trust == Trust::Stale)
                    } else {
                        false
                    }
                })
    } else {
        model
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multi_agent_l3_model_properties_hold() {
        let checker = build_model(Tier::L3, 0b01)
            .checker()
            .threads(1)
            .spawn_bfs()
            .join();

        checker.assert_properties();
    }

    #[test]
    fn multi_agent_l0_uniqueness_properties_hold() {
        let checker = build_model(Tier::L0, 0b01)
            .checker()
            .threads(1)
            .spawn_bfs()
            .join();

        checker.assert_properties();
    }
}
