# TeamContext — Shared Context Layer

Shared Context Layer (SCL) is a local-first memory and coordination substrate for teams building with coding agents. It is not a note app, not a dashboard product, and not a generic vector store. Its purpose is to help agents share durable engineering context so later sessions can start faster, avoid repeated investigation, and produce better software.

## Core Thesis

The product-level job of SCL is narrow:

- give agents a shared write path for durable findings
- give agents a shared read path for relevant prior context
- make shared memory scoped, trustworthy, and updatable
- reduce contradictory work, duplicated investigation, and lost decisions

Everything else in this repository should justify itself by improving one of those loops. Dashboard surfaces, pilot reports, hygiene views, and governance reporting are support tooling, not the core product.

## Core Capabilities

The essential SCL capabilities are:

- `context_record`
- `context_query`
- `context_init`
- `context_update`
- typed context with `kind`, `tier`, `trust`, `scope`, `namespace`, and `access`
- workflow-native capture from commits, artifacts, review summaries, and session summaries
- stale, supersede, and conflict handling

## Support Tooling

These exist to keep the memory substrate trustworthy, but they are not the main product:

- hygiene and review queues
- governance and retention reporting
- audit and operator visibility
- the dashboard and pilot-specific reporting

## Current Stage

The repository is currently through the tight Phase 7 pass of the roadmap:

- Phase 1: prototype hardening and operator basics is complete
- Phase 2: memory-quality, review, cleanup, and policy workflows are complete for the current prototype cut
- Phase 3: pilot-readiness workflows are complete for the current prototype cut
- Phase 4: workflow-native capture is complete for the current prototype cut
- Phase 5: measured team-pilot execution workflows are complete for the prototype cut
- Phase 6: governance foundations are complete for the prototype cut
- Phase 7: collaboration-critical semantics are now verified in the Rust Stateright models

See [ROADMAP.md](./ROADMAP.md) for the full longitudinal plan.
See [PILOT.md](./PILOT.md) for the small-team pilot protocol.
See [TEAM-PILOT.md](./TEAM-PILOT.md) for the multi-user execution guide.
See [verify/README.md](./verify/README.md) for the Phase 7 verification surface.
See [docs/real-agent-workflows.md](./docs/real-agent-workflows.md) for the concrete daily collaboration loop SCL is meant to improve.

## Stack

- TypeScript MCP/REST server
- SurrealDB for document, graph, and vector-backed storage
- Ollama with `mxbai-embed-large` for local embeddings
- CLI for operators and maintenance
- optional dashboard for human telemetry

## Quick Start

### 1. Install dependencies

```bash
npm install
```

### 2. Start dependencies

```bash
# SurrealDB
surreal start --bind 0.0.0.0:8000 -u root -p root surrealkv:///path/to/data

# Ollama
ollama serve
ollama pull mxbai-embed-large
```

### 3. Start SCL

```bash
npm run dev
```

The server runs on `http://127.0.0.1:3100` by default.

### 4. Configure Codex / Claude Code

Claude Code:

```json
{
  "mcpServers": {
    "shared-context-layer": {
      "type": "http",
      "url": "http://127.0.0.1:3100/mcp"
    }
  }
}
```

Codex uses the same MCP endpoint in `~/.codex/config.toml`.

## Minimal Validation

These are the checks that matter most for the core shared-memory loop:

```bash
npm run build
npm run verify
node dist/cli.js doctor
node dist/cli.js query "shared context" --mode durable --limit 5 --explain
node dist/cli.js status --namespace default
node dist/cli.js review-queue --limit 10
```

Useful URLs:

- `http://127.0.0.1:3100/health`
- `http://127.0.0.1:3100/api/doctor`

The dashboard at `http://127.0.0.1:3100/dashboard` is optional human telemetry, not part of the required agent collaboration loop.

## Verification

Phase 7 adds a tight Rust verification surface for the memory semantics that most directly
affect agent collaboration:

- node lifecycle and trust transitions
- duplicate parallel record convergence
- stale race handling
- namespace/access guardrails
- `context_init`-style visibility filtering

Run it with:

```bash
npm run verify
```

For direct model runs, see [verify/README.md](./verify/README.md).

## Core Workflows

