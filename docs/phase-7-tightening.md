# Phase 7 Tightening

Phase 7 is not a license to add speculative distributed-systems complexity.

After the product recalibration, the correct interpretation of Phase 7 is:

- verify the collaboration-critical semantics of SCL
- model the failure modes that would most hurt agent handoff quality
- defer replication and platform-scale architecture until the core invariants are proven useful

## Immediate Goal

Strengthen confidence in the shared-memory substrate that agents actually use:

- `record`
- `query`
- `init`
- `update`
- stale and supersede handling
- trust promotion

## Immediate Invariants

The first wave of Phase 7 should stay focused on invariants that directly affect agent
collaboration:

- consensus should require quorum
- stale state should be monotonic
- superseded nodes should always point at a real replacement
- active `L0` memory for an overlapping scope should be unique
- concurrent agent writes should not create impossible coordinator state
- duplicate parallel records should converge instead of multiplying equivalent active memory
- namespace and access boundaries should not leak through default read/write paths
- stale races should not resurrect memory or break coordinator consistency
- `context_init`-style read projections should stay scoped, filtered, and handoff-oriented

## Anti-Goals

Do not expand this phase into:

- CRDT design for its own sake
- multi-node replication without a product-driven need
- generic distributed-platform architecture
- more telemetry and reporting surfaces

## Exit Condition For This Tight Pass

This Phase 7 slice is successful when:

- the Rust verification models reflect the core production semantics closely enough to catch regressions
- `cargo test` exercises those model properties directly
- the verified invariants clearly map back to agent collaboration quality
- the concurrent model covers duplicate and stale race pressure
- the read-side model covers the default handoff projection used by agents
