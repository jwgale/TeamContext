import test from 'node:test';
import assert from 'node:assert/strict';
import type { ContextNode, Trust } from '../engine.js';
import {
  __resetEngineTestDeps,
  __setEngineTestDeps,
  __summarizeContentForTest,
  classifyCurationPolicy,
  getConflicts,
  getReviewQueue,
  getStatus,
  getStoreHealth,
  getVotingSignals,
  getRecentEntries,
  initSession,
  queryContext,
  queryContextDetailed,
  queryContextGuidance,
  recordContext,
  resummarizeEntries,
  resolveConflict,
  removeAlias,
  updateContext,
} from '../engine.js';

type ViewRecord = {
  node_cid: string;
  agent: string;
  action_taken?: string | null;
  viewed_at: string;
};

class FakeDb {
  readonly contextNodes: ContextNode[];
  readonly contextViews: ViewRecord[];
  readonly conflictEdges: Array<Record<string, unknown>>;
  readonly auditLogs: Array<Record<string, unknown>> = [];

  constructor(opts?: { contextNodes?: ContextNode[]; contextViews?: ViewRecord[]; conflictEdges?: Array<Record<string, unknown>> }) {
    this.contextNodes = opts?.contextNodes ? [...opts.contextNodes] : [];
    this.contextViews = opts?.contextViews ? [...opts.contextViews] : [];
    this.conflictEdges = opts?.conflictEdges ? [...opts.conflictEdges] : [];
  }

  async query<T>(sql: string, params: Record<string, unknown> = {}): Promise<[T]> {
    if (sql.startsWith('SELECT * FROM context_node')) {
      let results = [...this.contextNodes];

      if (sql.includes('cid = $cid')) {
        results = results.filter(node => node.cid === params.cid);
      }

      if (sql.includes('cid != $cid')) {
        results = results.filter(node => node.cid !== params.cid);
      }

      if (sql.includes('namespace = $namespace')) {
        results = results.filter(node => (node.namespace || 'default') === params.namespace);
      }

      if (sql.includes("tier = 'L2'")) {
        results = results.filter(node => node.tier === 'L2');
      }

      if (sql.includes("tier = 'L1'")) {
        results = results.filter(node => node.tier === 'L1');
      }

      if (sql.includes("tier = 'L0'")) {
        results = results.filter(node => node.tier === 'L0');
      }

      if (sql.includes("trust != 'stale'")) {
        results = results.filter(node => node.trust !== 'stale');
      }

      if (sql.includes('tier IN $tiers')) {
        const tiers = new Set((params.tiers as string[]) || []);
        results = results.filter(node => tiers.has(node.tier));
      }

      if (sql.includes('source = $source')) {
        results = results.filter(node => node.source === params.source);
      }

      if (sql.includes('source IN $sources')) {
        const sources = new Set((params.sources as string[]) || []);
        results = results.filter(node => sources.has(node.source));
      }

      if (sql.includes('source NOT IN $excluded_sources')) {
        const excluded = new Set((params.excluded_sources as string[]) || []);
        results = results.filter(node => !excluded.has(node.source));
      }

      if (sql.includes("source != 'git_commit'")) {
        results = results.filter(node => node.source !== 'git_commit');
      }

      if (sql.includes('trust IN $allowed_trusts')) {
        const trusts = new Set((params.allowed_trusts as string[]) || []);
        results = results.filter(node => trusts.has(node.trust));
      }

      if (sql.includes('author != $agent')) {
        results = results.filter(node => node.author !== params.agent);
      }

      if (sql.includes('scope CONTAINSANY $scope')) {
        const scope = new Set((params.scope as string[]) || []);
        results = results.filter(node => node.scope.some(tag => scope.has(tag)));
      }

      if (sql.includes('occurred_at >= $since')) {
        const since = new Date(String(params.since)).getTime();
        results = results.filter(node => new Date(node.occurred_at).getTime() >= since);
      }

      if (sql.includes('ORDER BY occurred_at DESC')) {
        results.sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime());
      }

      const limitMatch = sql.match(/LIMIT\s+(\d+)/);
      const limit = params.limit as number | undefined;
      if (typeof limit === 'number') {
        results = results.slice(0, limit);
      } else if (limitMatch) {
        results = results.slice(0, Number(limitMatch[1]));
      }

      return [results as T];
    }

    if (sql.startsWith('SELECT node_cid, agent, action_taken, viewed_at FROM context_view')) {
      const results = [...this.contextViews].sort(
        (a, b) => new Date(b.viewed_at).getTime() - new Date(a.viewed_at).getTime()
      );
      return [results as T];
    }

    if (sql.startsWith('SELECT *, in.cid AS in_cid')) {
      return [this.conflictEdges as T];
    }

    if (sql.startsWith('UPDATE $id SET')) {
      const id = params.id as string;
      const node = this.contextNodes.find(entry => entry.id === id);
      if (node) {
        if (sql.includes("trust = 'stale'")) {
          node.trust = 'stale';
        } else if (typeof params.trust === 'string') {
          node.trust = params.trust as Trust;
        }
        if (typeof params.success_count === 'number') {
          node.success_count = params.success_count;
        }
        if (typeof params.fail_count === 'number') {
          node.fail_count = params.fail_count;
        }
      }
      return [[] as T];
    }

    if (sql.startsWith('UPDATE context_node SET summary = $summary WHERE cid = $cid')) {
      const node = this.contextNodes.find(entry => entry.cid === params.cid);
      if (node && typeof params.summary === 'string') {
        node.summary = params.summary;
      }
      return [[] as T];
    }

