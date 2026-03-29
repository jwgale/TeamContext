# Core Product Recalibration

*Drafted March 29, 2026*

## Purpose

This note captures a deliberate reprioritization of Shared Context Layer.

SCL should be evaluated first as a shared memory substrate for agent collaboration, not as a dashboard, telemetry, or operator-reporting product.

## Core Product

The core product is the smallest set of capabilities that directly improves agent coding effectiveness:

- a shared write path
- a shared read path
- durable typed memory
- scoped retrieval
- lifecycle updates for stale, supersede, and promote
- workflow-native capture from real software development activity

In concrete terms, this means the following are core:

- `context_record`
- `context_query`
- `context_init`
- `context_update`
- the typed memory model:
  - `kind`
  - `tier`
  - `trust`
  - `scope`
  - `namespace`
  - `access`
- capture from commits, artifacts, reviewed summaries, and session summaries
- conflict, stale, and supersede handling

## Support Tooling

The following are useful only insofar as they keep the core memory substrate trustworthy:

- hygiene
- review queue
- governance audit
- retention summary
- audit reporting
- doctor and metrics
- dashboard telemetry
- pilot-specific reporting

These should not define the product.

## Product Test

Every future feature should be judged first by whether it helps answer one or more of these:

1. Does it help one agent leave better context for another agent?
2. Does it help a later agent retrieve the right context faster?
3. Does it reduce duplicate investigation or contradictory work?
4. Does it improve software quality by preserving important decisions and implementation gotchas?

If the answer is not clearly yes, the feature should be treated as admin tooling, experimental tooling, or removed.

## Dashboard Position

The dashboard is optional human telemetry.

It is not part of the minimal SCL product definition.

The dashboard may remain useful for:

- debugging
- pilot observation
- operator cleanup
- governance inspection

But it should not drive the architecture or the product narrative.

## Implementation Consequence

Future work should optimize for:

- memory quality
- retrieval usefulness
- low-friction capture
- trustworthy lifecycle behavior
- scoped sharing between agents and teams

Future work should avoid optimizing for:

- accumulating overlapping status surfaces
- dashboard breadth for its own sake
- operator telemetry that does not improve the memory substrate
- knobs and controls that do not improve agent coordination
