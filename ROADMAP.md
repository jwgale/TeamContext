# Shared Context Layer Roadmap

*Drafted March 28, 2026*
*Purpose: convert the current assessment of SCL into a durable, implementation-oriented roadmap*

---

## 1. Executive Summary

The Shared Context Layer is not a note-taking layer, a prompt-file manager, or a generic vector-memory server. Its intended destination is a shared coordination substrate for teams building with AI coding agents. The system should help organizations capture important knowledge as a byproduct of work, distribute the right context at the right time, preserve provenance and trust, manage contradiction and staleness, and provide a durable platform that future agent harnesses can connect to.

The current repository is best understood as a robust single-node prototype moving toward an operational team pilot. That is a strong position. The core thesis is coherent. The research record supports the direction. The implementation already contains several of the right primitives:

- MCP distribution layer
- typed shared-context records
- tiered abstraction (`L0` to `L3`)
- trust levels and staleness handling
- semantic retrieval
- conflict detection
- REST and CLI surfaces
- git-hook capture
- verification experiments using Stateright

However, the system is still early relative to the full vision documented in the research materials. It is not yet the final memory substrate for a multi-user enterprise agent environment. It is a proving ground for the hard questions:

- what should be captured
- how context should be ranked and scoped
- what makes shared memory trustworthy
- how teams converge on shared understanding
- what governance and consistency semantics are actually required

This roadmap is designed to preserve that larger vision while forcing iterative progress. The correct strategy is not to build all of the long-term architecture immediately. The correct strategy is to work backward from the end state while making each stage independently useful, measurable, and operationally stable.

---

## 2. End State

### 2.1 Product Definition

The ideal end state is a production-grade Shared Context Layer that functions as a team and enterprise memory substrate for agent-enabled engineering workflows.

In that end state, SCL does the following well:

1. Captures durable engineering knowledge as a side effect of normal work.
2. Distinguishes foundational architecture from temporary observations.
3. Persists decisions, rationale, provenance, and trust state over time.
4. Serves relevant context to the correct user, agent, and workflow.
5. Surfaces contradictions, staleness, duplication, and uncertainty early.
6. Supports multiple humans and multiple agents concurrently without degrading into noise.
7. Enforces governance constraints such as access, auditability, retention, and visibility policies.
8. Exposes a stable interface for agent harnesses, coding tools, dashboards, and automation systems.

### 2.2 End-State Characteristics

The end-state SCL should have these characteristics:

- Multi-user, not just multi-session.
- Team-aware and eventually org-aware, not single-project only.
- Durable and governed, not ephemeral or best-effort only.
- Retrieval-aware but capture-first.
- Able to carry trust and lifecycle state for each knowledge artifact.
- Useful for both humans and agents.
- Operationally boring to run.
- Explicit about uncertainty, staleness, and provenance.
- Able to coexist with future recursive reasoning / raw-corpus exploration systems.

### 2.3 End-State Architecture

The likely strongest long-term architecture has five layers:

#### Capture Layer

This layer ingests knowledge from natural engineering workflows:

- git commits
- pull requests
- review comments
- planning artifacts
- specs and ADRs
- session-end summaries
- dashboards and manual observations
- future harness outputs

Its purpose is to minimize contribution friction and maximize useful signal.

#### Knowledge Engine

This is the core of SCL:

- typed nodes and edges
- scope system
- trust and staleness model
- provenance
- semantic and lexical retrieval
- conflict detection
- node lifecycle state
- eventually stronger operation or merge semantics

This layer is where memory becomes governed shared knowledge rather than a blob store.

#### Distribution Layer

This is how external systems consume and contribute context:

- MCP server
- REST API
- CLI
- dashboard
- future harness SDKs or adapters

This layer should remain stable even as internal engine details evolve.

#### Governance Layer

This layer enables enterprise use:

- user and agent identity
- access policy
- namespace boundaries
- audit trails
- retention and deletion policy
- restricted context projections

This is central to the long-term thesis and a major differentiator from commodity memory tools.

#### Reasoning Layer Beside SCL

SCL is not a replacement for large-corpus reasoning. The long-term system should sit beside a recursive or RLM-style environment exploration layer.

- RLM-style systems answer: "How does the agent reason over huge raw code and document state?"
- SCL answers: "How does the team remember what mattered from that reasoning?"

The best long-term outcome is a combined system where recursive raw reasoning produces durable conclusions that are promoted into SCL only when they are worth preserving.

---

## 3. Current Position

### 3.1 What Exists Today

The current codebase already demonstrates important architectural instincts:

