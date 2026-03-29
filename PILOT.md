# SCL Pilot Protocol

*Drafted March 29, 2026*
*Purpose: turn Shared Context Layer from a promising prototype into a measurable small-team pilot*

---

## 1. Pilot Goal

The goal of the pilot is not to prove that SCL is enterprise-ready.

The goal is to answer a smaller, much more important question:

> Does SCL create real coordination leverage for a small team building with coding agents?

The pilot should produce evidence about:

- whether shared context actually saves time
- whether the memory stays trustworthy enough to use
- whether operators can keep the system clean without excessive effort
- which capture paths produce useful durable context
- which context types should remain temporary, local, or trace-only

If the pilot does not answer those questions, it is not a successful pilot even if the software feels impressive.

---

## 2. Pilot Scope

Start narrower than feels ambitious.

Recommended shape:

- `3-5` active humans
- `1-2` active repos
- `2-4` weeks of use
- a limited set of recurring workflows
- one identified operator

Recommended repos:

- one repo where agent-assisted coding already happens regularly
- optionally one adjacent repo if cross-repo context is part of the use case

Recommended workflows:

- starting a new agent session on active work
- handing work between multiple sessions or terminals
- preserving decisions and implementation gotchas
- avoiding repeated rediscovery across days
- reviewing whether a piece of context should become shared memory

Do not start with:

- many repos
- many teams
- broad organizational capture
- enterprise access expectations
- “capture everything” behavior

---

## 3. Pilot Roles

### 3.1 Pilot Operator

One person should own pilot hygiene and weekly review.

Responsibilities:

- ensure service health
- review `ctx hygiene`
- review `ctx review-queue`
- review stale-prone cleanup candidates
- review promotable candidates
- log pilot observations into SCL
- track issues and false positives

The operator is not expected to manually curate everything every day. The operator is responsible for maintaining enough quality that the pilot remains trustworthy.

### 3.2 Pilot Participants

Participants are the engineers or agent-heavy users who interact with SCL during normal work.

Responsibilities:

- use `context_init` or the equivalent query flow when starting work
- record durable findings when they matter
- notice when retrieval is wrong, noisy, or stale
- tell the operator when SCL helped or hurt

### 3.3 Optional Observer / Reviewer

If available, one person can periodically review pilot evidence without being the main operator.

Responsibilities:

- sanity-check whether the pilot is producing real value
- challenge optimistic interpretations
- help distinguish “interesting demo” from “real team leverage”

---

## 4. Preconditions

Before starting the pilot, the following should be true:

- service starts reliably
- `doctor` is healthy
- `hygiene` is understandable
- `review-queue` is not full of obvious junk
- likely test/demo data has already been cleaned
- the dashboard is usable enough for a quick state read
- the pilot users know the intended use of the system

Minimum startup validation:

```bash
npm run build
node dist/cli.js doctor
node dist/cli.js hygiene
node dist/cli.js review-queue --limit 10
node dist/cli.js pilot-trends
```

Minimum service checks:

- `http://127.0.0.1:3100/health`
- `http://127.0.0.1:3100/dashboard`
- `http://127.0.0.1:3100/api/doctor`

---

## 5. Success Criteria

The pilot succeeds if, by the end of the pilot period, the team can describe concrete value created by SCL.

Acceptable examples:

- “We avoided duplicate investigation because the prior work was visible.”
- “A new session started faster because the relevant context was already there.”
- “The team retained a decision that otherwise would have been lost.”
- “An agent was less likely to rediscover the same gotcha twice.”
- “The review and cleanup flows were manageable.”

The pilot does not require dramatic productivity claims. It requires believable coordination value.

---

## 6. Failure Criteria

The pilot should be considered failing if one or more of the following happen repeatedly:

- users stop consulting SCL entirely
- retrieved context is frequently noisy or misleading
- operators cannot tell what to clean up or promote
- stale-prone data overwhelms durable context
- users perceive SCL as more maintenance than leverage
- the system is operationally unreliable enough to interrupt normal work