    if (sql.startsWith('CREATE context_node SET') || sql.startsWith('CREATE context_node CONTENT')) {
      const row = (sql.includes('CONTENT') && params.row && typeof params.row === 'object')
        ? params.row as Record<string, unknown>
        : params;
      const id = `context_node:${row.cid || this.contextNodes.length}`;
      const node: ContextNode = {
        id,
        cid: String(row.cid || ''),
        content: String(row.content || ''),
        summary: String(row.summary || ''),
        embedding: Array.isArray(row.embedding) ? row.embedding as number[] : [],
        tier: row.tier as ContextNode['tier'],
        trust: row.trust as Trust,
        kind: row.kind as ContextNode['kind'],
        author: String(row.author || ''),
        source: row.source as ContextNode['source'],
        occurred_at: typeof row.occurred_at === 'string'
          ? row.occurred_at
          : new Date().toISOString(),
        ingested_at: typeof row.ingested_at === 'string'
          ? row.ingested_at
          : new Date().toISOString(),
        scope: Array.isArray(row.scope) ? row.scope as string[] : [],
        namespace: String(row.namespace || 'default'),
        expiry: null,
        access_level: (row.access_level as ContextNode['access_level']) || 'internal',
        when_to_use: (row.when_to_use as string | null) ?? null,
        steps: (row.steps as string | null) ?? null,
        failure_modes: (row.failure_modes as string | null) ?? null,
        evidence_cids: Array.isArray(row.evidence_cids) ? row.evidence_cids as string[] : [],
        success_count: typeof row.success_count === 'number' ? row.success_count : 0,
        fail_count: typeof row.fail_count === 'number' ? row.fail_count : 0,
      };
      this.contextNodes.push(node);
      return [[{ ...node }] as T];
    }

    if (sql.startsWith('CREATE audit_log')) {
      this.auditLogs.push({ sql, ...params });
      return [[] as T];
    }

    if (sql.startsWith('CREATE context_view')) {
      return [[] as T];
    }

    if (sql.startsWith('RELATE ')) {
      return [[] as T];
    }

    if (sql.includes('scope_cooccurrence') || sql.includes('scope_alias')) {
      return [[] as T];
    }

    throw new Error(`Unhandled fake DB query: ${sql}`);
  }
}

function makeNode(overrides: Partial<ContextNode> = {}): ContextNode {
  return {
    id: 'context_node:default',
    cid: 'default-cid',
    content: 'default content',
    summary: 'default summary',
    embedding: [0.1, 0.2, 0.3],
    tier: 'L3',
    trust: 'tentative',
    kind: 'insight',
    author: 'tester',
    source: 'manual',
    occurred_at: '2026-03-28T00:00:00.000Z',
    ingested_at: '2026-03-28T00:00:00.000Z',
    scope: [],
    namespace: 'default',
    expiry: null,
    access_level: 'internal',
    when_to_use: null,
    steps: null,
    failure_modes: null,
    evidence_cids: [],
    success_count: 0,
    fail_count: 0,
    ...overrides,
  };
}

test.afterEach(() => {
  __resetEngineTestDeps();
});

test('generateSummary prefers a meaningful labeled sentence over boilerplate opening text', () => {
  const summary = __summarizeContentForTest(`
    test data placeholder
    Decision: Use scoped trust and stale marking to keep shared context clean for team workflows.
    Additional implementation details follow in later sections.
  `);

  assert.equal(
    summary,
    'Decision: Use scoped trust and stale marking to keep shared context clean for team workflows.'
  );
});

test('generateSummary skips commit header boilerplate when a more useful body line exists', () => {
  const summary = __summarizeContentForTest(`
    [shared-context-layer@abc1234] Improve query ranking internals

    Switched query ranking to include trust, tier, scope, and source quality adjustments so higher-signal context wins near ties.

    Co-Authored-By: Example Agent <noreply@example.com>
    Files changed: src/engine.ts
  `);

  assert.equal(
    summary,
    'Switched query ranking to include trust, tier, scope, and source quality adjustments so higher-signal context wins near ties.'
  );
});

test('generateSummary strips git commit prefix from useful commit titles', () => {
  const summary = __summarizeContentForTest(
    '[shared-context-layer@9ce8548] Add .gitignore for Rust build artifacts',
    'git_commit'
  );

  assert.equal(summary, 'Add .gitignore for Rust build artifacts');
});

test('generateSummary prefers cleaned git commit title over noisy body lines and injected context', () => {
  const summary = __summarizeContentForTest(
    `[shared-context-layer@408af87] Harden SCL for multi-agent reliability and data integrity

Fix the L0 scope uniqueness bug found by Stateright model checker:
# Shared Context (from team):
#   [L1/consensus] [shared-context-layer@b614206] Add README because this is now a shared project (Jason Gale)

Files changed: src/engine.ts`,
    'git_commit'
  );

  assert.equal(summary, 'Harden SCL for multi-agent reliability and data integrity');
});

test('queryContext falls back to lexical ranking when embeddings fail', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:1',
        cid: 'cid-1',
        summary: 'Shared context roadmap',
        content: 'Shared context for agent teams',
        scope: ['shared-context-layer'],
        trust: 'consensus',
        tier: 'L1',
        kind: 'decision',
      }),
      makeNode({
        id: 'context_node:2',
        cid: 'cid-2',
        summary: 'Unrelated item',
        content: 'Billing service retries',
        scope: ['billing'],
        trust: 'individual',
        tier: 'L2',
        kind: 'active_work',
      }),
      makeNode({
        id: 'context_node:3',
        cid: 'cid-3',
        summary: 'Shared context but stale',
        content: 'This should be filtered',
        scope: ['shared-context-layer'],
        trust: 'stale',
        tier: 'L1',
        kind: 'decision',
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
    generateEmbedding: async () => {
      throw new Error('embedding offline');
    },
  });

  const results = await queryContext({ query: 'shared context', limit: 5 });

  assert.equal(results.length, 1);
  assert.equal(results[0]?.cid, 'cid-1');
  assert.equal(db.auditLogs.length, 1);
});

test('queryContextDetailed returns explainable ranking metadata', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:1',
        cid: 'cid-1',
        summary: 'Adopt explainable retrieval for scoped shared context queries',
        content: 'This decision improves operator trust in query ranking.',
        scope: ['shared-context-layer', 'retrieval'],
        trust: 'consensus',
        tier: 'L1',
        kind: 'decision',
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
    generateEmbedding: async () => {
      throw new Error('embedding offline');
    },
  });

  const results = await queryContextDetailed({
    query: 'shared context retrieval',
    scope: ['retrieval'],
    limit: 5,
  });

  assert.equal(results.length, 1);
  assert.equal(results[0]?.node.cid, 'cid-1');
  assert.equal(results[0]?.ranking_mode, 'lexical');
  assert.equal(results[0]?.semantic_score, null);
  assert.ok((results[0]?.lexical_score || 0) > 0);
  assert.ok(typeof results[0]?.quality_score === 'number');
  assert.match(results[0]?.trust_rationale || '', /consensus/);
  assert.match(results[0]?.source_rationale || '', /manual/);
  assert.equal(results[0]?.curation_policy, 'durable');
  assert.match(results[0]?.policy_rationale || '', /durable source|broadly retrievable/i);
  assert.deepEqual(results[0]?.matched_scope, ['retrieval']);
});