- local-first operation
- MCP-first distribution
- typed context model
- useful trust and tier abstractions
- conflict detection and resolution primitives
- active work visibility
- voting-signal instrumentation
- git-hook based auto-capture
- a simple dashboard and CLI for humans
- a willingness to model-check distributed concerns rather than hand-wave them

### 3.2 What Stage The Project Is In

SCL is currently between:

- **Stage 2: Robust Single-Node Prototype**
- **Stage 3: Operational Team Pilot**

This matters because it changes the priority stack.

At this point, the highest-value work is not "add the most advanced future architecture immediately." The highest-value work is:

- make the prototype reliable
- improve memory quality
- reduce capture noise
- validate usefulness in real workflows
- get instrumentation and curation right

### 3.3 Why This Matters

Most systems in this space fail before they fail technically.

They fail because:

- the memory becomes noisy
- the capture flow is too manual
- users stop trusting retrieval
- stale context accumulates
- no one can explain why a result was shown
- governance comes too late
- the system becomes more work than value

The current roadmap is designed to prevent that failure mode.

---

## 4. Working Backward From The End State

The correct way to think about SCL is as a sequence of increasingly serious commitments.

Each stage must:

- produce learning
- reduce uncertainty
- preserve optionality
- avoid premature over-engineering
- improve the odds that a future stage is worth building

The following stages are ordered from farthest future to nearest execution.

---

## 5. Stage 6: Organizational Memory Platform

### 5.1 Definition

This is the furthest target state. SCL is no longer a prototype or a pilot tool. It is a durable platform for engineering organizations using agents across projects, repos, and teams.

### 5.2 Capabilities Required

- org-level, project-level, and team-level namespaces
- user and agent authentication
- role-based and policy-based access control
- auditability suitable for enterprise requirements
- retention and deletion controls
- stable integration interfaces for harnesses and internal tools
- mature lifecycle management of context
- support for multiple simultaneous writer populations
- measurable operational quality

### 5.3 What Success Looks Like

An engineering organization should be able to ask:

- what does the team already know about this domain
- which context is still trusted
- which decisions are disputed
- which constraints apply to this repo or service
- which agent learned something relevant last week
- why a given context item was surfaced

and receive answers that are reliable enough to influence engineering work.

### 5.4 Dependencies

This stage depends on successful completion of all earlier stages. It should not be treated as a near-term implementation milestone.

---

## 6. Stage 5: Multi-User Agent Coordination System

### 6.1 Definition

This is the first stage where SCL is clearly useful to multiple humans and multiple agents in recurring real workflows.

### 6.2 Capabilities Required

- several active users
- repeated daily or weekly use
- useful context initialization
- low-noise active-work and decision visibility
- understandable conflict surfacing
- enough trust semantics that users believe the memory

### 6.3 Success Criteria

This stage is reached when the system measurably reduces repeated rediscovery and duplicate explanation across real team work.

Signals of success:

- new sessions start faster because relevant context is inherited
- duplicate investigations drop
- active work is visible enough to avoid collisions
- users consult SCL before asking teammates redundant questions
- the team actively notices when SCL is wrong and corrects it

### 6.4 Major Unknowns To Resolve

- what level of automation is acceptable for capture
- how much trust can be inferred from implicit views
- how much curation must remain human-led
- what memory granularity best balances utility and noise

---

## 7. Stage 4: Trustworthy Shared Memory

### 7.1 Definition

This is the stage where SCL stops being "stored context" and becomes a governed shared knowledge system.

### 7.2 Capabilities Required

- explicit node lifecycle
- promotion and demotion rules
- stale and expiry policies by tier or kind
- clearer evidence and provenance models
- operator-facing cleanup and review workflows
- explainable retrieval

### 7.3 Why This Stage Matters

Shared memory is only useful if teams trust it. A low-trust system with noisy output causes users to ignore it. Once ignored, it stops accumulating good data and enters a death spiral.

### 7.4 Core Deliverables

- canonical node lifecycle state machine
- trust transition rules
- duplicate and junk suppression
- review queue for low-trust or conflicting items
- retrieval explanations
- memory hygiene and pruning tools

---

## 8. Stage 3: Operational Team Pilot

### 8.1 Definition

This is the first serious proving ground. One team, several users, real work, repeated exposure, operational constraints.

### 8.2 Scope

Recommended pilot shape:

- 3 to 8 users
- 2 or more active repos
- 1 or 2 repeated engineering workflows
- a defined pilot period of multiple weeks

### 8.3 Capabilities Required

- stable service operations
- clear onboarding
- usable CLI and dashboard
- clean logs and telemetry
- enough retrieval quality to justify continued usage
- enough capture quality that the data improves instead of decays