Failure is useful if it is diagnosed clearly. The goal is not to force a positive result.

---

## 7. Pilot Workflows

### 7.1 Session Start Workflow

At the start of meaningful work:

1. run `context_init` in the MCP-enabled session, or use an equivalent scoped query
2. inspect `context_status` or `ctx query` if the work is broad or ambiguous
3. use the returned context as a starting point, not as unquestionable truth

Example:

```bash
node dist/cli.js query "auth retry handling" --scope auth --mode durable --limit 5 --explain
```

### 7.1.1 Weekly operator trend check

At least once per week, the operator should run:

```bash
node dist/cli.js pilot-report
node dist/cli.js pilot-metrics
node dist/cli.js pilot-trends
node dist/cli.js team-pilot-summary
node dist/cli.js pilot-hotspots
node dist/cli.js pilot-cleanup-candidates
node dist/cli.js pilot-operator-digest
node dist/cli.js pilot-signals
node dist/cli.js pilot-retrospective --scope shared-context-layer
```

The point is not to admire the numbers. The point is to answer:

- is evidence creation still happening
- is weekly cadence staying current
- is backlog pressure shrinking or accumulating
- are more participants and scopes becoming active over time

### 7.2 During Work

Capture only things that would plausibly help another session or another day of work.

Good capture examples:

- “Decision: use queue-based retries for auth refresh handling”
- “Gotcha: SurrealDB liveness checks must use RETURN 1, not SELECT 1”
- “Convention: keep review queue items policy-tagged by curation class”
- an ADR, roadmap, or spec ingested through `ctx ingest-artifact`
- a reviewed repo-wide artifact sweep through `ctx ingest-artifacts --apply`
- a PR description ingested through `ctx ingest-pr-description`
- a review-thread conclusion summary ingested through `ctx ingest-review-thread`
- a reviewed session-end summary recorded through `ctx session-summary --record`

Bad capture examples:

- every intermediate thought
- obvious temporary scratch notes
- low-signal commit boilerplate
- duplicate restatements of existing durable context
- generic commits captured automatically with no rationale or decision signal

### 7.3 End Of Work

At the end of a meaningful work chunk:

- capture decisions worth keeping
- leave active work only if it will matter to another session
- do not promote context casually

### 7.4 Operator Review Workflow

At least once per day during the pilot:

```bash
node dist/cli.js doctor
node dist/cli.js hygiene
node dist/cli.js review-queue --limit 15
node dist/cli.js promote-candidates --limit 15
node dist/cli.js cleanup-stale-prone
```

The operator should:

- identify false positives
- stale obviously temporary trace entries when appropriate
- promote high-value individual entries when validated
- log noteworthy pilot observations back into SCL

---

## 8. Weekly Cadence

Run a lightweight weekly review. Keep it short, factual, and evidence-driven.

### 8.1 Weekly Review Questions

- What context helped real work this week?
- What context was retrieved but should not have been?
- Which records should have been durable but never got captured?
- Which sources are too noisy?
- Which promotion or cleanup actions felt obvious versus ambiguous?
- Are users trusting the explanations?

### 8.2 Weekly Operator Checklist

Run:

```bash
node dist/cli.js doctor
node dist/cli.js pilot-report
node dist/cli.js pilot-checklist
node dist/cli.js pilot-history --limit 8
node dist/cli.js pilot-metrics
node dist/cli.js pilot-weekly-report --week week-1
node dist/cli.js hygiene
node dist/cli.js review-queue --limit 20
node dist/cli.js review-queue --policies promotable --actions promote --limit 20
node dist/cli.js cleanup-stale-prone
```

Check:

