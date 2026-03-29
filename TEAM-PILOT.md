# Team Pilot Execution Guide

*Drafted March 29, 2026*
*Purpose: move from pilot readiness to measured multi-user use*

---

## 1. Goal

This guide assumes the product is already pilot-ready and answers the next question:

> How should a small team actually run SCL for two to four weeks so the results are useful?

The objective is not broad deployment. The objective is to gather believable evidence about:

- coordination value
- capture quality
- retrieval trustworthiness
- operator burden
- where multi-user behavior starts to break down

---

## 2. Recommended Team Shape

Use the smallest team that can still create realistic coordination pressure.

Recommended shape:

- `3-5` active humans
- `1-2` regularly used repos
- at least `2` parallel agent sessions on some days
- one named operator
- one person willing to challenge optimistic interpretations

Avoid scaling the pilot before you have evidence that the current loop is useful.

---

## 3. Weekly Pilot Loop

### Monday or pilot start

- confirm service health
- confirm hooks are installed in the participating repos
- confirm dashboard and CLI surfaces are reachable
- record the week’s intended focus

### During the week

- participants use SCL during normal work
- participants record durable findings or reviewed summaries
- operator performs light hygiene and queue review
- major false positives or stale-memory incidents are noted explicitly

### End of week

- run `pilot-report`
- run `pilot-metrics`
- run `pilot-trends`
- run `team-pilot-summary`
- run `pilot-hotspots`
- review backlog controls
- record the weekly snapshot into SCL
- write down what concretely improved, failed, or stayed noisy

---

## 4. Evidence To Collect

The pilot should explicitly capture examples of:

- avoided duplicate work
- faster session start because durable context was already available
- important decisions retained across sessions
- gotchas surfaced quickly enough to change implementation
- times when SCL was noisy, stale, or misleading
- time spent by the operator on cleanup and review

The system should be judged by examples, not just counters.

---

## 5. Metrics That Matter

Use the existing pilot surfaces, but interpret them carefully.

### Positive signals

- weekly reports continue to be recorded
- observations increase because people are noticing real effects
- more active authors and scopes show up in the recent window
- promotable items get reviewed instead of lingering

### Warning signals

- review queue grows faster than it is resolved
- stale-prone trace backlog stays high week after week
- likely test/demo noise returns after cleanup
- weekly cadence becomes stale

### Failure signals

- participants stop consulting SCL
- evidence volume drops to near zero
- weekly reports become ceremonial and stop informing action
- operator burden rises without corresponding value

---

## 6. Suggested Weekly Commands

```bash
node dist/cli.js doctor
node dist/cli.js pilot-report
node dist/cli.js pilot-checklist
node dist/cli.js pilot-metrics
node dist/cli.js pilot-trends
node dist/cli.js team-pilot-summary
node dist/cli.js pilot-hotspots
node dist/cli.js pilot-cleanup-candidates
node dist/cli.js pilot-operator-digest
node dist/cli.js pilot-signals
node dist/cli.js pilot-retrospective --scope shared-context-layer
node dist/cli.js review-queue --limit 10 --pilot-mode --exclude-sources git_commit
node dist/cli.js hygiene
node dist/cli.js pilot-weekly-report --week current-week --record
```

The dashboard should be used alongside the CLI, not as a replacement for all operator judgment.

---

## 7. End-Of-Pilot Decision

At the end of the pilot, answer these directly:

1. Did SCL create visible coordination leverage?
2. Was the memory trustworthy enough to consult during real work?
3. Was operator maintenance manageable?
4. Which capture paths produced the best durable context?
5. What should be improved before broadening to more users or repos?

If those answers are weak or unclear, the right response is not to scale the pilot. The right response is to improve the weakest loop and run another tighter pilot.