These are the workflows that most directly improve agent coding effectiveness:

Examples:

```bash
# Query durable shared context with explanations
node dist/cli.js query "shared context" --mode durable --limit 5 --explain

# Initialize a new work session by reading current shared state
node dist/cli.js status --namespace default

# Review entries that still need curation or cleanup
node dist/cli.js review-queue --limit 10

# Show only promotable items
node dist/cli.js review-queue --policies promotable --actions promote

# Record a durable artifact
node dist/cli.js ingest-artifact ROADMAP.md --dry-run

# Record a reviewed session summary
node dist/cli.js session-summary /path/to/summary.md --record
```

## Memory Policy Model

SCL now classifies entries into four operational policy buckets:

- `durable`
  High-trust architectural or decision context from durable sources. These should stay broadly retrievable.
- `promotable`
  Useful individual context from durable sources that could become shared policy after validation.
- `review_only`
  Useful context, but not yet something the system should treat as durable memory.
- `stale_prone`
  Trace-style or temporary workflow context such as raw commit traces or ephemeral session work that should usually age out unless explicitly promoted.

## MCP Tools

| Tool | Description |
|------|-------------|
| `context_record` | Record decisions, conventions, gotchas, active work |
| `context_query` | Search shared context with semantic, lexical, and policy-aware explanations |
| `context_status` | See active work and recent decisions |
| `context_init` | Load relevant context at session start |
| `context_update` | Promote, demote, stale, supersede, or expire entries |
| `context_conflicts` | Surface and resolve contradictions |

## Pilot Guidance

For an initial small-team pilot, keep the scope tight:

- 3 to 5 active users
- 1 to 2 repos
- a short list of accepted capture paths
- regular operator review of memory quality, not dashboard exhaust

The goal of the pilot is not maximum automation. The goal is to learn which captured context actually improves team coordination.

## Git Hooks

Auto-capture context from commits:

```bash
./hooks/install.sh /path/to/your/repo
```

The post-commit hook now defaults to `SCL_CAPTURE_MODE=smart`, which means:

- explicit high-signal commit prefixes are always captured:
  - `Decision:`
  - `Convention:`
  - `Architecture:`
  - `Gotcha:`
  - `Active work:`
  - `Insight:`
- generic low-signal subjects like `fix`, `add`, or `update` are skipped unless the body carries rationale or other decision signals
- merge commits are skipped
- `SCL: skip` or `[skip-scl]` disables capture for a specific commit

The prepare-commit hook now injects durable team context while excluding raw `git_commit` artifacts, so commit messages are guided by shared memory instead of prior commit noise.

Useful environment overrides:

```bash
export SCL_URL=http://127.0.0.1:3100
export SCL_CAPTURE_MODE=smart   # smart | all | off
export SCL_AUTHOR="Jason Gale"
```

## Artifact Capture

Ingest specs, roadmaps, ADRs, or plans directly as durable artifacts:

```bash
node dist/cli.js ingest-artifact ROADMAP.md --dry-run
node dist/cli.js ingest-artifact ROADMAP.md --author "Jason Gale"
node dist/cli.js ingest-pr-description .github/pull_request_template.md --dry-run
node dist/cli.js ingest-review-thread review-summary.md --dry-run
node dist/cli.js session-summary session-end.md
node dist/cli.js scan-artifacts --root .
node dist/cli.js ingest-artifacts --root . --limit 20
node dist/cli.js ingest-artifacts --root . --limit 20 --apply
node dist/cli.js watch-artifacts --root . --limit 20
```

The CLI infers a sensible default `kind`, `tier`, and `scope` from the file path and name, and records artifacts with source `artifact_file`. For change-intent capture, `ingest-pr-description` records a document with source `pr_description`, `ingest-review-thread` records curated review conclusions with source `pr_review`, and `session-summary` provides a review-first path for session-end summaries before they are stored as `agent_session`.

For repo-wide capture, `scan-artifacts` discovers likely `ADR`, `spec`, `roadmap`, `plan`, `architecture`, `design`, and related files while skipping build and dependency directories. `ingest-artifacts` previews those files by default and only records them when `--apply` is passed. `watch-artifacts` provides an optional polling watcher for those same candidate files.
