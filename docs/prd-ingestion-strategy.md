# PRD Ingestion Strategy

*Drafted March 29, 2026*
*Purpose: define how large PRDs and other major planning artifacts should interact with SCL*

---

## 1. Problem

SCL needs to help multiple humans and multiple agents coordinate around large planning artifacts such as:

- PRDs
- specifications
- roadmaps
- architecture documents
- implementation plans

The naive options are both weak:

- keep the full artifact only in an external location and never reflect it in SCL
- copy the full artifact wholesale into SCL and treat the memory layer as a second document store

Neither is the right long-term default.

---

## 2. Recommendation

Use a hybrid model:

1. Keep the canonical PRD in its source location.
2. Register or ingest the artifact into SCL as a tracked source document when useful.
3. Promote durable conclusions from that artifact into SCL as explicit shared-memory entries.

This means:

- the source document remains authoritative for full detail
- SCL remains optimized for durable, high-value shared memory
- agents can still discover and retrieve important conclusions without loading the entire PRD every time

---

## 3. What Should Stay Outside SCL

The canonical full PRD should usually remain:

- in the code repo
- in a docs repo
- on a managed network share
- or in another system of record

Reasons:

- large documents are noisy for retrieval
- they change frequently
- they often contain drafting material that should not become durable team memory
- duplicating entire source documents into SCL increases staleness and duplication risk

SCL should not become a second uncontrolled document repository.

---

## 4. What Should Enter SCL

SCL should store the parts of a PRD that improve team and agent coordination over time.

Examples:

- major product or engineering decisions
- constraints and non-goals
- accepted architectural direction
- milestones and sequencing decisions
- implementation gotchas discovered during planning
- conventions introduced by the PRD
- explicit open risks worth tracking

These should usually be stored as:

- `decision`
- `architecture`
- `convention`
- `active_work`
- `gotcha`

depending on the content.

---

## 5. Recommended Artifact Model

For large PRDs, the strongest pattern is:

### 5.1 Canonical Artifact

The full PRD lives in one place:

- repo path
- docs path
- network share path

This remains the source of truth.

### 5.2 Artifact Registration or Snapshot

SCL may ingest:

- the artifact content itself
- a normalized snapshot
- a hash or referenceable version
- path and provenance metadata

The purpose of this layer is discoverability and retrieval support, not replacing the source of truth.

### 5.3 Promoted Memory

Important conclusions are promoted into SCL as their own nodes.

These promoted nodes are what should rank highly for normal team queries.

This is the part that makes the system useful for collaborative agent work.

---

## 6. Why Hybrid Is Better Than Full PRD Copying

### 6.1 Retrieval Quality

If full PRDs are copied into SCL indiscriminately:

- retrieval becomes noisy
- chunked document fragments can crowd out higher-value durable context
- agents may get the source text but miss the real conclusion

Hybrid preserves the full source while keeping the top retrieval layer focused.

### 6.2 Staleness Control

If a PRD is copied wholesale into SCL:

- updates create duplication
- old versions linger
- summaries become misleading
- the memory layer starts carrying document-versioning problems it was not designed to solve

Hybrid reduces this by treating the artifact and the promoted memory as separate layers.

### 6.3 Better Agent Coordination

Agents collaborating on implementation usually need:

- the decision
- the constraint
- the rationale
- the current milestone

They do not always need the entire 20-page PRD in the immediate context window.

SCL should prioritize what matters for coordination first.

---

## 7. When Full PRD Ingestion Is Still Useful

There are cases where ingesting a full PRD into SCL is still useful:

- the document is small enough to be inherently durable
- the PRD is the main artifact for a narrowly scoped project
- the team wants semantic retrieval over the full text
- the source location is not always available to the agent runtime
- a snapshot is useful for historical comparison

Even in those cases, the promoted-memory layer should still exist.

Full ingestion should not replace extraction and promotion.

---

## 8. Recommended System Behavior

The long-term SCL behavior for PRDs should look like this:

1. Register or ingest the PRD as an `artifact_file`.
2. Keep provenance:
   - path
   - source system
   - author
   - ingest time
   - hash or version if available
3. Optionally support preview or chunked retrieval over the source text.
4. Encourage or automate extraction of:
   - decisions
   - constraints
   - conventions
   - milestones
   - risks
5. Store those extracted items as separate SCL nodes.
6. Rank promoted durable nodes above raw artifact chunks for ordinary team queries.

That gives both:

- source-document access
- high-quality team memory

---

## 9. PR Review-Thread Ingestion

PR review-thread ingestion is related, but it is not the same feature.

PR review-thread ingestion should capture the important conclusions that emerge during code review:

- requested changes that reflect durable constraints
- architectural clarifications
- discovered risks
- implementation gotchas
- final decisions reached during review

This is valuable because many real engineering decisions are not born in the PRD. They are negotiated in review.

However:

- this should be selective
- not every comment deserves durable memory
- raw review-thread firehose ingestion would create noise

So review-thread ingestion is a useful future feature, but it should follow the same principle:

- canonical discussion stays where it happened
- durable conclusions are promoted into SCL

---

## 10. Recommended Near-Term Product Direction

For the current prototype and near-term system:

### 10.1 Prioritize

- artifact registration and ingestion
- repo-native artifact discovery
- selective promotion from large documents into durable memory
- durable ranking of extracted conclusions above raw artifacts

### 10.2 Deprioritize

- indiscriminate full-document dumping into SCL
- treating SCL like a general document CMS
- raw review-thread ingestion without curation

---

## 11. Practical Guidance For Teams

If a team has a large PRD:

1. Keep the canonical PRD in the repo or shared path.
2. Ingest it into SCL as an artifact when the team wants discoverability.
3. Promote the durable parts into explicit SCL entries.
4. Use those promoted entries for routine coordination.
5. Fall back to the full PRD only when deeper source detail is needed.

That is the highest-signal model for multi-agent collaboration.

---

## 12. Decision

The default SCL strategy for large PRDs should be:

- canonical source outside SCL
- selective artifact ingestion into SCL
- explicit promotion of durable conclusions into shared memory

This should remain the preferred model unless pilot evidence proves that full-document ingestion consistently produces better results without degrading retrieval quality.
