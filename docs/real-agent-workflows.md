# Real Agent Workflows

This is the narrow workflow loop SCL should improve in real engineering use.

If a feature does not improve one of these steps, it is probably not core product work.

## 1. Start Work

The agent should begin by loading the current shared state for the problem area.

Typical sequence:

```bash
node dist/cli.js status --namespace default
node dist/cli.js query "auth retry handling" --scope auth --mode durable --limit 5 --explain
```

What should happen:

- recent decisions are visible
- peer active work is visible
- raw commit traces do not dominate
- support telemetry does not pollute the default path

## 2. During Work

The agent should record only context that another session would plausibly need:

- a durable decision
- a convention
- a real gotcha
- meaningful active work that could prevent collision

Capture should stay deliberate enough that the memory remains usable.

## 3. Handoff

When work moves between sessions or terminals:

- the next session should see peer active work
- the next session should not see its own prior scratch context as if it were new
- `context_init` and `status` should stay focused on collaboration-relevant memory

## 4. Cleanup

Temporary workflow traces can exist, but they should not own the default collaboration path.

The system should prefer:

- durable decisions
- architectural context
- meaningful peer work

The system should de-emphasize:

- raw commit traces
- support telemetry
- stale progress notes

## 5. What To Observe In Real Use

Use real workflows to gather evidence about:

- whether a new session starts faster
- whether duplicate work drops
- whether decisions survive across sessions
- whether cleanup burden stays manageable
- whether retrieval still feels trustworthy after normal usage

This is the product test. The dashboard is not the product test.

## 6. Guidance, procedures, and health (v0.3)

See also [upgrades-guidance-procedure-health.md](./upgrades-guidance-procedure-health.md).

### Start with health

`context_init` and `context_status` lead with a one-line store health strip, e.g.:

```text
health 82/100 · 120 active · 3 conflicts · 5 unscoped · 4 procedures
```

Treat rising conflicts / unscoped / stale-prone counts as cleanup signals before trusting retrieval.

### Query in guidance mode for handoffs

When the next session needs a brief, not a dump:

```text
context_query query="auth retry handling" serve_mode=guidance limit=5
```

Guidance is extractive (no LLM): bullets end with `[cid:…]`, plus a citations list. Use `raw` when you need full bodies.

### Record reusable procedures

For multi-step playbooks that should survive across agents:

- `kind: procedure` (tier L1)
- optional `when_to_use`, `steps`, `failure_modes`, `evidence_cids`
- promote to consensus/authoritative only with `outcome: success` or `outcome: human`
- `outcome: failure` records `fail_count` without raising trust

### Supersede without silent loss

Prefer carrying claims forward. `strict_preserve` on `context_update` supersede blocks replacements that drop old claim sentences. Mark intentional drops with `dropped:` / `no longer true:` / `supersedes claim:`.
