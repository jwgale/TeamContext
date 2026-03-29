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

    const [healthRes, doctorRes, metricsRes, hygieneRes, queryRes, durableQueryRes, resummarizeRes, reviewQueueRes, pilotSummaryRes, pilotChecklistRes, pilotHistoryRes, pilotMetricsRes, pilotWeeklyReportRes, pilotWeeklyRenderRes, pilotWeeklyRecordRes, reviewActionRes, promoteAdminRes] = await Promise.all([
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
      pilotWeeklyReportResPromise,
      pilotWeeklyRenderResPromise,
      pilotWeeklyRecordResPromise,
      reviewActionResPromise,
      promoteAdminResPromise,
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
    assert.equal(pilotWeeklyReportRes.status, 200);
    assert.equal(pilotWeeklyRenderRes.status, 200);
    assert.equal(pilotWeeklyRecordRes.status, 200);
    assert.equal(reviewActionRes.status, 400);
    assert.equal(promoteAdminRes.status, 400);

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
    const reviewAction = await reviewActionRes.json() as { error: string };
    const promoteAdmin = await promoteAdminRes.json() as { error: string };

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
  } finally {
    child.kill('SIGINT');
    await new Promise(resolve => child.once('exit', resolve));
    if (child.exitCode && child.exitCode !== 0) {
      throw new Error(`Smoke server exited with code ${child.exitCode}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`);
    }
  }
});
