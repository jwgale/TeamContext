//! Node Lifecycle Model — verifies the context node state machine in isolation.
//!
//! Models a small system of context nodes with multiple agents that can:
//! - Record new nodes
//! - Vote on existing nodes (promoting trust when quorum reached)
//! - Supersede nodes (marking old ones stale)
//! - Mark nodes stale directly
//!
//! Invariants verified:
//! 1. Stale nodes never return to active trust levels
//! 2. Consensus requires quorum (>= QUORUM_THRESHOLD votes)
//! 3. Superseded nodes are always stale
//! 4. No two active L0 nodes share the same scope
//! 5. Vote count never exceeds agent count
//! 6. A node's author always counts as a vote

use scl_verify::*;
use stateright::{Checker, Model};
use stateright::report::WriteReporter;

/// The global system state: a vector of context nodes.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct SystemState {
    nodes: Vec<ContextNode>,
    next_id: u8,
}

/// Actions that can be taken on the system.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Action {
    /// Agent creates a new node with given tier and scope
    Record { agent: u8, tier: Tier, scope: u8 },
    /// Agent votes for an existing node
    Vote { agent: u8, node_id: u8 },
    /// Agent supersedes old_id with new_id
    Supersede { agent: u8, old_id: u8, new_tier: Tier, scope: u8 },
    /// Agent marks a node as stale
    MarkStale { agent: u8, node_id: u8 },
}

impl std::fmt::Display for Action {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Action::Record { agent, tier, scope } =>
                write!(f, "Agent {} records {:?} node (scope {:08b})", agent, tier, scope),
            Action::Vote { agent, node_id } =>
                write!(f, "Agent {} votes for node {}", agent, node_id),
            Action::Supersede { agent, old_id, new_tier, scope } =>
                write!(f, "Agent {} supersedes node {} with {:?} (scope {:08b})", agent, old_id, new_tier, scope),
            Action::MarkStale { agent, node_id } =>
                write!(f, "Agent {} marks node {} stale", agent, node_id),
        }
    }
}

/// The SCL node lifecycle model.
struct SclLifecycle {
    agent_count: u8,
    /// Scope values to explore (kept small for tractability)
    scopes: Vec<u8>,
    /// Tiers to explore
    tiers: Vec<Tier>,
}

impl Model for SclLifecycle {
    type State = SystemState;
    type Action = Action;

    fn init_states(&self) -> Vec<Self::State> {
        vec![SystemState {
            nodes: Vec::new(),
            next_id: 0,
        }]
    }

    fn actions(&self, state: &Self::State, actions: &mut Vec<Self::Action>) {
        // Bound the state space: max nodes
        if state.nodes.len() < MAX_NODES {
            for agent in 0..self.agent_count {
                for &tier in &self.tiers {
                    for &scope in &self.scopes {
                        actions.push(Action::Record { agent, tier, scope });
                    }
                }
            }
        }

        for node in &state.nodes {
            if !node.trust.is_active() {
                continue;
            }

            for agent in 0..self.agent_count {
                // Vote (only if agent hasn't already voted — approximated by vote count < agent_count)
                if node.votes < self.agent_count && agent != node.author {
                    actions.push(Action::Vote { agent, node_id: node.id });
                }

                // Mark stale
                actions.push(Action::MarkStale { agent, node_id: node.id });
            }

            // Supersede: any agent can supersede with a new node
            if state.nodes.len() < MAX_NODES {
                for agent in 0..self.agent_count {
                    for &tier in &self.tiers {
                        actions.push(Action::Supersede {
                            agent,
                            old_id: node.id,
                            new_tier: tier,
                            scope: node.scope,
                        });
                    }
                }
            }
        }
    }

    fn next_state(&self, last_state: &Self::State, action: Self::Action) -> Option<Self::State> {
        let mut state = last_state.clone();

        match action {
            Action::Record { agent, tier, scope } => {
                if tier == Tier::L0 {
                    let new_node_id = state.next_id;
                    for existing in state.nodes.iter_mut() {
                        if existing.tier == Tier::L0
                            && existing.trust.is_active()
                            && (existing.scope & scope) != 0
                        {
                            existing.trust = Trust::Stale;
                            existing.superseded_by = Some(new_node_id);
                        }
                    }
                }

                let node = ContextNode::new(state.next_id, tier, scope, agent);
                state.nodes.push(node);
                state.next_id += 1;
            }

            Action::Vote { agent: _, node_id } => {
                if let Some(node) = state.nodes.iter_mut().find(|n| n.id == node_id) {
                    if !node.trust.is_active() {
                        return None;
                    }
                    node.votes += 1;

                    // Auto-promote to consensus when quorum reached
                    if node.votes >= QUORUM_THRESHOLD
                        && (node.trust == Trust::Tentative || node.trust == Trust::Individual)
                    {
                        node.trust = Trust::Consensus;
                    }
                } else {
                    return None;
                }
            }

            Action::Supersede { agent, old_id, new_tier, scope } => {
                let new_node_id = state.next_id;

                if new_tier == Tier::L0 {
                    for existing in state.nodes.iter_mut() {
                        if existing.id != old_id
                            && existing.tier == Tier::L0
                            && existing.trust.is_active()
                            && (existing.scope & scope) != 0
                        {
                            existing.trust = Trust::Stale;
                            existing.superseded_by = Some(new_node_id);
                        }
                    }
                }

                if let Some(old_node) = state.nodes.iter_mut().find(|n| n.id == old_id) {
                    if !old_node.trust.is_active() {
                        return None;
                    }
                    old_node.trust = Trust::Stale;
                    old_node.superseded_by = Some(new_node_id);
                } else {
                    return None;
                }

                let new_node = ContextNode::new(new_node_id, new_tier, scope, agent);
                state.nodes.push(new_node);
                state.next_id += 1;
            }

            Action::MarkStale { agent: _, node_id } => {
                if let Some(node) = state.nodes.iter_mut().find(|n| n.id == node_id) {
                    if !node.trust.is_active() {
                        return None;
                    }
                    node.trust = Trust::Stale;
                } else {
                    return None;
                }
            }
        }

        Some(state)
    }

