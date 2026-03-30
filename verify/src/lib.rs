//! Shared Context Layer — Formal verification models
//!
//! Defines the core types and state machine for the SCL protocol,
//! used by both the single-node lifecycle model and the multi-agent actor model.

use std::fmt;
use std::hash::Hash;

/// Trust levels, ordered from lowest to highest.
/// The ordering matters for promotion/demotion logic.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[repr(u8)]
pub enum Trust {
    Tentative,
    Individual,
    Consensus,
    Authoritative,
    Stale,
}

impl fmt::Display for Trust {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Trust::Tentative => write!(f, "tentative"),
            Trust::Individual => write!(f, "individual"),
            Trust::Consensus => write!(f, "consensus"),
            Trust::Authoritative => write!(f, "authoritative"),
            Trust::Stale => write!(f, "stale"),
        }
    }
}

impl Trust {
    pub fn promote(self) -> Trust {
        match self {
            Trust::Tentative => Trust::Individual,
            Trust::Individual => Trust::Consensus,
            Trust::Consensus => Trust::Authoritative,
            Trust::Authoritative => Trust::Authoritative,
            Trust::Stale => Trust::Stale, // stale cannot promote
        }
    }

    pub fn demote(self) -> Trust {
        match self {
            Trust::Authoritative => Trust::Consensus,
            Trust::Consensus => Trust::Individual,
            Trust::Individual => Trust::Tentative,
            Trust::Tentative => Trust::Tentative,
            Trust::Stale => Trust::Stale,
        }
    }

    pub fn is_active(self) -> bool {
        self != Trust::Stale
    }
}

/// Classification tier for context nodes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[repr(u8)]
pub enum Tier {
    L0, // Architecture — always loaded, authoritative
    L1, // Decisions/conventions — consensus
    L2, // Active work — individual
    L3, // Insights/gotchas — tentative
}

impl Tier {
    pub fn default_trust(self) -> Trust {
        match self {
            Tier::L0 => Trust::Authoritative,
            Tier::L1 => Trust::Consensus,
            Tier::L2 => Trust::Individual,
            Tier::L3 => Trust::Tentative,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[repr(u8)]
pub enum Namespace {
    Default,
    Team,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[repr(u8)]
pub enum Access {
    Public,
    Internal,
    Confidential,
    Restricted,
}

impl Access {
    pub fn rank(self) -> u8 {
        match self {
            Access::Public => 0,
            Access::Internal => 1,
            Access::Confidential => 2,
            Access::Restricted => 3,
        }
    }
}

/// A context node in the SCL system.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ContextNode {
    pub id: u8,
    pub tier: Tier,
    pub trust: Trust,
    pub scope: u8,         // simplified: scope as a bitmask (up to 8 scopes)
    pub namespace: Namespace,
    pub access: Access,
    pub votes: u8,         // number of agents that have endorsed this node
    pub author: u8,        // agent ID that created this node
    pub superseded_by: Option<u8>, // ID of node that supersedes this one
}

impl ContextNode {
    pub fn new(id: u8, tier: Tier, scope: u8, author: u8) -> Self {
        Self::new_scoped(id, tier, scope, author, Namespace::Default, Access::Internal)
    }

    pub fn new_scoped(
        id: u8,
        tier: Tier,
        scope: u8,
        author: u8,
        namespace: Namespace,
        access: Access,
    ) -> Self {
        ContextNode {
            id,
            tier,
            trust: tier.default_trust(),
            scope,
            namespace,
            access,
            votes: 1, // author implicitly votes for their own node
            author,
            superseded_by: None,
        }
    }
}

/// Quorum size for consensus promotion.
/// With N agents, we need QUORUM_THRESHOLD votes to promote to consensus.
pub const QUORUM_THRESHOLD: u8 = 2;

/// Maximum number of context nodes we model-check (keeps state space bounded).
/// Reduce this if model checking causes OOM.
pub const MAX_NODES: usize = 3;

/// Maximum number of agents in the system.
pub const MAX_AGENTS: u8 = 2;