test('queryContextDetailed applies quality-aware ranking to prefer higher-signal context', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:commit',
        cid: 'commit-cid',
        summary: '[shared-context-layer@abc1234] Improve query ranking internals',
        content: 'Improve query ranking internals for shared context retrieval.',
        scope: ['shared-context-layer'],
        trust: 'tentative',
        tier: 'L3',
        kind: 'gotcha',
        source: 'git_commit',
        embedding: [0.9, 0.1, 0],
      }),
      makeNode({
        id: 'context_node:decision',
        cid: 'decision-cid',
        summary: 'Decision: explainable retrieval should prioritize durable team context',
        content: 'Shared context retrieval should prefer consensus decisions over incidental artifacts.',
        scope: ['shared-context-layer', 'retrieval'],
        trust: 'consensus',
        tier: 'L1',
        kind: 'decision',
        source: 'manual',
        embedding: [0.88, 0.12, 0],
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
    generateEmbedding: async () => [1, 0, 0] as never,
  });

  const results = await queryContextDetailed({
    query: 'shared context retrieval',
    retrieval_mode: 'full',
    limit: 5,
  });

  assert.equal(results.length, 2);
  assert.equal(results[0]?.node.cid, 'decision-cid');
  assert.ok((results[0]?.quality_score || 0) > (results[1]?.quality_score || 0));
  assert.ok((results[0]?.quality_reasons || []).some(reason => reason.includes('trust:consensus')));
  assert.ok((results[1]?.quality_reasons || []).some(reason => reason.includes('source:git_commit')));
  assert.equal(results[0]?.curation_policy, 'durable');
  assert.equal(results[1]?.curation_policy, 'stale_prone');
  assert.ok((results[0]?.quality_reasons || []).some(reason => reason.includes('policy:durable')));
  assert.ok((results[1]?.quality_reasons || []).some(reason => reason.includes('policy:stale_prone')));
});

test('queryContextDetailed balanced mode excludes commit traces and observation noise by default', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:commit',
        cid: 'commit-cid',
        source: 'git_commit',
        summary: 'Complete Phase 6 governance foundations',
        content: 'shared context implementation trace',
      }),
      makeNode({
        id: 'context_node:observation',
        cid: 'observation-cid',
        source: 'manual',
        summary: 'Pilot observation (helped): shared context reduced duplicate investigation',
        content: 'Pilot observation (helped): shared context reduced duplicate investigation',
        scope: ['pilot', 'observations', 'helped'],
      }),
      makeNode({
        id: 'context_node:weekly-report',
        cid: 'weekly-report-cid',
        source: 'manual',
        summary: 'Likely test noise active: 10',
        content: 'Pilot weekly report for current-week',
        scope: ['pilot', 'weekly-report', 'shared-context-layer'],
      }),
      makeNode({
        id: 'context_node:decision',
        cid: 'decision-cid',
        source: 'artifact_file',
        summary: 'Created ROADMAP',
        content: 'Shared context roadmap for durable team knowledge.',
        trust: 'consensus',
        tier: 'L1',
        kind: 'decision',
        scope: ['shared-context-layer'],
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
    generateEmbedding: async () => {
      throw new Error('embedding offline');
    },
  });

  const results = await queryContextDetailed({
    query: 'shared context',
    retrieval_mode: 'balanced',
    limit: 10,
  });

  assert.deepEqual(results.map(result => result.node.cid), ['decision-cid']);
});

test('queryContextDetailed includes observations when the query is explicitly about pilot observations', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:observation',
        cid: 'observation-cid',
        source: 'manual',
        summary: 'Pilot observation (helped): shared context reduced duplicate investigation',
        content: 'Pilot observation (helped): shared context reduced duplicate investigation',
        scope: ['pilot', 'observations', 'helped'],
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
    generateEmbedding: async () => {
      throw new Error('embedding offline');
    },
  });

  const results = await queryContextDetailed({
    query: 'pilot observations helped',
    retrieval_mode: 'balanced',
    limit: 10,
  });

  assert.deepEqual(results.map(result => result.node.cid), ['observation-cid']);
});

test('queryContextDetailed includes weekly reports when the query is explicitly about pilot reports', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:weekly-report',
        cid: 'weekly-report-cid',
        source: 'manual',
        summary: 'Likely test noise active: 10',
        content: 'Pilot weekly report for current-week',
        scope: ['pilot', 'weekly-report', 'shared-context-layer'],
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
    generateEmbedding: async () => {
      throw new Error('embedding offline');
    },
  });

  const results = await queryContextDetailed({
    query: 'pilot weekly report',
    retrieval_mode: 'balanced',
    limit: 10,
  });

  assert.deepEqual(results.map(result => result.node.cid), ['weekly-report-cid']);
});

test('queryContextDetailed balanced mode falls back to non-telemetry trace context when no durable matches exist', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:commit',
        cid: 'commit-cid',
        source: 'git_commit',
        summary: 'Complete Phase 6 governance foundations',
        content: 'shared context implementation trace',
      }),
      makeNode({
        id: 'context_node:observation',
        cid: 'observation-cid',
        source: 'manual',
        summary: 'Pilot observation (helped): shared context reduced duplicate investigation',
        content: 'Pilot observation (helped): shared context reduced duplicate investigation',
        scope: ['pilot', 'observations', 'helped'],
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
    generateEmbedding: async () => {
      throw new Error('embedding offline');
    },
  });

  const results = await queryContextDetailed({
    query: 'shared context',
    retrieval_mode: 'balanced',
    limit: 10,
  });

  assert.deepEqual(results.map(result => result.node.cid), ['commit-cid']);
});

test('queryContextDetailed durable mode excludes git commit artifacts by default', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:commit',
        cid: 'commit-cid',
        summary: 'Fix voting signals',
        content: 'Shared context maintenance via commit artifact.',
        source: 'git_commit',
      }),
      makeNode({
        id: 'context_node:roadmap',
        cid: 'roadmap-cid',
        summary: 'Created ROADMAP',
        content: 'Shared context roadmap for durable team knowledge.',
        source: 'artifact_file',
        trust: 'consensus',
        tier: 'L1',
        kind: 'decision',
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
    generateEmbedding: async () => {
      throw new Error('embedding offline');
    },
  });

  const results = await queryContextDetailed({
    query: 'shared context',
    retrieval_mode: 'durable',
    limit: 10,
  });

  assert.deepEqual(results.map(result => result.node.cid), ['roadmap-cid']);
});

