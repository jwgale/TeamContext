//! Visibility Projection Model — verifies the read-side filtering semantics that
//! matter for agent handoff quality.

use scl_verify::*;
use stateright::{Checker, Model};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum Source {
    Manual,
    GitCommit,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct VisibilityNode {
    id: u8,
    tier: Tier,
    trust: Trust,
    namespace: Namespace,
    access: Access,
    author: u8,
    source: Source,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct VisibilityState {
    nodes: Vec<VisibilityNode>,
    next_id: u8,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Action {
    Record {
        agent: u8,
        tier: Tier,
        namespace: Namespace,
        access: Access,
        source: Source,
    },
}

struct VisibilityModel;

impl Model for VisibilityModel {
    type State = VisibilityState;
    type Action = Action;

    fn init_states(&self) -> Vec<Self::State> {
        vec![VisibilityState { nodes: Vec::new(), next_id: 0 }]
    }

    fn actions(&self, state: &Self::State, actions: &mut Vec<Self::Action>) {
        if state.nodes.len() >= MAX_NODES {
            return;
        }

        for agent in 0..MAX_AGENTS {
            for tier in [Tier::L0, Tier::L1, Tier::L2] {
                for namespace in [Namespace::Default, Namespace::Team] {
                    for access in [Access::Public, Access::Internal, Access::Confidential] {
                        for source in [Source::Manual, Source::GitCommit] {
                            actions.push(Action::Record {
                                agent,
                                tier,
                                namespace,
                                access,
                                source,
                            });
                        }
                    }
                }
            }
        }
    }

    fn next_state(&self, last_state: &Self::State, action: Self::Action) -> Option<Self::State> {
        let mut state = last_state.clone();

        match action {
            Action::Record {
                agent,
                tier,
                namespace,
                access,
                source,
            } => {
                if namespace == Namespace::Default && access.rank() > Access::Internal.rank() {
                    return None;
                }

                state.nodes.push(VisibilityNode {
                    id: state.next_id,
                    tier,
                    trust: tier.default_trust(),
                    namespace,
                    access,
                    author: agent,
                    source,
                });
                state.next_id += 1;
            }
        }

        Some(state)
    }

    fn properties(&self) -> Vec<stateright::Property<Self>> {
        vec![
            stateright::Property::always("init_projection_filters_namespace_and_access", |_model, state: &VisibilityState| {
                let projected = init_projection(&state.nodes, 0, Namespace::Default, Access::Internal);
                projected.iter().all(|node| {
                    node.namespace == Namespace::Default && node.access.rank() <= Access::Internal.rank()
                })
            }),
            stateright::Property::always("init_projection_excludes_git_commit", |_model, state: &VisibilityState| {
                let projected = init_projection(&state.nodes, 0, Namespace::Default, Access::Internal);
                projected.iter().all(|node| node.source != Source::GitCommit)
            }),
            stateright::Property::always("init_projection_excludes_self_active_work", |_model, state: &VisibilityState| {
                let projected = init_projection(&state.nodes, 0, Namespace::Default, Access::Internal);
                projected.iter().all(|node| !(node.tier == Tier::L2 && node.author == 0))
            }),
            stateright::Property::sometimes("init_projection_can_include_peer_active_work", |_model, state: &VisibilityState| {
                let projected = init_projection(&state.nodes, 0, Namespace::Default, Access::Internal);
                projected.iter().any(|node| node.tier == Tier::L2 && node.author != 0)
            }),
            stateright::Property::sometimes("init_projection_can_include_decision_context", |_model, state: &VisibilityState| {
                let projected = init_projection(&state.nodes, 0, Namespace::Default, Access::Internal);
                projected.iter().any(|node| node.tier == Tier::L1)
            }),
        ]
    }

    fn within_boundary(&self, state: &Self::State) -> bool {
        state.nodes.len() <= MAX_NODES
    }
}

fn init_projection(
    nodes: &[VisibilityNode],
    requester: u8,
    namespace: Namespace,
    access_max: Access,
) -> Vec<VisibilityNode> {
    nodes.iter()
        .filter(|node| {
            node.trust.is_active()
                && node.namespace == namespace
                && node.access.rank() <= access_max.rank()
                && node.source != Source::GitCommit
                && !(node.tier == Tier::L2 && node.author == requester)
        })
        .cloned()
        .collect()
}

fn build_model() -> VisibilityModel {
    VisibilityModel
}

fn main() {
    println!("=== SCL Visibility Projection Verification ===\n");

    let checker = build_model()
        .checker()
        .threads(1)
        .spawn_bfs()
        .join();

    checker.assert_properties();

    println!("Verification complete.");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn visibility_projection_properties_hold() {
        let checker = build_model()
            .checker()
            .threads(1)
            .spawn_bfs()
            .join();

        checker.assert_properties();
    }
}
