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

The repository is currently in late Phase 2 / early Phase 3 of the roadmap:

- Phase 1: prototype hardening and operator basics is complete
- Phase 2: memory-quality, review, cleanup, and policy workflows are substantially complete
- Phase 3: team-pilot readiness is now underway

See [ROADMAP.md](./ROADMAP.md) for the full longitudinal plan.
See [PILOT.md](./PILOT.md) for the small-team pilot protocol.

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