test('queryContextDetailed explicit sources filter limits result set', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({ id: 'context_node:commit', cid: 'commit-cid', source: 'git_commit', summary: 'Commit item', content: 'shared context commit artifact' }),
      makeNode({ id: 'context_node:manual', cid: 'manual-cid', source: 'manual', summary: 'Manual item', content: 'shared context manual note' }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
    generateEmbedding: async () => {
      throw new Error('embedding offline');
    },
  });

  const results = await queryContextDetailed({
    query: 'shared context',
    sources: ['manual'],
    limit: 10,
  });

  assert.deepEqual(results.map(result => result.node.cid), ['manual-cid']);
});

test('resummarizeEntries previews and applies normalized summaries for git commits', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:legacy-commit',
        cid: 'legacy-commit-cid',
        source: 'git_commit',
        summary: '[shared-context-layer@9ce8548] Add',
        content: '[shared-context-layer@9ce8548] Add .gitignore for Rust build artifacts\n\nFiles changed: .gitignore',
      }),
      makeNode({
        id: 'context_node:manual',
        cid: 'manual-cid',
        source: 'manual',
        summary: 'Manual summary',
        content: 'Decision: keep the manual summary untouched.',
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const preview = await resummarizeEntries({ source: 'git_commit', limit: 10 });
  assert.equal(preview.scanned, 1);
  assert.equal(preview.changed, 1);
  assert.equal(preview.updated, 0);
  assert.equal(preview.entries[0]?.new_summary, 'Add .gitignore for Rust build artifacts');
  assert.equal(db.contextNodes[0]?.summary, '[shared-context-layer@9ce8548] Add');

  const applied = await resummarizeEntries({ source: 'git_commit', limit: 10, apply: true });
  assert.equal(applied.changed, 1);
  assert.equal(applied.updated, 1);
  assert.equal(db.contextNodes[0]?.summary, 'Add .gitignore for Rust build artifacts');
  assert.equal(db.contextNodes[1]?.summary, 'Manual summary');
});

test('getReviewQueue prioritizes low-trust and artifact-heavy entries for review', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:tentative',
        cid: 'tentative-cid',
        summary: 'todo',
        trust: 'tentative',
        source: 'manual',
      }),
      makeNode({
        id: 'context_node:commit',
        cid: 'commit-cid',
        summary: 'Fix',
        trust: 'consensus',
        source: 'git_commit',
        embedding: [],
      }),
      makeNode({
        id: 'context_node:individual',
        cid: 'individual-cid',
        summary: 'Captured workflow insight for team coordination',
        trust: 'individual',
        source: 'manual',
      }),
      makeNode({
        id: 'context_node:strong',
        cid: 'strong-cid',
        summary: 'Decision: use durable mode for broad team queries',
        trust: 'consensus',
        tier: 'L1',
        source: 'artifact_file',
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const report = await getReviewQueue({ limit: 10 });

  assert.equal(report.ok, true);
  assert.equal(report.scanned, 4);
  assert.deepEqual(report.items.map(item => item.node.cid), [
    'tentative-cid',
    'commit-cid',
    'individual-cid',
  ]);
  assert.equal(report.items[0]?.severity, 'high');
  assert.equal(report.items[0]?.recommended_action, 'review');
  assert.match(report.items[0]?.action_rationale || '', /needs human review/i);
  assert.ok(report.items[0]?.reasons.some(reason => reason.includes('tentative')));
  assert.equal(report.items[1]?.severity, 'medium');
  assert.equal(report.items[1]?.recommended_action, 'stale');
  assert.match(report.items[1]?.action_rationale || '', /retire from active retrieval/i);
  assert.ok(report.items[1]?.reasons.some(reason => reason.includes('git commit')));
  assert.equal(report.items[2]?.severity, 'medium');
  assert.equal(report.items[2]?.recommended_action, 'promote');
  assert.match(report.items[2]?.action_rationale || '', /team-level validation|promotion/i);
  assert.ok(report.items[2]?.reasons.some(reason => reason.includes('individual trust')));
});

test('getReviewQueue supports scope and source filtering', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:git-auth',
        cid: 'git-auth-cid',
        summary: 'Fix auth middleware',
        trust: 'consensus',
        source: 'git_commit',
        scope: ['auth'],
      }),
      makeNode({
        id: 'context_node:session-auth',
        cid: 'session-auth-cid',
        summary: 'Temporary auth debugging note',
        trust: 'tentative',
        source: 'agent_session',
        scope: ['auth'],
      }),
      makeNode({
        id: 'context_node:session-billing',
        cid: 'session-billing-cid',
        summary: 'Temporary billing debugging note',
        trust: 'tentative',
        source: 'agent_session',
        scope: ['billing'],
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const report = await getReviewQueue({
    limit: 10,
    scope: ['auth'],
    sources: ['agent_session'],
  });

  assert.equal(report.ok, true);
  assert.equal(report.scanned, 2);
  assert.deepEqual(report.items.map(item => item.node.cid), ['session-auth-cid']);
});

test('getReviewQueue can filter promotable endorsement candidates', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:promotable',
        cid: 'promotable-cid',
        summary: 'Decision: adopt scoped curation policies for shared context',
        trust: 'individual',
        kind: 'decision',
        tier: 'L1',
        source: 'manual',
        scope: ['shared-context-layer'],
      }),
      makeNode({
        id: 'context_node:review-only',
        cid: 'review-only-cid',
        summary: 'Useful operator note for later review',
        trust: 'individual',
        kind: 'active_work',
        tier: 'L2',
        source: 'manual',
        scope: ['shared-context-layer'],
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const report = await getReviewQueue({
    limit: 10,
    scope: ['shared-context-layer'],
    policies: ['promotable'],
    actions: ['promote'],
  });

  assert.equal(report.ok, true);
  assert.deepEqual(report.items.map(item => item.node.cid), ['promotable-cid']);
  assert.equal(report.items[0]?.curation_policy, 'promotable');
  assert.equal(report.items[0]?.recommended_action, 'promote');
});