### 8.4 Success Metrics

Metrics should include both hard and soft signals.

Hard signals:

- query latency
- capture volume by source
- conflict volume
- stale rate
- embedding failure rate
- context-init usage
- result clickthrough or usage frequency if later instrumented

Soft signals:

- perceived usefulness of `context_init`
- perceived usefulness of `context_status`
- number of times a context item prevented redundant work
- number of times an SCL artifact changed implementation choices

### 8.5 Risks

- too much noisy capture
- users stop consulting the system
- trust model is too vague
- data gets polluted with test or junk records
- operators cannot tell when the system is degrading

---

## 9. Stage 2: Robust Single-Node Prototype

### 9.1 Definition

This is the current operating stage of the repository: a single-node system with enough features to explore the design space and support early adoption.

### 9.2 What Is Already True

- one MCP server
- one SurrealDB instance
- one embedding backend
- one set of engine rules
- basic capture, retrieval, trust, and conflict primitives
- enough operational surfaces to exercise the system from multiple angles

### 9.3 What Still Needs To Be True

To fully earn this stage, the prototype needs:

- stronger test coverage
- better operational checks
- cleaner telemetry
- less retrieval ambiguity
- explicit admin and cleanup paths
- better defaults for degraded operation
- consistent data hygiene

---

## 10. Stage 1: Research Vehicle

### 10.1 Definition

This stage is where the problem is clarified, the abstractions are chosen, and the initial implementation serves as a learning apparatus rather than a finished product.

### 10.2 Assessment

This stage succeeded. The research record shows:

- a real problem framing
- a useful distinction between raw reasoning and durable memory
- strong instincts around capture over retrieval
- a productive use of distributed systems thinking
- a willingness to formalize concurrency concerns early

The project should now carry that insight forward without freezing itself into purely theoretical architecture.

---

## 11. Strategic Priorities From This Point Forward

The next priorities should be ranked based on leverage, not novelty.

### Priority 1: Testing And Invariants

#### Why

The engine now contains enough behavioral complexity that regressions will directly corrupt learning. Without tests, every new experiment risks invalidating earlier lessons.

#### Immediate Work

- Add tests for `recordContext`.
- Add tests for `queryContext`.
- Add tests for stale filtering in status views.
- Add tests for `resolveConflict`.
- Add tests for scoped signals.
- Add tests for degraded query mode when embeddings fail.
- Add smoke tests for REST endpoints.

#### Exit Criteria

- critical engine paths are covered by repeatable automated tests
- the audited bugs fixed on March 28, 2026 remain locked down by regression tests

### Priority 2: Telemetry And Operational Visibility

#### Why

This project is an experiment-heavy system. Clean instrumentation is required to know whether changes help or hurt.

#### Immediate Work

- replace ad hoc logs with structured logs
- add counters for key events
- add latency measurements
- add failure categories
- add startup config validation
- add a `doctor` or `self-check` command

#### Exit Criteria

- operators can tell whether the system is healthy without reading code
- noisy false signals are eliminated

### Priority 3: Memory Quality Controls

#### Why

Bad memory is worse than missing memory. Once users distrust the system, adoption decays.

#### Immediate Work

- improve summaries
- add duplicate suppression or merge suggestion logic
- define stale and TTL policy by kind or tier
- add cleanup tools
- add a review queue for low-trust or conflicting items

#### Exit Criteria

- users can distinguish trusted durable context from experimental or noisy context
- retrieval quality improves over time rather than degrading

### Priority 4: Capture Improvements

#### Why

The research is clear: contribution must be a side effect of work.

#### Immediate Work

- improve git-hook classification
- ingest richer PR and review context
- support spec / ADR / plan file watchers
- add session-end summarization with explicit review
- reduce capture of low-value events

#### Exit Criteria

- context quality improves without requiring manual documentation effort

### Priority 5: Real Team Pilot

#### Why

Actual usage is the only honest test of the design.

#### Immediate Work

- pick a small set of users and workflows
- instrument pilot-specific metrics
- run weekly review of false positives, missed context, stale memory, and trust issues

#### Exit Criteria

- pilot users continue using SCL because it helps, not because it is interesting

### Priority 6: Trust Lifecycle Formalization

#### Why

Trust cannot remain a loose intuition if SCL is to become governed team memory.

#### Immediate Work

- define promotion criteria
- define demotion criteria
- define endorsement semantics
- record rationale for trust changes
- expose "why is this trust level what it is"

#### Exit Criteria

- trust transitions are understandable and reviewable

### Priority 7: Identity And Governance Hardening

#### Why

