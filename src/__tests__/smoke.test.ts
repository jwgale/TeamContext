import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

const PORT = 3112;
const BASE_URL = `http://127.0.0.1:${PORT}`;

async function waitForHealth(url: string, timeoutMs = 10000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Server not ready yet.
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

type JsonRpcResponse = {
  result?: any;
  error?: { code?: number; message?: string };
};

async function mcpPost(
  body: Record<string, unknown>,
  sessionId?: string
): Promise<{ json: JsonRpcResponse; sessionId?: string; contentType: string | null }> {
  const res = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
    },
    body: JSON.stringify(body),
  });

  const json = await res.json() as JsonRpcResponse;
  return {
    json,
    sessionId: res.headers.get('mcp-session-id') || sessionId || undefined,
    contentType: res.headers.get('content-type'),
  };
}

test('server smoke endpoints are reachable', async () => {
  const child = spawn('node', ['dist/server.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      SCL_PORT: String(PORT),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => {
    stdout += String(chunk);
  });
  child.stderr.on('data', chunk => {
    stderr += String(chunk);
  });

  try {
    await waitForHealth(`${BASE_URL}/health`);

    const queryResPromise = fetch(`${BASE_URL}/api/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'shared context', limit: 2, explain: true }),
    });
    const durableQueryResPromise = fetch(`${BASE_URL}/api/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'shared context', limit: 2, retrieval_mode: 'durable' }),
    });
    const resummarizeResPromise = fetch(`${BASE_URL}/api/admin/resummarize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'git_commit', limit: 5 }),
    });
    const reviewQueueResPromise = fetch(`${BASE_URL}/api/review-queue?limit=5&scope=shared-context-layer&exclude_sources=git_commit`);
    const pilotSummaryResPromise = fetch(`${BASE_URL}/api/pilot-summary`);
    const pilotChecklistResPromise = fetch(`${BASE_URL}/api/pilot-checklist`);
    const pilotHistoryResPromise = fetch(`${BASE_URL}/api/pilot-history?limit=6`);
    const pilotMetricsResPromise = fetch(`${BASE_URL}/api/pilot-metrics`);
    const pilotTrendsResPromise = fetch(`${BASE_URL}/api/pilot-trends`);
    const teamPilotSummaryResPromise = fetch(`${BASE_URL}/api/team-pilot-summary`);
    const pilotHotspotsResPromise = fetch(`${BASE_URL}/api/pilot-hotspots`);
    const pilotCleanupCandidatesResPromise = fetch(`${BASE_URL}/api/pilot-cleanup-candidates`);
    const pilotOperatorDigestResPromise = fetch(`${BASE_URL}/api/pilot-operator-digest`);
    const pilotSignalsResPromise = fetch(`${BASE_URL}/api/pilot-signals`);
    const pilotRetrospectiveResPromise = fetch(`${BASE_URL}/api/pilot-retrospective?scope=shared-context-layer`);
    const namespacesResPromise = fetch(`${BASE_URL}/api/namespaces`);
    const addNamespaceResPromise = fetch(`${BASE_URL}/api/namespaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        namespace: 'smoke-test',
        description: 'Smoke test namespace',
        owner: 'smoke-test',
        default_access: 'internal',
        max_access: 'confidential',
      }),
    });
    const governanceSummaryResPromise = fetch(`${BASE_URL}/api/governance-summary`);
    const governanceAuditResPromise = fetch(`${BASE_URL}/api/governance-audit`);
    const retentionSummaryResPromise = fetch(`${BASE_URL}/api/retention-summary`);
    const auditReportResPromise = fetch(`${BASE_URL}/api/audit-report?days=14`);
    const pilotWeeklyReportResPromise = fetch(`${BASE_URL}/api/pilot-weekly-report?week=test-week&scope=shared-context-layer`);
    const pilotWeeklyRenderResPromise = fetch(`${BASE_URL}/api/pilot-weekly-report/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        week: 'test-week',
        scope: 'shared-context-layer',
        observations: ['preview observation'],
        next_priorities: ['preview priority'],
      }),
    });
    const pilotWeeklyRecordResPromise = fetch(`${BASE_URL}/api/pilot-weekly-report/record`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        week: 'test-week',
        scope: 'shared-context-layer',
        author: 'smoke-test',
        observations: ['smoke observation one', 'smoke observation two'],
        next_priorities: ['priority one', 'priority two'],
      }),
    });
    const pilotObservationResPromise = fetch(`${BASE_URL}/api/pilot-observation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        author: 'smoke-test',
        category: 'helped',
        note: 'SCL reduced repeated investigation during smoke verification.',
        scope: ['shared-context-layer'],
      }),
    });
    const reviewActionResPromise = fetch(`${BASE_URL}/api/review-queue/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const promoteAdminResPromise = fetch(`${BASE_URL}/api/admin/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const restrictedDefaultRecordResPromise = fetch(`${BASE_URL}/api/record`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        author: 'smoke-test',
        kind: 'decision',
        source: 'manual',
        access: 'restricted',
        content: 'Restricted write should not be allowed in default namespace.',
      }),
    });

    const [healthRes, doctorRes, metricsRes, hygieneRes, queryRes, durableQueryRes, resummarizeRes, reviewQueueRes, pilotSummaryRes, pilotChecklistRes, pilotHistoryRes, pilotMetricsRes, pilotTrendsRes, teamPilotSummaryRes, pilotHotspotsRes, pilotCleanupCandidatesRes, pilotOperatorDigestRes, pilotSignalsRes, pilotRetrospectiveRes, namespacesRes, addNamespaceRes, governanceSummaryRes, governanceAuditRes, retentionSummaryRes, auditReportRes, pilotWeeklyReportRes, pilotWeeklyRenderRes, pilotWeeklyRecordRes, pilotObservationRes, reviewActionRes, promoteAdminRes, restrictedDefaultRecordRes] = await Promise.all([
      fetch(`${BASE_URL}/health`),
      fetch(`${BASE_URL}/api/doctor`),
      fetch(`${BASE_URL}/api/metrics`),
      fetch(`${BASE_URL}/api/hygiene`),
      queryResPromise,
      durableQueryResPromise,
      resummarizeResPromise,
      reviewQueueResPromise,
      pilotSummaryResPromise,
      pilotChecklistResPromise,
      pilotHistoryResPromise,
      pilotMetricsResPromise,
      pilotTrendsResPromise,
      teamPilotSummaryResPromise,
      pilotHotspotsResPromise,
      pilotCleanupCandidatesResPromise,
      pilotOperatorDigestResPromise,
      pilotSignalsResPromise,
      pilotRetrospectiveResPromise,
      namespacesResPromise,
      addNamespaceResPromise,
      governanceSummaryResPromise,
      governanceAuditResPromise,
      retentionSummaryResPromise,
      auditReportResPromise,
      pilotWeeklyReportResPromise,
      pilotWeeklyRenderResPromise,
      pilotWeeklyRecordResPromise,
      pilotObservationResPromise,
      reviewActionResPromise,
      promoteAdminResPromise,
      restrictedDefaultRecordResPromise,
    ]);

    assert.equal(healthRes.status, 200);
    assert.equal(doctorRes.status, 200);
    assert.equal(metricsRes.status, 200);
    assert.equal(hygieneRes.status, 200);
    assert.equal(queryRes.status, 200);
    assert.equal(durableQueryRes.status, 200);
    assert.equal(resummarizeRes.status, 200);
    assert.equal(reviewQueueRes.status, 200);
    assert.equal(pilotSummaryRes.status, 200);
    assert.equal(pilotChecklistRes.status, 200);
    assert.equal(pilotHistoryRes.status, 200);
    assert.equal(pilotMetricsRes.status, 200);
    assert.equal(pilotTrendsRes.status, 200);
    assert.equal(teamPilotSummaryRes.status, 200);
    assert.equal(pilotHotspotsRes.status, 200);
    assert.equal(pilotCleanupCandidatesRes.status, 200);
    assert.equal(pilotOperatorDigestRes.status, 200);
    assert.equal(pilotSignalsRes.status, 200);
    assert.equal(pilotRetrospectiveRes.status, 200);
    assert.equal(namespacesRes.status, 200);
    assert.equal(addNamespaceRes.status, 200);
    assert.equal(governanceSummaryRes.status, 200);
    assert.equal(governanceAuditRes.status, 200);
    assert.equal(retentionSummaryRes.status, 200);
    assert.equal(auditReportRes.status, 200);
    assert.equal(pilotWeeklyReportRes.status, 200);
    assert.equal(pilotWeeklyRenderRes.status, 200);
    assert.equal(pilotWeeklyRecordRes.status, 200);
    assert.equal(pilotObservationRes.status, 200);
    assert.equal(reviewActionRes.status, 400);
    assert.equal(promoteAdminRes.status, 400);
    assert.equal(restrictedDefaultRecordRes.status, 500);

    const health = await healthRes.json() as { status: string; version: string };
    const doctor = await doctorRes.json() as { ok: boolean; checks: { db: { ok: boolean }; ollama: { ok: boolean } } };
    const metrics = await metricsRes.json() as { ok: boolean; counters: Record<string, number> };
    const hygiene = await hygieneRes.json() as {
      ok: boolean;
      sampled_entries: number;
      stale_prone_entries_active?: number;
      promotable_entries_active?: number;
      stale_prone_cids_active?: string[];
      promotable_cids_active?: string[];
    };
    const query = await queryRes.json() as { ok: boolean; results: unknown[]; explain: Array<{ curation_policy?: string; policy_rationale?: string }> };
    const durableQuery = await durableQueryRes.json() as { ok: boolean; results: unknown[] };
    const resummarize = await resummarizeRes.json() as { ok: boolean; scanned: number; entries: unknown[] };
    const reviewQueue = await reviewQueueRes.json() as { ok: boolean; scanned: number; items: Array<{ severity?: string; action_rationale?: string }> };
    const pilotSummary = await pilotSummaryRes.json() as {
      ok: boolean;
      review_queue: { items: unknown[] };
      review_queue_backlog: number;
      promotable_queue: { items: unknown[] };
      active_authors: number;
      active_scopes: number;
      latest_weekly_report: null | {
        cid: string;
        summary: string;
        occurred_at: string;
        age_days: number;
        freshness: string;
      };
    };
    const pilotChecklist = await pilotChecklistRes.json() as {
      ok: boolean;
      items: Array<{ id: string; label: string; status: string; detail: string }>;
    };
    const pilotHistory = await pilotHistoryRes.json() as {
      ok: boolean;
      entries: unknown[];
    };
    const pilotMetrics = await pilotMetricsRes.json() as {
      ok: boolean;
      evidence_total: number;
      evidence_last_14d: number;
      weekly_reports_total: number;
      weekly_reports_last_14d: number;
      observations_total: number;
      observations_last_14d: number;
      counters: Record<string, number>;
    };
    const pilotTrends = await pilotTrendsRes.json() as {
      ok: boolean;
      windows: { last_7d: { evidence: number }; previous_7d: { evidence: number } };
      deltas: { evidence_7d_vs_prev_7d: number };
      activity: { active_authors_last_14d: number };
      pressure: { review_queue: number };
    };
    const teamPilotSummary = await teamPilotSummaryRes.json() as {
      ok: boolean;
      status: string;
      rationale: string[];
      recommended_next_steps: string[];
      activity: { active_authors_last_14d: number };
      pressure: { review_queue: number };
      trends: { evidence_7d_vs_prev_7d: number };
    };
    const pilotHotspots = await pilotHotspotsRes.json() as {
      ok: boolean;
      stale_prone_by_scope: Array<{ scope: string; count: number }>;
      likely_test_by_source: Array<{ source: string; count: number }>;
      active_entries_by_author: Array<{ author: string; count: number }>;
      review_queue_by_scope: Array<{ scope: string; count: number }>;
    };
    const pilotCleanupCandidates = await pilotCleanupCandidatesRes.json() as {
      ok: boolean;
      likely_test: Array<{ cid: string; summary: string }>;
      stale_prone: Array<{ cid: string; summary: string }>;
    };
    const pilotOperatorDigest = await pilotOperatorDigestRes.json() as {
      ok: boolean;
      generated_at: string;
      team_status: { status: string };
      hotspots: { stale_prone_by_scope: Array<{ scope: string; count: number }> };
      cleanup_candidates: { likely_test: Array<{ cid: string; summary: string }> };
      review_candidates: Array<{ cid: string; summary: string; recommended_action: string; severity: string }>;
    };
    const pilotSignals = await pilotSignalsRes.json() as {
      ok: boolean;
      last_14d: Record<string, number>;
      recent_observations: Array<{ cid: string; summary: string }>;
    };
    const pilotRetrospective = await pilotRetrospectiveRes.json() as {
      ok: boolean;
      generated_at: string;
      content: string;
    };
    const namespaces = await namespacesRes.json() as {
      ok: boolean;
      namespaces: Array<{ namespace: string; count: number }>;
      registry: Array<{ namespace: string; description: string | null; owner: string | null }>;
    };
    const addNamespace = await addNamespaceRes.json() as { ok: boolean };
    const governanceSummary = await governanceSummaryRes.json() as {
      ok: boolean;
      namespaces: Array<{ namespace: string; count: number }>;
      namespace_roots: Array<{ root: string; namespaces: number; entries: number }>;
      registry: Array<{ namespace: string; owner: string | null; default_access: string | null; max_access: string | null }>;
      access_levels: Array<{ access_level: string; count: number }>;
      namespace_access_matrix: Array<{ namespace: string; access_level: string; count: number }>;
    };
    const governanceAudit = await governanceAuditRes.json() as {
      ok: boolean;
      issues: string[];
      namespaces_in_use: number;
      registered_namespaces: number;
    };
    const retentionSummary = await retentionSummaryRes.json() as {
      ok: boolean;
      expired_entries: number;
      stale_entries_older_than_30d: number;
      stale_entries_older_than_90d: number;
    };
    const auditReport = await auditReportRes.json() as {
      ok: boolean;
      window_days: number;
      operations: Array<{ operation: string; count: number }>;
      engineers: Array<{ engineer: string; count: number }>;
      recent_activity: Array<{ timestamp: string; operation: string; engineer: string }>;
    };
    const pilotWeeklyReport = await pilotWeeklyReportRes.json() as {
      ok: boolean;
      week: string;
      scope: string;
      content: string;
    };
    const pilotWeeklyRender = await pilotWeeklyRenderRes.json() as {
      ok: boolean;
      week: string;
      scope: string;
      content: string;
    };
    const pilotWeeklyRecord = await pilotWeeklyRecordRes.json() as {
      ok: boolean;
      cid: string;
      week: string;
      scope: string;
      content: string;
      conflicts: number;
      warnings: string[];
    };
    const pilotObservation = await pilotObservationRes.json() as {
      ok: boolean;
      cid: string;
      category: string;
      warnings: string[];
    };
    const reviewAction = await reviewActionRes.json() as { error: string };
    const promoteAdmin = await promoteAdminRes.json() as { error: string };

    const initMcp = await mcpPost({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'smoke-test', version: '1.0.0' },
      },
    });
    assert.equal(initMcp.contentType?.includes('application/json'), true);
    assert.equal(initMcp.json.error, undefined);
    assert.ok(initMcp.json.result);
    assert.ok(initMcp.sessionId);

    const mcpSessionId = initMcp.sessionId!;

    const listToolsMcp = await mcpPost({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    }, mcpSessionId);
    assert.equal(listToolsMcp.contentType?.includes('application/json'), true);
    assert.equal(listToolsMcp.json.error, undefined);
    const toolNames = ((listToolsMcp.json.result?.tools || []) as Array<{ name: string }>).map(tool => tool.name);
    assert.ok(toolNames.includes('context_record'));
    assert.ok(toolNames.includes('context_query'));
    assert.ok(toolNames.includes('context_status'));
    assert.ok(toolNames.includes('context_init'));
    assert.ok(toolNames.includes('context_update'));

    const recordMcp = await mcpPost({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'context_record',
        arguments: {
          author: 'mcp-smoke',
          kind: 'decision',
          source: 'manual',
          content: 'Decision: use shared context handoff summaries so agent sessions can collaborate more effectively.',
          scope: ['shared-context-layer', 'mcp-smoke'],
        },
      },
    }, mcpSessionId);
    const recordText = recordMcp.json.result?.content?.[0]?.text || '';
    assert.match(recordText, /Context recorded\. CID:/);
    const recordedCid = String(recordText.match(/CID:\s+([a-f0-9]+)/)?.[1] || '');
    assert.ok(recordedCid.length > 0);

    const queryMcp = await mcpPost({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'context_query',
        arguments: {
          query: 'shared context handoff summaries',
          scope: ['mcp-smoke'],
          retrieval_mode: 'durable',
          limit: 3,
          explain: true,
        },
      },
    }, mcpSessionId);
    const queryText = queryMcp.json.result?.content?.[0]?.text || '';
    assert.match(queryText, /Found \d+ results:/);
    assert.match(queryText, /shared context handoff summaries/i);

    const statusMcp = await mcpPost({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'context_status',
        arguments: {
          scope: ['mcp-smoke'],
        },
      },
    }, mcpSessionId);
    const statusText = statusMcp.json.result?.content?.[0]?.text || '';
    assert.match(statusText, /Recent Decisions/);
    assert.match(statusText, /shared context handoff summaries/i);

    const initSessionMcp = await mcpPost({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'context_init',
        arguments: {
          agent: 'mcp-smoke',
          scope: ['mcp-smoke'],
        },
      },
    }, mcpSessionId);
    const initText = initSessionMcp.json.result?.content?.[0]?.text || '';
    assert.match(initText, /Shared Context — Session Init/);
    assert.match(initText, /Recent Decisions/);
    assert.match(initText, /shared context handoff summaries/i);

    const updateMcp = await mcpPost({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'context_update',
        arguments: {
          target: recordedCid,
          action: 'stale',
          author: 'mcp-smoke',
          reason: 'cleanup smoke test context',
        },
      },
    }, mcpSessionId);
    const updateText = updateMcp.json.result?.content?.[0]?.text || '';
    assert.match(updateText, /marked stale|stale/i);

    assert.equal(health.status, 'ok');
    assert.equal(doctor.ok, true);
    assert.equal(doctor.checks.db.ok, true);
    assert.equal(doctor.checks.ollama.ok, true);
    assert.equal(metrics.ok, true);
    assert.equal(hygiene.ok, true);
    assert.equal(query.ok, true);
    assert.equal(durableQuery.ok, true);
    assert.equal(resummarize.ok, true);
    assert.equal(reviewQueue.ok, true);
    assert.equal(pilotSummary.ok, true);
    assert.equal(pilotChecklist.ok, true);
    assert.equal(pilotHistory.ok, true);
    assert.equal(pilotMetrics.ok, true);
    assert.equal(pilotTrends.ok, true);
    assert.equal(teamPilotSummary.ok, true);
    assert.equal(pilotHotspots.ok, true);
    assert.equal(pilotCleanupCandidates.ok, true);
    assert.equal(pilotOperatorDigest.ok, true);
    assert.equal(pilotSignals.ok, true);
    assert.equal(pilotRetrospective.ok, true);
    assert.equal(namespaces.ok, true);
    assert.equal(addNamespace.ok, true);
    assert.equal(governanceSummary.ok, true);
    assert.equal(pilotWeeklyReport.ok, true);
    assert.equal(pilotWeeklyRender.ok, true);
    assert.equal(pilotWeeklyRecord.ok, true);
    assert.ok(Array.isArray(query.results));
    assert.ok(Array.isArray(query.explain));
    if (query.explain[0]) {
      assert.ok(['durable', 'promotable', 'review_only', 'stale_prone'].includes(query.explain[0].curation_policy || ''));
      assert.ok(typeof query.explain[0].policy_rationale === 'string');
    }
    assert.ok(Array.isArray(durableQuery.results));
    assert.ok(Array.isArray(resummarize.entries));
    assert.ok(Array.isArray(reviewQueue.items));
    assert.ok(Array.isArray(pilotSummary.review_queue.items));
    assert.ok(Array.isArray(pilotChecklist.items));
    assert.ok(Array.isArray(pilotHistory.entries));
    assert.ok(typeof pilotMetrics.evidence_total === 'number');
    assert.ok(typeof pilotMetrics.weekly_reports_total === 'number');
    assert.ok(typeof pilotMetrics.observations_total === 'number');
    assert.ok(typeof pilotMetrics.counters.records_created === 'number');
    assert.ok(typeof pilotTrends.windows.last_7d.evidence === 'number');
    assert.ok(typeof pilotTrends.windows.previous_7d.evidence === 'number');
    assert.ok(typeof pilotTrends.deltas.evidence_7d_vs_prev_7d === 'number');
    assert.ok(typeof pilotTrends.activity.active_authors_last_14d === 'number');
    assert.ok(typeof pilotTrends.pressure.review_queue === 'number');
    assert.ok(['healthy', 'watch', 'at_risk'].includes(teamPilotSummary.status));
    assert.ok(Array.isArray(teamPilotSummary.rationale));
    assert.ok(Array.isArray(teamPilotSummary.recommended_next_steps));
    assert.ok(typeof teamPilotSummary.activity.active_authors_last_14d === 'number');
    assert.ok(typeof teamPilotSummary.pressure.review_queue === 'number');
    assert.ok(typeof teamPilotSummary.trends.evidence_7d_vs_prev_7d === 'number');
    assert.ok(Array.isArray(pilotHotspots.stale_prone_by_scope));
    assert.ok(Array.isArray(pilotHotspots.likely_test_by_source));
    assert.ok(Array.isArray(pilotHotspots.active_entries_by_author));
    assert.ok(Array.isArray(pilotHotspots.review_queue_by_scope));
    assert.ok(Array.isArray(pilotCleanupCandidates.likely_test));
    assert.ok(Array.isArray(pilotCleanupCandidates.stale_prone));
    assert.ok(typeof pilotOperatorDigest.generated_at === 'string');
    assert.ok(['healthy', 'watch', 'at_risk'].includes(pilotOperatorDigest.team_status.status));
    assert.ok(Array.isArray(pilotOperatorDigest.hotspots.stale_prone_by_scope));
    assert.ok(Array.isArray(pilotOperatorDigest.cleanup_candidates.likely_test));
    assert.ok(Array.isArray(pilotOperatorDigest.review_candidates));
    assert.ok(typeof pilotSignals.last_14d.helped === 'number');
    assert.ok(Array.isArray(pilotSignals.recent_observations));
    assert.ok(typeof pilotRetrospective.generated_at === 'string');
    assert.match(pilotRetrospective.content, /Pilot retrospective for shared-context-layer/);
    assert.ok(Array.isArray(namespaces.namespaces));
    assert.ok(Array.isArray(namespaces.registry));
    assert.ok(Array.isArray(governanceSummary.namespaces));
    assert.ok(Array.isArray(governanceSummary.namespace_roots));
    assert.ok(Array.isArray(governanceSummary.registry));
    assert.ok(Array.isArray(governanceSummary.access_levels));
    assert.ok(Array.isArray(governanceSummary.namespace_access_matrix));
    assert.ok(governanceSummary.namespaces.some(item => item.namespace === 'default'));
    assert.equal(governanceAudit.ok, true);
    assert.ok(Array.isArray(governanceAudit.issues));
    assert.ok(typeof governanceAudit.namespaces_in_use === 'number');
    assert.ok(typeof governanceAudit.registered_namespaces === 'number');
    assert.equal(retentionSummary.ok, true);
    assert.ok(typeof retentionSummary.expired_entries === 'number');
    assert.ok(typeof retentionSummary.stale_entries_older_than_30d === 'number');
    assert.ok(typeof retentionSummary.stale_entries_older_than_90d === 'number');
    assert.equal(auditReport.ok, true);
    assert.ok(typeof auditReport.window_days === 'number');
    assert.ok(Array.isArray(auditReport.operations));
    assert.ok(Array.isArray(auditReport.engineers));
    assert.ok(Array.isArray(auditReport.recent_activity));
    assert.equal(pilotWeeklyReport.week, 'test-week');
    assert.equal(pilotWeeklyReport.scope, 'shared-context-layer');
    assert.match(pilotWeeklyReport.content, /Pilot weekly report for test-week/);
    assert.equal(pilotWeeklyRender.week, 'test-week');
    assert.equal(pilotWeeklyRender.scope, 'shared-context-layer');
    assert.match(pilotWeeklyRender.content, /- preview observation/);
    assert.match(pilotWeeklyRender.content, /- preview priority/);
    assert.equal(pilotWeeklyRecord.week, 'test-week');
    assert.equal(pilotWeeklyRecord.scope, 'shared-context-layer');
    assert.match(pilotWeeklyRecord.content, /Pilot weekly report for test-week/);
    assert.match(pilotWeeklyRecord.content, /- smoke observation one/);
    assert.match(pilotWeeklyRecord.content, /- priority one/);
    assert.ok(typeof pilotWeeklyRecord.cid === 'string' && pilotWeeklyRecord.cid.length > 0);
    assert.equal(typeof pilotWeeklyRecord.conflicts, 'number');
    assert.ok(Array.isArray(pilotWeeklyRecord.warnings));
    assert.equal(pilotObservation.ok, true);
    assert.equal(pilotObservation.category, 'helped');
    assert.ok(typeof pilotObservation.cid === 'string' && pilotObservation.cid.length > 0);
    assert.ok(typeof pilotSummary.review_queue_backlog === 'number');
    assert.ok(Array.isArray(pilotSummary.promotable_queue.items));
    if (pilotSummary.latest_weekly_report) {
      assert.ok(typeof pilotSummary.latest_weekly_report.cid === 'string');
      assert.ok(['fresh', 'aging', 'stale', 'missing'].includes(pilotSummary.latest_weekly_report.freshness));
    }
    assert.ok(typeof hygiene.sampled_entries === 'number');
    assert.ok(typeof hygiene.stale_prone_entries_active === 'number');
    assert.ok(typeof hygiene.promotable_entries_active === 'number');
    assert.ok(Array.isArray(hygiene.stale_prone_cids_active));
    assert.ok(Array.isArray(hygiene.promotable_cids_active));
    assert.ok(typeof metrics.counters.doctor_checks === 'number');
    assert.ok(typeof reviewQueue.scanned === 'number');
    assert.ok(typeof pilotSummary.active_authors === 'number');
    assert.ok(typeof pilotSummary.active_scopes === 'number');
    if (reviewQueue.items[0]) {
      assert.ok(['low', 'medium', 'high'].includes(reviewQueue.items[0].severity || ''));
      assert.ok(typeof reviewQueue.items[0].action_rationale === 'string');
    }
    if (pilotChecklist.items[0]) {
      assert.ok(['pass', 'warn', 'fail'].includes(pilotChecklist.items[0].status));
      assert.ok(typeof pilotChecklist.items[0].detail === 'string');
    }
    assert.match(reviewAction.error, /target is required/);
    assert.match(promoteAdmin.error, /cids array is required/);

    const namespacesAfterAddRes = await fetch(`${BASE_URL}/api/namespaces`);
    assert.equal(namespacesAfterAddRes.status, 200);
    const namespacesAfterAdd = await namespacesAfterAddRes.json() as {
      ok: boolean;
      registry: Array<{ namespace: string; default_access: string | null; max_access: string | null }>;
    };
    assert.equal(namespacesAfterAdd.ok, true);
    assert.ok(namespacesAfterAdd.registry.some(item => item.namespace === 'smoke-test'));
    assert.ok(namespacesAfterAdd.registry.some(item => item.namespace === 'smoke-test' && item.default_access === 'internal' && item.max_access === 'confidential'));

    const deleteNamespaceRes = await fetch(`${BASE_URL}/api/namespaces?namespace=smoke-test`, {
      method: 'DELETE',
    });
    assert.equal(deleteNamespaceRes.status, 200);
    const deleteNamespace = await deleteNamespaceRes.json() as { ok: boolean; removed: boolean };
    assert.equal(deleteNamespace.ok, true);
    assert.equal(deleteNamespace.removed, true);
  } finally {
    child.kill('SIGINT');
    await new Promise(resolve => child.once('exit', resolve));
    if (child.exitCode && child.exitCode !== 0) {
      throw new Error(`Smoke server exited with code ${child.exitCode}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`);
    }
  }
});
