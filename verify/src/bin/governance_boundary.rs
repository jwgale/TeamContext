//! Governance Boundary Model — verifies namespace/access isolation stays within
//! the minimal guardrails that matter for shared memory.

use scl_verify::*;
use stateright::{Checker, Model};

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct GovernanceState {
    nodes: Vec<ContextNode>,
    next_id: u8,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Action {
    Record {
        agent: u8,
        tier: Tier,
        scope: u8,
        namespace: Namespace,
        access: Access,
    },
}

struct GovernanceModel;

impl Model for GovernanceModel {
    type State = GovernanceState;
    type Action = Action;

    fn init_states(&self) -> Vec<Self::State> {
        vec![GovernanceState { nodes: Vec::new(), next_id: 0 }]
    }

    fn actions(&self, state: &Self::State, actions: &mut Vec<Self::Action>) {
        if state.nodes.len() >= MAX_NODES {
            return;
        }

        for agent in 0..MAX_AGENTS {
            for tier in [Tier::L1, Tier::L3] {
                for scope in [0b01, 0b10] {
                    for namespace in [Namespace::Default, Namespace::Team] {
                        for access in [Access::Public, Access::Internal, Access::Confidential] {
                            actions.push(Action::Record {
                                agent,
                                tier,
                                scope,
                                namespace,
                                access,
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
                scope,
                namespace,
                access,
            } => {
                if namespace == Namespace::Default && access.rank() > Access::Internal.rank() {
                    return None;
                }

                let node = ContextNode::new_scoped(state.next_id, tier, scope, agent, namespace, access);
                state.nodes.push(node);
                state.next_id += 1;
            }
        }

        Some(state)
    }

    fn properties(&self) -> Vec<stateright::Property<Self>> {
        vec![
            stateright::Property::always("default_namespace_blocks_sensitive_writes", |_model, state: &GovernanceState| {
                state.nodes.iter().all(|node| {
                    node.namespace != Namespace::Default || node.access.rank() <= Access::Internal.rank()
                })
            }),
            stateright::Property::always("default_internal_projection_is_isolated", |_model, state: &GovernanceState| {
                let projected = project(&state.nodes, Namespace::Default, Access::Internal);
                projected.iter().all(|node| {
                    node.namespace == Namespace::Default && node.access.rank() <= Access::Internal.rank()
                })
            }),
            stateright::Property::always("team_internal_projection_excludes_sensitive", |_model, state: &GovernanceState| {
                let projected = project(&state.nodes, Namespace::Team, Access::Internal);
                projected.iter().all(|node| {
                    node.namespace == Namespace::Team && node.access.rank() <= Access::Internal.rank()
                })
            }),
            stateright::Property::sometimes("team_namespace_can_store_confidential", |_model, state: &GovernanceState| {
                state.nodes.iter().any(|node| {
                    node.namespace == Namespace::Team && node.access == Access::Confidential
                })
            }),
        ]
    }

    fn within_boundary(&self, state: &Self::State) -> bool {
        state.nodes.len() <= MAX_NODES
    }
}

fn project(nodes: &[ContextNode], namespace: Namespace, access_max: Access) -> Vec<ContextNode> {
    nodes.iter()
        .filter(|node| node.namespace == namespace && node.access.rank() <= access_max.rank())
        .cloned()
        .collect()
}

fn build_model() -> GovernanceModel {
    GovernanceModel
}

fn main() {
    println!("=== SCL Governance Boundary Verification ===\n");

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
    fn governance_boundary_properties_hold() {
        let checker = build_model()
            .checker()
            .threads(1)
            .spawn_bfs()
            .join();

        checker.assert_properties();
    }
}
