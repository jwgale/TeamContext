# TeamContext — Shared Context Layer

Shared Context Layer (SCL) is a local-first memory and coordination substrate for teams building with coding agents. It is not a note app and not a generic vector store. Its purpose is to capture durable engineering knowledge as work happens, distribute the right context to agents and humans, and provide explicit trust, lifecycle, and cleanup workflows around that memory.

## What SCL Does

SCL is designed to help a small team or pilot group:

- record architecture, decisions, conventions, gotchas, and active work
- initialize new agent sessions with relevant shared context
- distinguish durable context from review-only or stale-prone traces
- surface conflicts, contradictions, and noisy records
- curate memory over time through promotion, staling, and superseding
- give operators enough visibility to trust or correct the system

## Current Stage

The repository is currently in early Phase 5 of the roadmap:

- Phase 1: prototype hardening and operator basics is complete
- Phase 2: memory-quality, review, cleanup, and policy workflows are complete for the current prototype cut
- Phase 3: pilot-readiness workflows are complete for the current prototype cut
- Phase 4: workflow-native capture is complete for the current prototype cut
- Phase 5: measured team-pilot execution is now underway

See [ROADMAP.md](./ROADMAP.md) for the full longitudinal plan.
See [PILOT.md](./PILOT.md) for the small-team pilot protocol.
See [TEAM-PILOT.md](./TEAM-PILOT.md) for the multi-user execution guide.

## Stack

- TypeScript MCP/REST server
- SurrealDB for document, graph, and vector-backed storage
- Ollama with `mxbai-embed-large` for local embeddings
- CLI and dashboard for operators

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

## Operator Checks

These are the fastest sanity checks after startup:

```bash
npm run build
node dist/cli.js doctor
node dist/cli.js pilot-report
node dist/cli.js pilot-checklist
node dist/cli.js pilot-history --limit 8
node dist/cli.js pilot-metrics
node dist/cli.js pilot-trends
node dist/cli.js team-pilot-summary
node dist/cli.js pilot-hotspots
node dist/cli.js pilot-cleanup-candidates
node dist/cli.js pilot-operator-digest
node dist/cli.js pilot-signals
node dist/cli.js pilot-retrospective --scope shared-context-layer
node dist/cli.js pilot-weekly-report --week week-1
node dist/cli.js hygiene
node dist/cli.js review-queue --limit 10
```

Useful URLs:

- `http://127.0.0.1:3100/health`
- `http://127.0.0.1:3100/dashboard`
- `http://127.0.0.1:3100/api/doctor`
- `http://127.0.0.1:3100/api/hygiene`

## CLI Workflows

The CLI remains the primary operator surface during the pilot, but the dashboard now exposes the same top-level pilot state with:

- Pilot Overview
- Pilot Actions
- Operator Checklist
- Weekly Snapshot preview
- Pilot Evidence
- Pilot Metrics
- Pilot Trends
- Team Pilot Summary
- Pilot Hotspots
- Cleanup Candidates
- Pilot Signals

Examples:

```bash
# Query durable context with explanations
node dist/cli.js query "shared context" --mode durable --limit 5 --explain

# Show the current pilot checklist
node dist/cli.js pilot-checklist

# Show recent pilot evidence
node dist/cli.js pilot-history --limit 8

# Show pilot evidence and usage metrics
node dist/cli.js pilot-metrics

# Review entries that still need curation
node dist/cli.js review-queue --limit 10

# Show only promotable items
node dist/cli.js review-queue --policies promotable --actions promote

# Preview stale-prone cleanup
node dist/cli.js cleanup-stale-prone

# Preview promotable candidates
node dist/cli.js promote-candidates --scope shared-context-layer --limit 10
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
- regular operator review of:
  - hygiene
  - review queue
  - stale-prone cleanup candidates
  - promotable candidates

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
