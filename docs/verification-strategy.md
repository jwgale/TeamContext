# Verification Strategy

SCL should use formal verification where it directly improves agent collaboration quality.

That means:

- use Stateright for the semantics that protect shared memory correctness
- reserve TLA+ for cases where the system grows beyond what code-adjacent models handle cleanly
- do not formalize everything just because it is possible

## Thesis

The point of verification in SCL is not academic completeness.

The point is to protect the collaboration loop:

- one agent records context
- another agent retrieves it later
- shared memory stays scoped, trustworthy, and internally consistent
- concurrent updates do not corrupt handoff quality

If a property does not materially affect that loop, it is not a first-class verification target.

## Why Stateright First

Stateright is the right default verification layer for SCL because it is:

- close to executable Rust models
- well-suited to bounded concurrency and coordination problems
- easier to keep aligned with production semantics than a separate abstract formalism
- practical enough to run in the normal repo loop

For SCL, Stateright is not a compromise. It is the correct first verification tool.

## What Stateright Should Verify

Stateright should cover the collaboration-critical invariants that matter most to shared memory.

### Write-side semantics

- duplicate parallel records converge instead of multiplying equivalent active memory
- stale state is monotonic
- supersede transitions always point at a valid replacement
- active `L0` memory for an overlapping scope remains unique
- promotion requires the expected quorum semantics
- stale and promotion races do not create impossible coordinator state

### Read-side semantics

- `context_init` projections respect namespace boundaries
- `context_init` projections respect access ceilings
- self-authored active work is excluded when appropriate
- raw trace artifacts such as `git_commit` are excluded from default handoff views
- default retrieval favors durable shared memory over low-value trace residue

### Governance semantics

- namespaces do not leak through default read paths
- writes cannot exceed namespace access policy
- default namespace restrictions stay enforced

## What Should Trigger TLA+ Later

TLA+ becomes justified when SCL crosses from bounded coordination verification into system-shape verification that is awkward to express or maintain in code-adjacent models.

That would include cases like:

- true multi-node replication
- partition and delayed-delivery semantics
- log replay and reconciliation behavior across nodes
- merge semantics where several replicas can diverge and later converge
- explicit protocol design for coordination between independent SCL instances

If SCL reaches that point, TLA+ should be used to reason about the protocol and global system behavior, not to replace the Stateright layer.

## Recommended Long-Term Split

Use both, but for different jobs.

### Stateright owns

- routine regression checking
- collaboration-critical invariants
- bounded concurrent actor behavior
- semantics closely tied to production code paths

### TLA+ owns

- protocol-level reasoning
- replication and reconciliation semantics
- partition and failure-model exploration
- higher-level distributed design before implementation hardens

## What Should Not Be Formalized

Do not spend verification effort on things that are better handled with ordinary tests, good heuristics, or product judgment.

Examples:

- ranking quality tweaks
- summary wording heuristics
- dashboard presentation
- pilot reporting surfaces
- generic CRUD plumbing without coordination semantics

Those matter, but they do not justify formal methods by default.

## Current Position

Today, SCL is still in the right verification shape:

- Stateright is proving the important shared-memory invariants
- those invariants map directly to agent collaboration quality
- the system does not yet justify full protocol-level TLA+ work

That means the current strategy should remain:

1. keep strengthening the Stateright models where agent handoff could fail
2. only open a TLA+ track if replication or protocol complexity becomes real
3. refuse speculative formalization that does not protect the core collaboration loop

## Decision Rule

Before adding new formal verification work, ask:

- does this failure mode hurt agent collaboration quality?
- is the property genuinely concurrent, stateful, or protocol-like?
- is it awkward to cover with normal tests alone?
- is Stateright sufficient, or has the problem become protocol-level?

If the answer stops at bounded coordination semantics, use Stateright.

If the answer becomes protocol and distributed-system shape, then TLA+ may be warranted.
