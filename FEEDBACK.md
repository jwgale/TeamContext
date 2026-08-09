# FEEDBACK — SCL three upgrades (guidance / procedure / health)

Branch: `feat/scl-guidance-procedure-health`  
Date: 2026-08-09

## Commands

| Command | Result |
|---------|--------|
| `npm run build` | **PASS** |
| `node --test dist/__tests__/engine.test.js` | **PASS** (40/40) |

## Acceptance checklist

### A. `procedure` kind + outcome-gated promote — **PASS**

- [x] `Kind` includes `'procedure'` in engine, schema ASSERT, SCHEMA_UPDATES, MCP zod enums
- [x] `inferTier('procedure')` → `L1`
- [x] Procedure metadata fields on node + schema (optional defaults)
- [x] `recordContext` accepts procedure fields
- [x] `classifyCurationPolicy` treats procedure as promotable/durable with durable sources
- [x] Outcome gate on promote to consensus/authoritative; success increments `success_count`; failure increments `fail_count` without raise; tentative→individual free
- [x] MCP `context_update` exposes `outcome` / `evidence`
- [x] Not in `PROGRESS_KINDS`

### B. Guidance mode on query — **PASS**

- [x] `serve_mode?: 'raw' | 'guidance'` on query opts
- [x] `GuidanceCitation` / `GuidanceResult` + `queryContextGuidance`
- [x] Deterministic extractive guidance with `[cid:…]` markers
- [x] MCP `context_query` guidance format (## Guidance / ## Citations)
- [x] REST `/api/query` supports `serve_mode=guidance`

### C. Store health + anti-condense — **PASS**

- [x] `StoreHealth` + `getStoreHealth`
- [x] `getStatus` / `initSession` include `health`
- [x] MCP status/init lead with `summary_line`
- [x] REST status spreads health via getStatus return
- [x] Anti-condense on record supersedes (warn) and update supersede (`strict_preserve` fail)

### D. Tests — **PASS**

All 9 new cases pass (procedure record/promote gate/success/low ladder, guidance, health, init/status health, supersede block/cover).

### E. Docs — **PASS**

- [x] `docs/upgrades-guidance-procedure-health.md`
- [x] Section in `docs/real-agent-workflows.md`
- [x] MCP version **0.3.0**

## Scope notes

- Core substrate only (`engine.ts`, `schema.ts`, `server.ts`, tests, light docs)
- No new npm deps; no LLM for guidance; no dashboard rewrite
