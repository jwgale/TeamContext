# TeamContext — Shared Context Layer

Multi-agent shared context system distributed via MCP. Enables multiple Claude Code sessions (or any MCP-compatible agent) to share architectural decisions, conventions, active work, and insights across a team.

## Stack

- **TypeScript** MCP server (Streamable HTTP transport)
- **SurrealDB** for graph + document + vector storage
- **Ollama** with mxbai-embed-large for local embeddings

## Quick Start

```bash
# Install dependencies
npm install

# Start SurrealDB
surreal start --bind 0.0.0.0:8000 -u root -p root surrealkv:///path/to/data

# Start SCL server
npm run dev

# Add to Claude Code settings (~/.claude.json or ~/.claude/settings.json)
{
  "mcpServers": {
    "shared-context-layer": {
      "type": "http",
      "url": "http://YOUR_IP:3100/mcp"
    }
  }
}
```

## MCP Tools

| Tool | Description |
|------|-------------|
| `context_record` | Record decisions, conventions, gotchas, active work |
| `context_query` | Semantic search over shared context |
| `context_status` | See active work and recent decisions |
| `context_init` | Load relevant context at session start |
| `context_update` | Promote/demote trust, mark stale, supersede |
| `context_conflicts` | Surface and resolve contradictions |

## Git Hooks

Auto-capture context from commits:

```bash
./hooks/install.sh /path/to/your/repo
```