test('getConflicts excludes support-tooling conflicts by default', async () => {
  const supportNode = makeNode({
    cid: 'support-cid',
    summary: 'Likely test noise active: 1',
    content: 'Pilot weekly report for current-week',
    scope: ['pilot', 'weekly-report'],
    source: 'manual',
  });
  const decisionNode = makeNode({
    cid: 'decision-cid',
    summary: 'Decision: keep shared memory durable and scoped',
    content: 'Shared context should prefer durable collaboration memory.',
    kind: 'decision',
    tier: 'L1',
    trust: 'consensus',
    source: 'manual',
    scope: ['shared-context-layer'],
  });
  const gotchaNode = makeNode({
    cid: 'gotcha-cid',
    summary: 'Gotcha: duplicate memory can confuse agents',
    content: 'Conflicting duplicate entries should be resolved.',
    kind: 'gotcha',
    tier: 'L3',
    trust: 'individual',
    source: 'manual',
    scope: ['shared-context-layer'],
  });

  const db = new FakeDb({
    conflictEdges: [
      {
        out_cid: supportNode.cid,
        out_content: supportNode.content,
        out_summary: supportNode.summary,
        out_tier: supportNode.tier,
        out_trust: supportNode.trust,
        out_kind: supportNode.kind,
        out_source: supportNode.source,
        out_author: supportNode.author,
        out_scope: supportNode.scope,
        out_occurred_at: supportNode.occurred_at,
        out_namespace: supportNode.namespace,
        in_cid: decisionNode.cid,
        in_content: decisionNode.content,
        in_summary: decisionNode.summary,
        in_tier: decisionNode.tier,
        in_trust: decisionNode.trust,
        in_kind: decisionNode.kind,
        in_source: decisionNode.source,
        in_author: decisionNode.author,
        in_scope: decisionNode.scope,
        in_occurred_at: decisionNode.occurred_at,
        in_namespace: decisionNode.namespace,
        similarity: 0.99,
        is_duplicate: true,
        detected_at: decisionNode.occurred_at,
      },
      {
        out_cid: decisionNode.cid,
        out_content: decisionNode.content,
        out_summary: decisionNode.summary,
        out_tier: decisionNode.tier,
        out_trust: decisionNode.trust,
        out_kind: decisionNode.kind,
        out_source: decisionNode.source,
        out_author: decisionNode.author,
        out_scope: decisionNode.scope,
        out_occurred_at: decisionNode.occurred_at,
        out_namespace: decisionNode.namespace,
        in_cid: gotchaNode.cid,
        in_content: gotchaNode.content,
        in_summary: gotchaNode.summary,
        in_tier: gotchaNode.tier,
        in_trust: gotchaNode.trust,
        in_kind: gotchaNode.kind,
        in_source: gotchaNode.source,
        in_author: gotchaNode.author,
        in_scope: gotchaNode.scope,
        in_occurred_at: gotchaNode.occurred_at,
        in_namespace: gotchaNode.namespace,
        similarity: 0.9,
        is_duplicate: false,
        detected_at: gotchaNode.occurred_at,
      },
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const filtered = await getConflicts();
  assert.deepEqual(filtered.conflicts.map(item => item.node_a.cid), ['decision-cid']);

  const full = await getConflicts({ include_support_tooling: true });
  assert.equal(full.conflicts.length, 2);
});

test('getReviewQueue supports since filtering for current actionable work', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:recent',
        cid: 'recent-cid',
        summary: 'Temporary recent operator note',
        trust: 'tentative',
        source: 'agent_session',
        occurred_at: '2026-03-28T00:00:00.000Z',
      }),
      makeNode({
        id: 'context_node:old',
        cid: 'old-cid',
        summary: 'Temporary old operator note',
        trust: 'tentative',
        source: 'agent_session',
        occurred_at: '2026-03-01T00:00:00.000Z',
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const report = await getReviewQueue({
    limit: 10,
    since: '2026-03-20T00:00:00.000Z',
  });

  assert.equal(report.ok, true);
  assert.equal(report.scanned, 1);
  assert.deepEqual(report.items.map(item => item.node.cid), ['recent-cid']);
});

test('getReviewQueue pilot mode excludes observations and test-like records', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:observation',
        cid: 'observation-cid',
        summary: 'Observation: testing the observe command',
        trust: 'tentative',
        source: 'manual',
        scope: ['observations'],
      }),
      makeNode({
        id: 'context_node:test-record',
        cid: 'test-cid',
        summary: 'Test hardening validation',
        trust: 'tentative',
        source: 'agent_session',
        scope: ['test-signals'],
      }),
      makeNode({
        id: 'context_node:real',
        cid: 'real-cid',
        summary: 'Important temporary deployment gotcha',
        trust: 'tentative',
        source: 'agent_session',
        scope: ['shared-context-layer'],
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const report = await getReviewQueue({
    limit: 10,
    pilot_mode: true,
  });

  assert.equal(report.ok, true);
  assert.deepEqual(report.items.map(item => item.node.cid), ['real-cid']);
});

test('getReviewQueue does not flag ordinary individual active work by default', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:active-work',
        cid: 'active-work-cid',
        summary: 'Implement structured telemetry and metrics endpoint',
        trust: 'individual',
        kind: 'active_work',
        tier: 'L2',
        source: 'manual',
        scope: ['shared-context-layer'],
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const report = await getReviewQueue({ limit: 10, scope: ['shared-context-layer'] });

  assert.equal(report.ok, true);
  assert.equal(report.items.length, 0);
});

test('getReviewQueue does not flag durable artifact decisions with short but meaningful summaries', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:roadmap',
        cid: 'roadmap-cid',
        summary: 'Created ROADMAP',
        trust: 'consensus',
        kind: 'decision',
        tier: 'L1',
        source: 'artifact_file',
        scope: ['shared-context-layer'],
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const report = await getReviewQueue({ limit: 10, scope: ['shared-context-layer'] });

  assert.equal(report.ok, true);
  assert.equal(report.items.length, 0);
});

test('getReviewQueue does not flag consensus L1 session decisions solely because of source', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:session-decision',
        cid: 'session-decision-cid',
        summary: 'Hardened SCL for multi-agent reliability (2026-03-25)',
        trust: 'consensus',
        kind: 'decision',
        tier: 'L1',
        source: 'agent_session',
        scope: ['shared-context-layer'],
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const report = await getReviewQueue({ limit: 10, scope: ['shared-context-layer'] });

  assert.equal(report.ok, true);
  assert.equal(report.items.length, 0);
});

