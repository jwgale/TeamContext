# Phase 7 Verification

This crate is the tight Phase 7 verification surface for SCL.

Its purpose is not to model a future distributed platform in the abstract. It exists
to verify the minimum semantics that matter for agent collaboration:

- durable shared memory should not contradict itself trivially
- trust promotion should respect quorum rules
- stale and supersede transitions should be monotonic
- overlapping active `L0` context should collapse to a single active winner
- concurrent agent traffic should still converge on a coherent coordinator view

## Current Models

### `node_lifecycle`

Single-node state machine coverage for:

- record
- vote and consensus promotion
- supersede
- stale
- unique active `L0` scope ownership

Run it directly with:

```bash
cargo run --bin node_lifecycle
```

### `multi_agent`

Concurrent actor-model coverage for:

- two agents recording through a coordinator
- broadcasts and vote propagation
- bounded reliable network reordering
- coordinator-side `L0` uniqueness semantics

Run it directly with:

```bash
cargo run --bin multi_agent
```

### `governance_boundary`

Minimal namespace/access guardrail coverage for:

- blocking confidential writes in `default`
- namespace-scoped read projection
- access-max projection filtering

Run it directly with:

```bash
cargo run --bin governance_boundary
```

### `visibility_projection`

Read-path coverage for `context_init`-style projection rules:

- namespace filtering
- access-max filtering
- excluding raw `git_commit` trace entries
- excluding the requesting agent's own `L2` active work

Run it directly with:

```bash
cargo run --bin visibility_projection
```

## Tests

`cargo test` now executes model-property checks instead of only compiling the crate.

Use:

```bash
cargo test
```

## What This Does Not Prove

This phase is intentionally narrow. It does not yet prove:

- replication across multiple servers
- partition tolerance
- eventual merge semantics across disconnected stores
- enterprise identity or access-policy correctness

Those belong later. The current goal is to verify the core shared-memory semantics that
most directly affect agent coordination quality.