This is necessary for enterprise alignment but should not be rushed into the prototype without pilot evidence.

#### Immediate Work

- namespace model
- authenticated users and agents
- role or policy framework
- read/write restrictions
- retention controls

#### Exit Criteria

- system can support sensitive context boundaries without relying on social convention

### Priority 8: Distributed / Replicated Semantics

#### Why

This is intellectually central but should follow product proof, not precede it.

#### Immediate Work

- decide whether central-service-plus-op-log is enough for the medium term
- expand Stateright modeling to cover richer failure modes
- model reconciliation and ordering scenarios
- only then evaluate full replication or Merkle-CRDT migration

#### Exit Criteria

- the team knows which distributed guarantees are actually needed and which are theoretical overreach

---

## 12. Detailed Phase Plan

The roadmap is best executed as a set of phases. Each phase has:

- intent
- work items
- outputs
- exit criteria
- anti-goals

---

## 13. Phase 1: Stabilize The Prototype

### 13.1 Intent

Make the current implementation reliable enough that future learning is not contaminated by preventable operational failures.

### 13.2 Work Items

- Add automated tests for core engine logic.
- Add regression tests for:
  - conflict resolution ordering
  - degraded query behavior
  - scoped voting signals
  - stale filtering
  - DB reconnect logic
- Add service smoke tests.
- Add startup config validation.
- Add structured logging.
- Add metrics for:
  - query count
  - record count
  - conflict count
  - stale count
  - embedding failure count
  - DB reconnect count
  - query latency
  - init usage count
- Add admin commands for:
  - health check
  - data sanity check
  - cleanup or prune preview
- Define what test/demo data should be marked, segregated, or removed.

### 13.3 Outputs

- test suite
- ops command(s)
- clean logs
- measurable system health

### 13.4 Exit Criteria

- service is easy to operate
- critical regressions are automatically caught
- logs no longer require source-code interpretation to diagnose problems

### 13.5 Anti-Goals

- do not add major new product surface area here
- do not redesign the data model yet

---

## 14. Phase 2: Raise Memory Quality

### 14.1 Intent

Improve the quality of stored context so retrieval becomes increasingly trustworthy.

### 14.2 Work Items

- improve summary generation
- add lexical plus semantic ranking explanation
- identify and suppress low-value duplicate records
- introduce review states or low-confidence queues
- improve scope normalization and extraction
- define TTL or expiry defaults by kind and tier
- add explicit pruning tools
- add explanation surfaces:
  - why this was returned
  - why this trust level applies
  - why this item is stale or not stale

### 14.3 Outputs

- higher precision retrieval
- clearer lifecycle
- less junk accumulation

### 14.4 Exit Criteria

- users report more trust in returned context
- operators can identify and clean low-value memory faster

### 14.5 Anti-Goals

- do not build enterprise access control yet
- do not assume implicit endorsements are already strong enough to automate everything

---

## 15. Phase 3: Formalize Trust And Context Lifecycle

### 15.1 Intent

Move from "metadata attached to records" toward an explicit knowledge-governance model.

### 15.2 Work Items

- define node lifecycle states
- define trust transition semantics
- define endorsement semantics
- define what events make a record stale
- define supersedence expectations
- add rationale storage for trust changes
- add a view showing trust history over time
- decide what can be automated and what must remain human-reviewed

### 15.3 Outputs

- documented lifecycle model
- codified trust model
- auditable trust transitions

### 15.4 Exit Criteria

- any engineer can explain the meaning of each trust state and how a node got there

### 15.5 Anti-Goals

- do not overfit the trust model to a tiny sample of current users

---

## 16. Phase 4: Embed Capture In Normal Workflow

### 16.1 Intent

Make contribution close to frictionless while preserving quality.

### 16.2 Work Items

- improve git-hook heuristics
- capture PR descriptions and review threads
- add spec / plan / ADR ingestion
- add optional file watchers
- add session-end summarization with confirmation or review
- add source-specific capture labeling
- reduce accidental low-signal capture

### 16.3 Outputs

- stronger context inflow
- lower manual maintenance burden
- richer provenance

### 16.4 Exit Criteria

- most useful context enters the system through ordinary work rather than explicit manual entry

### 16.5 Anti-Goals

- do not indiscriminately ingest everything; capture quality matters more than coverage

---

## 17. Phase 5: Run A Measured Team Pilot

### 17.1 Intent

Validate whether SCL creates real team leverage.

### 17.2 Work Items

- choose pilot team and repos
- define success metrics
- run onboarding
- review weekly:
  - false positives
  - stale memory incidents
  - repeated rediscovery
  - missing context failures
  - context quality complaints