test('resolveConflict does not stale discard when kept node is missing', async () => {
  const discard = makeNode({
    id: 'context_node:discard',
    cid: 'discard-cid',
    trust: 'individual',
    tier: 'L1',
    kind: 'decision',
  });
  const db = new FakeDb({ contextNodes: [discard] });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const result = await resolveConflict({
    keep: 'missing-cid',
    discard: 'discard-cid',
    author: 'tester',
  });

  assert.equal(result.success, false);
  assert.match(result.message, /Kept node not found/);
  assert.equal(discard.trust, 'individual');
});

test('getStatus excludes stale recent decisions', async () => {
  const now = new Date().toISOString();
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:active',
        cid: 'active-cid',
        tier: 'L2',
        trust: 'individual',
        kind: 'active_work',
        scope: ['shared-context-layer'],
        occurred_at: now,
      }),
      makeNode({
        id: 'context_node:live-decision',
        cid: 'decision-cid',
        tier: 'L1',
        trust: 'consensus',
        kind: 'decision',
        scope: ['shared-context-layer'],
        occurred_at: now,
      }),
      makeNode({
        id: 'context_node:stale-decision',
        cid: 'stale-decision-cid',
        tier: 'L1',
        trust: 'stale',
        kind: 'decision',
        scope: ['shared-context-layer'],
        occurred_at: now,
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const status = await getStatus({ scope: ['shared-context-layer'] });

  assert.equal(status.active_work.length, 1);
  assert.deepEqual(
    status.recent_decisions.map(node => node.cid),
    ['decision-cid']
  );
});

test('initSession excludes the requesting agent active work and git commit trace items', async () => {
  const now = new Date().toISOString();
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:arch',
        cid: 'arch-cid',
        tier: 'L0',
        trust: 'consensus',
        kind: 'architecture',
        source: 'artifact_file',
        author: 'other-agent',
        scope: ['shared-context-layer'],
        occurred_at: now,
      }),
      makeNode({
        id: 'context_node:decision',
        cid: 'decision-cid',
        tier: 'L1',
        trust: 'consensus',
        kind: 'decision',
        source: 'manual',
        author: 'other-agent',
        scope: ['shared-context-layer'],
        occurred_at: now,
      }),
      makeNode({
        id: 'context_node:commit',
        cid: 'commit-cid',
        tier: 'L1',
        trust: 'consensus',
        kind: 'decision',
        source: 'git_commit',
        author: 'other-agent',
        scope: ['shared-context-layer'],
        occurred_at: now,
      }),
      makeNode({
        id: 'context_node:self-work',
        cid: 'self-work-cid',
        tier: 'L2',
        trust: 'individual',
        kind: 'active_work',
        source: 'manual',
        author: 'agent-a',
        scope: ['shared-context-layer'],
        occurred_at: now,
      }),
      makeNode({
        id: 'context_node:other-work',
        cid: 'other-work-cid',
        tier: 'L2',
        trust: 'individual',
        kind: 'active_work',
        source: 'manual',
        author: 'agent-b',
        scope: ['shared-context-layer'],
        occurred_at: now,
      }),
      makeNode({
        id: 'context_node:work-commit',
        cid: 'work-commit-cid',
        tier: 'L2',
        trust: 'individual',
        kind: 'active_work',
        source: 'git_commit',
        author: 'agent-b',
        scope: ['shared-context-layer'],
        occurred_at: now,
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const session = await initSession({ scope: ['shared-context-layer'], agent: 'agent-a' });

  assert.deepEqual(session.architecture.map(node => node.cid), ['arch-cid']);
  assert.deepEqual(session.recent_decisions.map(node => node.cid), ['decision-cid']);
  assert.deepEqual(session.active_work.map(node => node.cid), ['other-work-cid']);
});

test('core handoff loop keeps peer context visible and durable decisions retrievable', async () => {
  const now = new Date().toISOString();
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:handoff-decision',
        cid: 'handoff-decision',
        summary: 'Use SCL handoff summaries to preserve important decisions between sessions',
        content: 'Decision: Use SCL handoff summaries to preserve important decisions between sessions.',
        tier: 'L1',
        trust: 'consensus',
        kind: 'decision',
        source: 'manual',
        author: 'agent-a',
        scope: ['shared-context-layer', 'handoff'],
        occurred_at: now,
      }),
      makeNode({
        id: 'context_node:peer-active',
        cid: 'peer-active',
        summary: 'Implement handoff flow for agent collaboration',
        content: 'Active work: Implement handoff flow for agent collaboration.',
        tier: 'L2',
        trust: 'individual',
        kind: 'active_work',
        source: 'manual',
        author: 'agent-a',
        scope: ['shared-context-layer', 'handoff'],
        occurred_at: now,
      }),
      makeNode({
        id: 'context_node:self-active',
        cid: 'self-active',
        summary: 'Agent B local scratch work',
        content: 'Active work: agent-b is exploring alternative wording for the handoff docs.',
        tier: 'L2',
        trust: 'individual',
        kind: 'active_work',
        source: 'manual',
        author: 'agent-b',
        scope: ['shared-context-layer', 'handoff'],
        occurred_at: now,
      }),
      makeNode({
        id: 'context_node:commit-noise',
        cid: 'commit-noise',
        summary: 'Refactor handoff docs',
        content: 'Refactor handoff docs',
        tier: 'L3',
        trust: 'tentative',
        kind: 'insight',
        source: 'git_commit',
        author: 'agent-a',
        scope: ['shared-context-layer', 'handoff'],
        occurred_at: now,
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
    generateEmbedding: async () => {
      throw new Error('embedding offline');
    },
  });

  const session = await initSession({
    agent: 'agent-b',
    scope: ['handoff'],
    namespace: 'default',
    access_max: 'internal',
  });

  assert.deepEqual(session.recent_decisions.map(node => node.cid), ['handoff-decision']);
  assert.deepEqual(session.active_work.map(node => node.cid), ['peer-active']);

  const results = await queryContextDetailed({
    query: 'handoff decisions for shared context',
    scope: ['handoff'],
    retrieval_mode: 'durable',
    limit: 5,
  });

  assert.equal(results[0]?.node.cid, 'handoff-decision');
  assert.equal(results.some(result => result.node.cid === 'commit-noise'), false);

  const status = await getStatus({
    namespace: 'default',
    access_max: 'internal',
    scope: ['handoff'],
  });

  assert.deepEqual(status.recent_decisions.map(node => node.cid), ['handoff-decision']);
  assert.deepEqual(status.active_work.map(node => node.cid).sort(), ['peer-active', 'self-active']);
});

