# SCL upgrades: guidance serve, procedure kind, store health

Three substrate upgrades inspired by filesystem-style agent memory (arXiv:2607.26637), while keeping typed Surreal nodes.

## 1. Guidance serve mode (`serve_mode=guidance`)

Use when an agent needs a short task brief instead of full content dumps.

- MCP: `context_query` with `serve_mode: "guidance"`
- REST: `POST /api/query` with `"serve_mode": "guidance"`
- Engine: `queryContextGuidance({ query, ...filters })`

Default remains `raw` (full content + ranking).

Guidance is **extractive and deterministic** (no LLM call):

- Opening line: `Guidance for: <query>`
- Prefer procedure / decision / architecture / gotcha
- Each bullet ends with `[cid:XXXX]`
- Citations list is non-empty whenever any match exists
- Optional `explain` adds rank-why lines under citations (MCP)

## 2. Procedure kind + outcome-gated promote

### Recording

```ts
await recordContext({
  kind: 'procedure',
  content: '...',
  author: 'agent',
  when_to_use: 'When deploying to prod',
  steps: '1. ...\n2. ...',
  failure_modes: 'Skipping health checks',
  evidence_cids: [],
  source: 'manual', // durable sources promote better
});
```

- `inferTier('procedure')` → `L1`
- Curation: promotable like gotcha/insight; durable at consensus/authoritative with durable source
- Not in `PROGRESS_KINDS` (competes as knowledge, not progress-only skip)

### Promote gate

For `kind === 'procedure'`, promoting **to** `consensus` or `authoritative` requires:

- `outcome: 'success'` (increments `success_count`) or
- `outcome: 'human'` (human-approved)

Without outcome → fail with clear message.

`outcome: 'failure'` increments `fail_count` and never raises trust.

Low ladder (tentative → individual) stays free (no outcome required).

MCP: `context_update` accepts optional `outcome` and `evidence`.

## 3. Store health strip

`getStoreHealth`, and both `getStatus` / `initSession`, return:

```ts
{
  namespace, total_active, stale_count, conflict_pairs,
  unscoped_active, procedure_count, review_only_active,
  stale_prone_active, health_score, summary_line
}
```

Example `summary_line`:

```text
health 82/100 · 120 active · 3 conflicts · 5 unscoped · 4 procedures
```

MCP `context_init` and `context_status` **lead with** `summary_line` so agents see hygiene first.

### Health score (0–100)

Start 100; subtract for stale ratio, conflict density, unscoped ratio, stale_prone ratio; floor at 0.

## 4. Anti-condense on supersede

When replacing knowledge:

- `recordContext({ supersedes })` — warns on uncovered old claims (default allow); set `allow_lossy` to skip
- `updateContext({ action: 'supersede', superseded_by })` — warns in message; with `strict_preserve: true` fails if claims drop

Coverage = token overlap (≥50% significant tokens) or explicit drop markers in new text:

`dropped:` / `no longer true:` / `supersedes claim:`

Procedure→procedure supersede also reminds authors to carry `steps` / `failure_modes`.

## Version

MCP / health endpoints report **0.3.0**.