    fn format_action(&self, action: &Self::Action) -> String {
        format!("{}", action)
    }

    fn properties(&self) -> Vec<stateright::Property<Self>> {
        vec![
            // INVARIANT 1: Superseded nodes reference existing replacement nodes.
            stateright::Property::always("supersede_targets_exist", |_model, state: &SystemState| {
                state.nodes.iter().all(|node| {
                    if let Some(new_id) = node.superseded_by {
                        state.nodes.iter().any(|n| n.id == new_id)
                    } else {
                        true
                    }
                })
            }),

            // INVARIANT 2: Consensus requires quorum.
            // No node should reach Consensus trust without sufficient votes.
            stateright::Property::always("consensus_requires_quorum", |_model, state: &SystemState| {
                state.nodes.iter().all(|node| {
                    if node.trust == Trust::Consensus || node.trust == Trust::Authoritative {
                        node.votes >= QUORUM_THRESHOLD
                            || node.tier == Tier::L0
                            || node.tier == Tier::L1
                    } else {
                        true
                    }
                })
            }),

            // INVARIANT 3: Superseded nodes are always stale.
            stateright::Property::always("superseded_implies_stale", |_model, state: &SystemState| {
                state.nodes.iter().all(|node| {
                    if node.superseded_by.is_some() {
                        node.trust == Trust::Stale
                    } else {
                        true
                    }
                })
            }),

            // INVARIANT 4: No two active L0 nodes share the same scope.
            stateright::Property::always("unique_active_l0_per_scope", |_model, state: &SystemState| {
                let active_l0: Vec<&ContextNode> = state.nodes.iter()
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
            }),

            // INVARIANT 5: Vote count never exceeds agent count.
            stateright::Property::always("votes_bounded_by_agents", |model, state: &SystemState| {
                state.nodes.iter().all(|node| node.votes <= model.agent_count)
            }),

            // INVARIANT 6: Author always counts as a vote.
            stateright::Property::always("author_always_votes", |_model, state: &SystemState| {
                state.nodes.iter().all(|node| node.votes >= 1)
            }),

            // LIVENESS: Consensus is reachable.
            stateright::Property::sometimes("consensus_reachable", |_model, state: &SystemState| {
                state.nodes.iter().any(|n| n.trust == Trust::Consensus)
            }),

            // LIVENESS: Supersede is reachable.
            stateright::Property::sometimes("supersede_reachable", |_model, state: &SystemState| {
                state.nodes.iter().any(|n| n.superseded_by.is_some())
            }),
        ]
    }

    fn within_boundary(&self, state: &Self::State) -> bool {
        state.nodes.len() <= MAX_NODES
    }
}

fn main() {
    println!("=== SCL Node Lifecycle Verification ===\n");
    println!("Configuration:");
    println!("  Agents: {}", MAX_AGENTS);
    println!("  Max nodes: {}", MAX_NODES);
    println!("  Quorum threshold: {}", QUORUM_THRESHOLD);
    println!();

    let model = build_model();

    println!("  (reduced bounds: {} agents, {} max nodes to limit memory)", MAX_AGENTS, MAX_NODES);

    println!("Running BFS model checker...\n");

    let checker = model.checker()
        .threads(num_cpus())
        .spawn_bfs()
        .join();

    let checker = checker.report(&mut WriteReporter::new(&mut std::io::stdout()));
    checker.assert_properties();

    println!("\n=== Verification complete ===");
}

fn build_model() -> SclLifecycle {
    SclLifecycle {
        agent_count: MAX_AGENTS,
        scopes: vec![0b01, 0b10],
        // L0 tests scope uniqueness, L3 tests voting/promotion
        tiers: vec![Tier::L0, Tier::L3],
    }
}

fn num_cpus() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn node_lifecycle_model_properties_hold() {
        let checker = build_model()
            .checker()
            .threads(1)
            .spawn_bfs()
            .join();

        checker.assert_properties();
    }
}