test('getVotingSignals respects scope filtering', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:auth',
        cid: 'auth-cid',
        summary: 'Auth roadmap',
        trust: 'consensus',
        tier: 'L1',
        kind: 'decision',
        scope: ['auth'],
      }),
      makeNode({
        id: 'context_node:billing',
        cid: 'billing-cid',
        summary: 'Billing roadmap',
        trust: 'consensus',
        tier: 'L1',
        kind: 'decision',
        scope: ['billing'],
      }),
    ],
    contextViews: [
      { node_cid: 'auth-cid', agent: 'a1', viewed_at: '2026-03-28T00:00:00.000Z' },
      { node_cid: 'billing-cid', agent: 'a1', viewed_at: '2026-03-28T00:00:01.000Z' },
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const signals = await getVotingSignals({ scope: ['auth'], limit: 10 });

  assert.equal(signals.length, 1);
  assert.equal(signals[0]?.cid, 'auth-cid');
});

test('recordContext rejects empty content before any DB work', async () => {
  let dbCalled = false;

  __setEngineTestDeps({
    getDb: async () => {
      dbCalled = true;
      throw new Error('db should not be reached');
    },
  });

  await assert.rejects(
    () => recordContext({ content: '   ', kind: 'insight', author: 'tester' }),
    /Content is required/
  );

  assert.equal(dbCalled, false);
});

test('updateContext refuses to promote stale nodes', async () => {
  const staleNode = makeNode({
    id: 'context_node:stale',
    cid: 'stale-cid',
    trust: 'stale',
    tier: 'L1',
    kind: 'decision',
  });
  const db = new FakeDb({ contextNodes: [staleNode] });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const result = await updateContext({
    target: 'stale-cid',
    action: 'promote',
    author: 'tester',
  });

  assert.equal(result.success, false);
  assert.match(result.message, /Cannot promote a stale node/);
});

test('getRecentEntries can include stale entries for admin workflows', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({ id: 'context_node:live', cid: 'live-cid', trust: 'consensus', occurred_at: '2026-03-28T00:00:01.000Z' }),
      makeNode({ id: 'context_node:stale', cid: 'stale-cid', trust: 'stale', occurred_at: '2026-03-28T00:00:02.000Z' }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
  });

  const filtered = await getRecentEntries({ limit: 10 });
  const inclusive = await getRecentEntries({ limit: 10, include_stale: true });

  assert.deepEqual(filtered.map(entry => entry.cid), ['live-cid']);
  assert.deepEqual(inclusive.map(entry => entry.cid), ['stale-cid', 'live-cid']);
});

// --- A–C: procedure kind, guidance serve, store health, anti-condense ---

test('procedure kind records and infers L1 tier', async () => {
  const db = new FakeDb();
  __setEngineTestDeps({
    getDb: async () => db as never,
    generateEmbedding: async () => [0.1, 0.2, 0.3],
  });

  const result = await recordContext({
    content: 'Procedure: run the deploy checklist before promoting to production environments carefully.',
    kind: 'procedure',
    author: 'tester',
    source: 'manual',
    when_to_use: 'Before production deploys',
    steps: '1. Run tests\n2. Check health\n3. Promote',
    failure_modes: 'Skipping health check causes rollback storms',
    scope: ['deploy'],
  });

  assert.ok(result.cid);
  const stored = db.contextNodes.find(n => n.cid === result.cid);
  assert.ok(stored);
  assert.equal(stored!.kind, 'procedure');
  assert.equal(stored!.tier, 'L1');
  assert.equal(stored!.when_to_use, 'Before production deploys');
  assert.equal(stored!.success_count, 0);

  const policy = classifyCurationPolicy(stored!);
  // individual (L1 default is consensus actually via inferTrust) + durable source
  // L1 → consensus trust, durable kind + durable source → durable
  assert.equal(policy.policy, 'durable');
});

test('promote procedure to consensus without outcome fails outcome gate', async () => {
  const proc = makeNode({
    id: 'context_node:proc1',
    cid: 'proc-cid-1',
    kind: 'procedure',
    tier: 'L1',
    trust: 'individual',
    content: 'Procedure for rolling back failed deploys using canary health signals carefully.',
    summary: 'Rollback procedure using canary health signals',
    success_count: 0,
  });
  const db = new FakeDb({ contextNodes: [proc] });
  __setEngineTestDeps({ getDb: async () => db as never });

  const result = await updateContext({
    target: 'proc-cid-1',
    action: 'promote',
    new_trust: 'consensus',
    author: 'tester',
  });

  assert.equal(result.success, false);
  assert.match(result.message, /outcome gate|outcome=success|outcome=human/i);
  assert.equal(proc.trust, 'individual');
});

test('promote procedure to consensus with outcome success increments success_count', async () => {
  const proc = makeNode({
    id: 'context_node:proc2',
    cid: 'proc-cid-2',
    kind: 'procedure',
    tier: 'L1',
    trust: 'individual',
    content: 'Procedure for rolling back failed deploys using canary health signals carefully.',
    summary: 'Rollback procedure using canary health signals',
    success_count: 1,
  });
  const db = new FakeDb({ contextNodes: [proc] });
  __setEngineTestDeps({ getDb: async () => db as never });

  const result = await updateContext({
    target: 'proc-cid-2',
    action: 'promote',
    new_trust: 'consensus',
    outcome: 'success',
    evidence: 'https://ci.example/job/42',
    author: 'tester',
  });

  assert.equal(result.success, true);
  assert.equal(proc.trust, 'consensus');
  assert.equal(proc.success_count, 2);
  assert.match(result.message, /success_count=2/);
});