- health degradation
- review queue growth
- promotable backlog
- stale-prone backlog
- likely test/demo residue
- whether the latest weekly report is fresh, aging, or missing
- whether pilot evidence is accumulating instead of disappearing into the raw log
- whether dashboard overview matches CLI reality
- whether the dashboard checklist agrees with operator judgment
- whether the weekly snapshot is clean enough to reuse as a report draft

Record a short weekly observation into SCL.

Example:

```bash
node dist/cli.js observe "Pilot week 1: roadmap and operator workflows were useful, but raw session capture still needs stricter thresholds."
```

---

## 9. Metrics To Track

Do not overinstrument at pilot start. Track enough to learn.

### 9.1 Hard Metrics

- query usage volume
- review queue size over time
- promotable count over time
- stale-prone count over time
- likely-test count over time
- doctor check failures
- embedding fallback frequency
- conflict count
- number of stale actions
- number of promote actions

### 9.2 Soft Metrics

- perceived usefulness of session-start context
- number of times SCL prevented repeated explanation
- number of times users found a needed prior decision
- number of times users distrusted or ignored the result set
- operator confidence in cleanup and promotion recommendations

### 9.3 What Not To Overclaim

Avoid claims like:

- “20% faster engineering”
- “full team memory solved”
- “enterprise-ready governance”

unless the pilot actually produced evidence for them.

---

## 10. Pilot Data Handling Rules

During the pilot:

- durable decisions should remain retrievable
- promotable items should be reviewed intentionally
- stale-prone items should not be allowed to accumulate without periodic cleanup
- test/demo noise should be removed quickly

Practical rule of thumb:

- if a record is only useful as implementation trace, it should probably become stale eventually
- if a record changes how another engineer or agent should act, it may be durable

---

## 11. Operator Runbook

### 11.1 Daily

```bash
node dist/cli.js doctor
node dist/cli.js hygiene
node dist/cli.js review-queue --limit 10
```

### 11.2 Cleanup Pass

```bash
node dist/cli.js cleanup-stale-prone
node dist/cli.js cleanup-test-data
```

Apply only after quick review.

### 11.3 Promotion Pass

```bash
node dist/cli.js promote-candidates --limit 10
```

If candidates are clearly validated:

```bash
node dist/cli.js promote-candidates --limit 10 --apply
```

### 11.4 Manual Review

For one-off curation:

```bash
node dist/cli.js review <cid> promote --reason "validated during pilot review"
node dist/cli.js review <cid> stale --reason "temporary trace, no longer needed"
```

---

## 12. Logging Pilot Learnings Into SCL

The pilot should improve SCL and also document its own evidence in SCL.

Good examples to record:

- “Pilot finding: durable roadmap artifacts were used repeatedly in session startup”
- “Pilot finding: session-derived active work is still too sticky without cleanup”
- “Pilot finding: operators trusted the policy explanations when deciding promotion”

This matters because the system should accumulate knowledge about operating itself.

---

## 13. Suggested Pilot Milestones

### Milestone 1: Ready To Start

- service is healthy
- queue is clean enough
- participants understand the workflow

### Milestone 2: One Week Of Real Use

- at least a few useful records were consulted
- operator can keep hygiene understandable
- no major trust collapse

### Milestone 3: Actionable Evidence

- team can identify where SCL helped
- team can identify where SCL failed
- backlog priorities are informed by real usage

---

## 14. Expected Backlog Out Of The Pilot

The pilot should likely generate requests in these areas:

- better capture quality
- stronger lifecycle rules
- easier promotion/staling UX
- better dashboard filtering
- more source-specific ingest paths
- trust-history views
- team-specific scoping conventions

That is expected. The pilot is supposed to reveal what matters next.

---

## 15. Anti-Goals

Do not let the pilot turn into:

- broad platform rollout
- enterprise security theater
- “capture everything” ingestion
- a proxy for deep distributed systems work
- a vanity dashboard exercise

The pilot is successful when it sharpens priorities and proves or disproves team-level value.