- log pilot learnings into SCL itself

### 17.3 Outputs

- pilot report
- prioritized backlog informed by real use
- evidence of usefulness or evidence of failure modes

### 17.4 Exit Criteria

- the team can articulate concrete value created by SCL

### 17.5 Anti-Goals

- do not treat pilot usage as proof of enterprise readiness

---

## 18. Phase 6: Add Identity, Access, And Governance

### 18.1 Intent

Make the system compatible with enterprise realities and the long-term governance thesis.

### 18.2 Work Items

- add namespace hierarchy
- add authenticated user and agent identities
- add role or policy models
- add read projections by access level
- add write restrictions
- add retention and deletion controls
- add more complete audit reporting

### 18.3 Outputs

- governance framework
- clearer differentiation versus lightweight memory tools

### 18.4 Exit Criteria

- sensitive or restricted context can be stored and served safely according to policy

### 18.5 Anti-Goals

- do not add enterprise controls that no pilot user needs yet unless they are required to protect future architecture

---

## 19. Phase 7: Strengthen Distributed Systems Semantics

### 19.1 Intent

Revisit the deeper distributed architecture once user value and governance justify it.

### 19.2 Work Items

- determine if full replication is necessary
- model append-only op log semantics
- extend Stateright scenarios
- study partition and replay behavior
- explore Merkle-CRDT or stronger DAG semantics only when central-service limits become concrete

### 19.3 Outputs

- a justified distributed architecture, not a speculative one

### 19.4 Exit Criteria

- the team has evidence for what consistency guarantees are needed in practice

### 19.5 Anti-Goals

- do not rebuild the engine in pursuit of theoretical elegance before product pressure demands it

---

## 20. Recommended Immediate Next Steps

The most valuable next sequence is:

1. Build a real automated test suite around the engine.
2. Add structured logging and metrics.
3. Add an operator-facing self-check or doctor command.
4. Improve memory hygiene and cleanup paths.
5. Improve capture classification and source handling.
6. Run a small team pilot.

This sequence protects the project from premature complexity while directly increasing the learning rate.

---

## 21. Near-Term Build List

The following items are especially high leverage over the next several iterations:

- `engine` regression tests
- REST smoke tests
- MCP smoke tests if practical
- log formatting and metrics emission
- `ctx doctor`
- stale-data cleanup and tagging tools
- better summaries
- better duplicate suppression
- capture-source improvements
- trust-transition rationale storage
- retrieval explanation support
- pilot instrumentation

---

## 22. Longitudinal Risks

### 22.1 Capture Risk

If capture remains too manual or too noisy, the system will not compound useful knowledge.

### 22.2 Trust Risk

If trust levels are not credible, users will stop consulting the system.

### 22.3 Staleness Risk

If context is not aged, superseded, or reviewed properly, retrieval quality will decay over time.

### 22.4 Complexity Risk

If distributed semantics, governance, or advanced architecture are overbuilt before product proof, progress will slow dramatically.

### 22.5 Adoption Risk

If the system does not provide immediate user value, the quality of incoming memory will remain too low to ever become useful.

---

## 23. Guiding Principles For All Future Work

Every future change should be judged against these principles:

1. Capture should happen as a byproduct of real work.
2. Memory quality matters more than raw memory volume.
3. Trust, provenance, and staleness are core product behavior.
4. Operational clarity matters because experimentation requires clean evidence.
5. Product proof comes before distributed architectural ambition.
6. Governance should be built deliberately, not bolted on at the end.
7. The system should remain useful to humans, not just agents.
8. SCL should complement large-scale reasoning systems, not attempt to replace them.
9. Agent-to-agent coordination value is the primary product test; dashboards, telemetry, and operator surfaces are support tooling only.

---

## 24. Final Assessment

The current Shared Context Layer project is directionally strong.

The research foundation is coherent.
The problem is real.
The implementation already reflects several of the correct ideas.
The long-term thesis is meaningfully differentiated from generic memory products.

The most important thing now is disciplined iteration:

- make the current system trustworthy
- improve signal quality
- prove value with real users
- only then climb into deeper governance and distributed architecture

That path preserves the ambition of the project while keeping execution grounded in evidence.

---

## 25. Status Of This Document

This roadmap should be treated as a live strategic artifact.

It should be revised when:

- pilot learnings change the priority order
- trust semantics are formalized
- identity and governance requirements become concrete
- distributed needs become evidence-backed rather than speculative
- future harness integration changes the architecture

Until then, this document is the current best longitudinal plan for moving SCL from promising prototype to genuine shared coordination infrastructure for agent-enabled engineering teams.