test('promote procedure tentative to individual without outcome succeeds', async () => {
  const proc = makeNode({
    id: 'context_node:proc3',
    cid: 'proc-cid-3',
    kind: 'procedure',
    tier: 'L1',
    trust: 'tentative',
    content: 'Draft procedure for database migration dry-runs before applying schema changes.',
    summary: 'DB migration dry-run procedure',
    success_count: 0,
  });
  const db = new FakeDb({ contextNodes: [proc] });
  __setEngineTestDeps({ getDb: async () => db as never });

  const result = await updateContext({
    target: 'proc-cid-3',
    action: 'promote',
    author: 'tester',
  });

  assert.equal(result.success, true);
  assert.equal(proc.trust, 'individual');
  assert.equal(proc.success_count, 0);
});

test('queryContextGuidance returns citations with cids and guidance markers', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:g1',
        cid: 'guid-cid-1',
        kind: 'procedure',
        tier: 'L1',
        trust: 'consensus',
        content: 'Procedure: always verify shared context health before long agent sessions start work.',
        summary: 'Verify store health before long agent sessions',
        when_to_use: 'Start of multi-step agent work',
        steps: '1. Call context_init\n2. Check health strip',
        scope: ['scl'],
        source: 'manual',
      }),
      makeNode({
        id: 'context_node:g2',
        cid: 'guid-cid-2',
        kind: 'decision',
        tier: 'L1',
        trust: 'consensus',
        content: 'Decision: use durable retrieval mode for agent handoffs across terminals and sessions.',
        summary: 'Use durable retrieval mode for agent handoffs',
        scope: ['scl'],
        source: 'manual',
      }),
    ],
  });

  __setEngineTestDeps({
    getDb: async () => db as never,
    generateEmbedding: async () => {
      throw new Error('force lexical');
    },
  });

  const result = await queryContextGuidance({
    query: 'agent handoff health procedure',
    limit: 5,
  });

  assert.ok(result.citations.length > 0);
  assert.ok(result.citations.every(c => c.cid && c.cid.length > 0));
  assert.match(result.guidance, /Guidance for:/);
  assert.match(result.guidance, /\[cid:/);
  assert.equal(result.matches.length, result.citations.length);
});

test('getStoreHealth returns summary_line and bounded score', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:h1',
        cid: 'h1',
        kind: 'procedure',
        tier: 'L1',
        trust: 'consensus',
        scope: ['auth'],
        source: 'manual',
      }),
      makeNode({
        id: 'context_node:h2',
        cid: 'h2',
        kind: 'insight',
        tier: 'L3',
        trust: 'tentative',
        scope: [],
        source: 'agent_session',
      }),
      makeNode({
        id: 'context_node:h3',
        cid: 'h3',
        kind: 'decision',
        tier: 'L1',
        trust: 'stale',
        scope: ['auth'],
        source: 'manual',
      }),
    ],
  });

  __setEngineTestDeps({ getDb: async () => db as never });

  const health = await getStoreHealth({ namespace: 'default' });

  assert.equal(health.namespace, 'default');
  assert.equal(health.total_active, 2);
  assert.equal(health.stale_count, 1);
  assert.equal(health.procedure_count, 1);
  assert.equal(health.unscoped_active, 1);
  assert.ok(health.health_score >= 0 && health.health_score <= 100);
  assert.match(health.summary_line, /health \d+\/100/);
  assert.match(health.summary_line, /2 active/);
  assert.match(health.summary_line, /1 procedures|1 procedure/);
});

test('initSession and getStatus include health strip', async () => {
  const db = new FakeDb({
    contextNodes: [
      makeNode({
        id: 'context_node:s1',
        cid: 's1',
        kind: 'decision',
        tier: 'L1',
        trust: 'consensus',
        scope: ['auth'],
        source: 'manual',
        occurred_at: new Date().toISOString(),
      }),
    ],
  });

  __setEngineTestDeps({ getDb: async () => db as never });

  const status = await getStatus({ namespace: 'default' });
  assert.ok(status.health);
  assert.match(status.health.summary_line, /health \d+\/100/);

  const session = await initSession({ namespace: 'default', agent: 'tester' });
  assert.ok(session.health);
  assert.match(session.health.summary_line, /health \d+\/100/);
});

test('supersede strict_preserve blocks when new content drops old claims', async () => {
  const oldNode = makeNode({
    id: 'context_node:old',
    cid: 'old-claim-cid',
    kind: 'decision',
    tier: 'L1',
    trust: 'consensus',
    content: 'We must always validate OAuth redirect URIs against an allowlist before issuing tokens to clients.',
    summary: 'Always validate OAuth redirect URIs against an allowlist before issuing tokens.',
  });
  const newNode = makeNode({
    id: 'context_node:new',
    cid: 'new-claim-cid',
    kind: 'decision',
    tier: 'L1',
    trust: 'individual',
    content: 'Use the new auth gateway for all login flows going forward across services.',
    summary: 'Use the new auth gateway for all login flows.',
  });
  const db = new FakeDb({ contextNodes: [oldNode, newNode] });
  __setEngineTestDeps({ getDb: async () => db as never });

  const result = await updateContext({
    target: 'old-claim-cid',
    action: 'supersede',
    superseded_by: 'new-claim-cid',
    author: 'tester',
    strict_preserve: true,
  });

  assert.equal(result.success, false);
  assert.match(result.message, /strict_preserve|uncovered claim/i);
  assert.equal(oldNode.trust, 'consensus');
});

test('supersede with covering content succeeds', async () => {
  const oldNode = makeNode({
    id: 'context_node:old2',
    cid: 'old-cover-cid',
    kind: 'decision',
    tier: 'L1',
    trust: 'consensus',
    content: 'We must always validate OAuth redirect URIs against an allowlist before issuing tokens to clients.',
    summary: 'Always validate OAuth redirect URIs against an allowlist before issuing tokens.',
  });
  const newNode = makeNode({
    id: 'context_node:new2',
    cid: 'new-cover-cid',
    kind: 'decision',
    tier: 'L1',
    trust: 'individual',
    content: 'We must always validate OAuth redirect URIs against an allowlist before issuing tokens to clients. Also log denials.',
    summary: 'Always validate OAuth redirect URIs against an allowlist before issuing tokens; log denials.',
  });
  const db = new FakeDb({ contextNodes: [oldNode, newNode] });
  __setEngineTestDeps({ getDb: async () => db as never });

  const result = await updateContext({
    target: 'old-cover-cid',
    action: 'supersede',
    superseded_by: 'new-cover-cid',
    author: 'tester',
    strict_preserve: true,
  });

  assert.equal(result.success, true);
  assert.equal(oldNode.trust, 'stale');
});
