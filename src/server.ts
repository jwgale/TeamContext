// Shared Context Layer — MCP Server
// Exposes 6 tools: context_record, context_query, context_status, context_init,
// context_update, context_conflicts
// over streamable HTTP transport for LAN access

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer, IncomingMessage, ServerResponse } from 'http';
import { z } from 'zod';
import { getDb, initSchema } from './db.js';
import { DateTime } from 'surrealdb';
import {
  recordContext,
  queryContext,
  queryContextDetailed,
  queryContextGuidance,
  getStatus,
  initSession,
  updateContext,
  getConflicts,
  resolveConflict,
  scanConflicts,
  getRecentEntries,
  getVotingSignals,
  getReviewQueue,
  classifyCurationPolicy,
  isLikelyPilotNoise,
  resummarizeEntries,
  loadAliases,
  addAlias,
  removeAlias,
  listAliases,
  listNamespaces,
  addNamespace,
  removeNamespace,
  listNamespaceRegistry,
  type Kind,
  type Tier,
  type Trust,
  type Source,
  type AccessLevel,
  type UpdateAction,
  type PromoteOutcome,
} from './engine.js';
import { getMetricsSnapshot, incrementCounter, logError, logInfo } from './telemetry.js';

const PORT = parseInt(process.env.SCL_PORT || '3100', 10);
const HOST = process.env.SCL_HOST || '0.0.0.0';
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';

function validateStartupConfig(): void {
  const requiredUrls = [
    process.env.SURREAL_URL || 'http://127.0.0.1:8000',
    OLLAMA_URL,
  ];

  for (const rawUrl of requiredUrls) {
    try {
      new URL(rawUrl);
    } catch {
      throw new Error(`Invalid URL in configuration: ${rawUrl}`);
    }
  }

  if (!Number.isInteger(PORT) || PORT <= 0 || PORT > 65535) {
    throw new Error(`Invalid SCL_PORT: ${process.env.SCL_PORT || '3100'}`);
  }
}

async function runDoctor(): Promise<{
  ok: boolean;
  version: string;
  checks: {
    db: { ok: boolean; message?: string };
    ollama: { ok: boolean; message?: string };
  };
  metrics: ReturnType<typeof getMetricsSnapshot>;
}> {
  incrementCounter('doctor_checks');

  const checks = {
    db: { ok: false, message: '' },
    ollama: { ok: false, message: '' },
  };

  try {
    const db = await getDb();
    await db.query('RETURN 1');
    checks.db.ok = true;
    checks.db.message = 'ok';
  } catch (err) {
    checks.db.message = (err as Error).message;
  }

  try {
    const response = await fetch(`${OLLAMA_URL}/api/tags`);
    if (!response.ok) {
      checks.ollama.message = `HTTP ${response.status}`;
    } else {
      checks.ollama.ok = true;
      checks.ollama.message = 'ok';
    }
  } catch (err) {
    checks.ollama.message = (err as Error).message;
  }

  return {
    ok: checks.db.ok && checks.ollama.ok,
    version: '0.3.0',
    checks,
    metrics: getMetricsSnapshot(),
  };
}

async function runGovernanceSummary(): Promise<{
  ok: boolean;
  namespaces: Array<{ namespace: string; count: number }>;
  namespace_roots: Array<{ root: string; namespaces: number; entries: number }>;
  registry: Array<{
    namespace: string;
    description: string | null;
    owner: string | null;
    default_access: AccessLevel | null;
    max_access: AccessLevel | null;
  }>;
  access_levels: Array<{ access_level: string; count: number }>;
  namespace_access_matrix: Array<{ namespace: string; access_level: string; count: number }>;
}> {
  const db = await getDb();
  const namespaces = await listNamespaces();
  const registry = await listNamespaceRegistry();

  const [accessRows] = await db.query<[Array<{ access_level?: string; count?: number }> ]>(
    `SELECT access_level, count() AS count FROM context_node GROUP BY access_level ORDER BY count DESC`
  );
  const [matrixRows] = await db.query<[Array<{ namespace?: string; access_level?: string; count?: number }> ]>(
    `SELECT namespace, access_level, count() AS count FROM context_node GROUP BY namespace, access_level ORDER BY namespace, access_level`
  );
  const mergedMatrix = new Map<string, number>();
  for (const row of matrixRows || []) {
    const namespace = (row.namespace || 'default').trim().toLowerCase() || 'default';
    const accessLevel = row.access_level || 'internal';
    const key = `${namespace}::${accessLevel}`;
    mergedMatrix.set(key, (mergedMatrix.get(key) || 0) + (row.count || 0));
  }

  const rootCounts = new Map<string, { namespaces: Set<string>; entries: number }>();
  for (const item of namespaces) {
    const root = item.namespace.split(':')[0] || 'default';
    const existing = rootCounts.get(root) || { namespaces: new Set<string>(), entries: 0 };
    existing.namespaces.add(item.namespace);
    existing.entries += item.count;
    rootCounts.set(root, existing);
  }
  for (const item of registry) {
    const root = item.namespace.split(':')[0] || 'default';
    const existing = rootCounts.get(root) || { namespaces: new Set<string>(), entries: 0 };
    existing.namespaces.add(item.namespace);
    rootCounts.set(root, existing);
  }

  return {
    ok: true,
    namespaces,
    namespace_roots: [...rootCounts.entries()]
      .map(([root, info]) => ({ root, namespaces: info.namespaces.size, entries: info.entries }))
      .sort((a, b) => b.entries - a.entries || a.root.localeCompare(b.root)),
    registry,
    access_levels: (accessRows || []).map(row => ({
      access_level: row.access_level || 'internal',
      count: row.count || 0,
    })),
    namespace_access_matrix: [...mergedMatrix.entries()].map(([key, count]) => {
      const [namespace, access_level] = key.split('::');
      return { namespace, access_level, count };
    }),
  };
}

async function runGovernanceAudit(): Promise<{
  ok: boolean;
  generated_at: string;
  issues: string[];
  namespaces_in_use: number;
  registered_namespaces: number;
  unregistered_namespaces: string[];
  namespaces_without_owner: string[];
  default_namespace_sensitive_entries: number;
}> {
  const db = await getDb();
  const namespaces = await listNamespaces();
  const registry = await listNamespaceRegistry();
  const registered = new Set(registry.map(item => item.namespace));
  const unregistered = namespaces
    .map(item => item.namespace)
    .filter(namespace => namespace !== 'default' && !registered.has(namespace));
  const namespacesWithoutOwner = registry.filter(item => !item.owner).map(item => item.namespace);
  const [rows] = await db.query<[Array<{ count?: number }> ]>(
    `SELECT count() AS count FROM context_node WHERE namespace = 'default' AND access_level IN ['confidential', 'restricted'] GROUP ALL`
  );
  const defaultSensitive = rows?.[0]?.count || 0;

  const issues: string[] = [];
  if (unregistered.length > 0) issues.push(`${unregistered.length} namespace(s) are in use without a registry policy`);
  if (namespacesWithoutOwner.length > 0) issues.push(`${namespacesWithoutOwner.length} registered namespace(s) do not have an owner`);
  if (defaultSensitive > 0) issues.push(`${defaultSensitive} confidential or restricted entr${defaultSensitive === 1 ? 'y is' : 'ies are'} stored in the default namespace`);
  if (issues.length === 0) issues.push('No governance issues detected in current namespace and access policy checks');

  return {
    ok: true,
    generated_at: new Date().toISOString(),
    issues,
    namespaces_in_use: namespaces.length,
    registered_namespaces: registry.length,
    unregistered_namespaces: unregistered,
    namespaces_without_owner: namespacesWithoutOwner,
    default_namespace_sensitive_entries: defaultSensitive,
  };
}

async function runRetentionSummary(): Promise<{
  ok: boolean;
  generated_at: string;
  expired_entries: number;
  stale_entries_older_than_30d: number;
  stale_entries_older_than_90d: number;
}> {
  const db = await getDb();
  const now = new DateTime(new Date().toISOString());
  const cutoff30 = new DateTime(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString());
  const cutoff90 = new DateTime(new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString());

  const [expiredRows] = await db.query<[Array<{ count?: number }> ]>(
    `SELECT count() AS count FROM context_node WHERE expiry != NONE AND expiry <= $now GROUP ALL`,
    { now }
  );
  const [stale30Rows] = await db.query<[Array<{ count?: number }> ]>(
    `SELECT count() AS count FROM context_node WHERE trust = 'stale' AND occurred_at <= $cutoff GROUP ALL`,
    { cutoff: cutoff30 }
  );
  const [stale90Rows] = await db.query<[Array<{ count?: number }> ]>(
    `SELECT count() AS count FROM context_node WHERE trust = 'stale' AND occurred_at <= $cutoff GROUP ALL`,
    { cutoff: cutoff90 }
  );

  return {
    ok: true,
    generated_at: new Date().toISOString(),
    expired_entries: expiredRows?.[0]?.count || 0,
    stale_entries_older_than_30d: stale30Rows?.[0]?.count || 0,
    stale_entries_older_than_90d: stale90Rows?.[0]?.count || 0,
  };
}

async function runAuditReport(days = 14): Promise<{
  ok: boolean;
  generated_at: string;
  window_days: number;
  operations: Array<{ operation: string; count: number }>;
  engineers: Array<{ engineer: string; count: number }>;
  recent_activity: Array<{ timestamp: string; operation: string; engineer: string; query?: string | null; results_count?: number | null }>;
}> {
  const db = await getDb();
  const since = new DateTime(new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString());
  const [operationRows] = await db.query<[Array<{ operation?: string; count?: number }> ]>(
    `SELECT operation, count() AS count FROM audit_log WHERE timestamp >= $since GROUP BY operation ORDER BY count DESC`,
    { since }
  );
  const [engineerRows] = await db.query<[Array<{ engineer?: string; count?: number }> ]>(
    `SELECT engineer, count() AS count FROM audit_log WHERE timestamp >= $since GROUP BY engineer ORDER BY count DESC`,
    { since }
  );
  const [recentRows] = await db.query<[Array<{ timestamp?: string; operation?: string; engineer?: string; query?: string | null; results_count?: number | null }> ]>(
    `SELECT timestamp, operation, engineer, query, results_count FROM audit_log WHERE timestamp >= $since ORDER BY timestamp DESC LIMIT 20`,
    { since }
  );

  return {
    ok: true,
    generated_at: new Date().toISOString(),
    window_days: days,
    operations: (operationRows || []).map(row => ({ operation: row.operation || 'unknown', count: row.count || 0 })),
    engineers: (engineerRows || []).map(row => ({ engineer: row.engineer || 'unknown', count: row.count || 0 })),
    recent_activity: (recentRows || []).map(row => ({
      timestamp: row.timestamp || '',
      operation: row.operation || 'unknown',
      engineer: row.engineer || 'unknown',
      query: row.query || null,
      results_count: row.results_count ?? null,
    })),
  };
}

async function runHygieneReport(): Promise<{
  ok: boolean;
  sampled_entries: number;
  stale_entries: number;
  missing_embeddings: number;
  likely_test_entries_total: number;
  likely_test_entries_active: number;
  likely_test_entries_stale: number;
  observation_entries: number;
  likely_test_cids_active: string[];
  likely_test_cids_stale: string[];
  stale_prone_entries_active: number;
  stale_prone_cids_active: string[];
  promotable_entries_active: number;
  promotable_cids_active: string[];
}> {
  const entries = await getRecentEntries({ limit: 500, include_stale: true });
  const activeEntries = entries.filter(entry => entry.trust !== 'stale');
  const likelyTestEntries = entries.filter(entry =>
    classifyCurationPolicy(entry).policy !== 'durable' && (
      isLikelyPilotNoise(entry)
    )
  );
  const likelyTestActive = likelyTestEntries.filter(entry => entry.trust !== 'stale');
  const likelyTestStale = likelyTestEntries.filter(entry => entry.trust === 'stale');
  const staleProneActive = activeEntries.filter(entry => classifyCurationPolicy(entry).policy === 'stale_prone');
  const promotableActive = activeEntries.filter(entry => classifyCurationPolicy(entry).policy === 'promotable');

  return {
    ok: true,
    sampled_entries: entries.length,
    stale_entries: entries.filter(entry => entry.trust === 'stale').length,
    missing_embeddings: entries.filter(entry => !entry.embedding || entry.embedding.length === 0).length,
    likely_test_entries_total: likelyTestEntries.length,
    likely_test_entries_active: likelyTestActive.length,
    likely_test_entries_stale: likelyTestStale.length,
    observation_entries: entries.filter(entry => entry.scope.includes('observations')).length,
    likely_test_cids_active: likelyTestActive.slice(0, 20).map(entry => entry.cid),
    likely_test_cids_stale: likelyTestStale.slice(0, 20).map(entry => entry.cid),
    stale_prone_entries_active: staleProneActive.length,
    stale_prone_cids_active: staleProneActive.slice(0, 20).map(entry => entry.cid),
    promotable_entries_active: promotableActive.length,
    promotable_cids_active: promotableActive.slice(0, 20).map(entry => entry.cid),
  };
}

async function runPilotSummary(): Promise<{
  ok: boolean;
  health: Awaited<ReturnType<typeof runDoctor>>;
  hygiene: Awaited<ReturnType<typeof runHygieneReport>>;
  review_queue: Awaited<ReturnType<typeof getReviewQueue>>;
  review_queue_backlog: number;
  promotable_queue: Awaited<ReturnType<typeof getReviewQueue>>;
  recent_entries: number;
  active_authors: number;
  active_scopes: number;
  latest_weekly_report: {
    cid: string;
    summary: string;
    occurred_at: string;
    age_days: number;
    freshness: 'fresh' | 'aging' | 'stale' | 'missing';
  } | null;
}> {
  const actionableSince = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
  const [health, hygiene, reviewQueue, promotableQueue, entries, history] = await Promise.all([
    runDoctor(),
    runHygieneReport(),
    getReviewQueue({ limit: 20, since: actionableSince, exclude_sources: ['git_commit'], pilot_mode: true }),
    getReviewQueue({ limit: 20, since: actionableSince, policies: ['promotable'], actions: ['promote'], pilot_mode: true }),
    getRecentEntries({ limit: 50, since: actionableSince }),
    runPilotHistory(12),
  ]);

  const activeAuthors = new Set(entries.map(entry => entry.author).filter(Boolean));
  const activeScopes = new Set(entries.flatMap(entry => entry.scope || []).filter(Boolean));
  const latestWeeklyReport = (history.entries || []).find(entry => entry.scope.includes('weekly-report')) || null;
  const latestWeeklyReportMeta = latestWeeklyReport
    ? (() => {
        const ageDays = Math.floor((Date.now() - new Date(latestWeeklyReport.occurred_at).getTime()) / (24 * 60 * 60 * 1000));
        const freshness: 'fresh' | 'aging' | 'stale' = ageDays <= 7 ? 'fresh' : ageDays <= 14 ? 'aging' : 'stale';
        return {
          cid: latestWeeklyReport.cid,
          summary: latestWeeklyReport.summary || latestWeeklyReport.content.slice(0, 80),
          occurred_at: latestWeeklyReport.occurred_at,
          age_days: ageDays,
          freshness,
        };
      })()
    : null;

  return {
    ok: health.ok,
    health,
    hygiene,
    review_queue: reviewQueue,
    review_queue_backlog: hygiene.stale_prone_entries_active,
    promotable_queue: promotableQueue,
    recent_entries: entries.length,
    active_authors: activeAuthors.size,
    active_scopes: activeScopes.size,
    latest_weekly_report: latestWeeklyReportMeta,
  };
}

function isPilotEvidenceEntry(entry: {
  scope: string[];
  summary?: string;
  content: string;
  kind: string;
  trust: string;
}): boolean {
  if (entry.trust === 'stale') return false;
  if (entry.scope.includes('weekly-report')) return true;
  if (entry.scope.includes('observations')) return true;
  if (entry.scope.includes('pilot') && ['insight', 'decision', 'convention'].includes(entry.kind)) return true;
  return (entry.summary || entry.content).startsWith('Pilot weekly report for ');
}

async function runPilotHistory(limit = 12): Promise<{
  ok: boolean;
  entries: Awaited<ReturnType<typeof getRecentEntries>>;
}> {
  const entries = await getRecentEntries({ limit: Math.max(limit * 3, 40), scope: ['pilot', 'weekly-report', 'observations'] });
  const filtered = entries.filter(isPilotEvidenceEntry).slice(0, limit);
  return {
    ok: true,
    entries: filtered,
  };
}

async function runPilotMetrics(): Promise<{
  ok: boolean;
  evidence_total: number;
  evidence_last_14d: number;
  weekly_reports_total: number;
  weekly_reports_last_14d: number;
  observations_total: number;
  observations_last_14d: number;
  counters: ReturnType<typeof getMetricsSnapshot>['counters'];
}> {
  const entries = await getRecentEntries({ limit: 250, include_stale: true, scope: ['pilot', 'weekly-report', 'observations'] });
  const now = Date.now();
  const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
  const activePilotEvidence = entries.filter(isPilotEvidenceEntry);
  const recentPilotEvidence = activePilotEvidence.filter(entry => now - new Date(entry.occurred_at).getTime() <= fourteenDaysMs);
  const weeklyReports = activePilotEvidence.filter(entry => entry.scope.includes('weekly-report') || (entry.summary || entry.content).startsWith('Pilot weekly report for '));
  const recentWeeklyReports = weeklyReports.filter(entry => now - new Date(entry.occurred_at).getTime() <= fourteenDaysMs);
  const observations = activePilotEvidence.filter(entry => entry.scope.includes('observations'));
  const recentObservations = observations.filter(entry => now - new Date(entry.occurred_at).getTime() <= fourteenDaysMs);

  return {
    ok: true,
    evidence_total: activePilotEvidence.length,
    evidence_last_14d: recentPilotEvidence.length,
    weekly_reports_total: weeklyReports.length,
    weekly_reports_last_14d: recentWeeklyReports.length,
    observations_total: observations.length,
    observations_last_14d: recentObservations.length,
    counters: getMetricsSnapshot().counters,
  };
}

async function runPilotSignals(): Promise<{
  ok: boolean;
  last_14d: Record<string, number>;
  recent_observations: Array<{ cid: string; summary: string; occurred_at: string; scope: string[]; author: string }>;
}> {
  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
  const entries = await getRecentEntries({ limit: 120, since, scope: ['pilot', 'observations'] });
  const observationEntries = entries.filter(entry => isPilotEvidenceEntry(entry) && entry.scope.includes('observations'));
  const counters: Record<string, number> = {
    helped: 0,
    hurt: 0,
    false_positive: 0,
    missing_context: 0,
    cleanup: 0,
    promotion: 0,
    general: 0,
  };

  for (const entry of observationEntries) {
    const matched = Object.keys(counters).find(key => entry.scope.includes(key));
    if (matched) counters[matched] += 1;
    else counters.general += 1;
  }

  return {
    ok: true,
    last_14d: counters,
    recent_observations: observationEntries.slice(0, 10).map(entry => ({
      cid: entry.cid,
      summary: entry.summary || entry.content.slice(0, 120),
      occurred_at: entry.occurred_at,
      scope: entry.scope || [],
      author: entry.author,
    })),
  };
}

async function runPilotTrends(): Promise<{
  ok: boolean;
  windows: {
    last_7d: { evidence: number; weekly_reports: number; observations: number };
    previous_7d: { evidence: number; weekly_reports: number; observations: number };
    last_30d: { evidence: number; weekly_reports: number; observations: number };
  };
  deltas: {
    evidence_7d_vs_prev_7d: number;
    weekly_reports_7d_vs_prev_7d: number;
    observations_7d_vs_prev_7d: number;
  };
  activity: {
    active_authors_last_14d: number;
    active_scopes_last_14d: number;
  };
  pressure: {
    review_queue: number;
    stale_prone_active: number;
    likely_test_active: number;
    promotable_active: number;
  };
  latest_weekly_report: Awaited<ReturnType<typeof runPilotSummary>>['latest_weekly_report'];
}> {
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const sevenDaysMs = 7 * dayMs;
  const fourteenDaysMs = 14 * dayMs;
  const thirtyDaysMs = 30 * dayMs;

  const [entries, summary] = await Promise.all([
    getRecentEntries({ limit: 300, include_stale: true, since: new Date(now - thirtyDaysMs).toISOString() }),
    runPilotSummary(),
  ]);

  const activePilotEvidence = entries.filter(isPilotEvidenceEntry);
  const last7 = activePilotEvidence.filter(entry => now - new Date(entry.occurred_at).getTime() <= sevenDaysMs);
  const previous7 = activePilotEvidence.filter(entry => {
    const age = now - new Date(entry.occurred_at).getTime();
    return age > sevenDaysMs && age <= fourteenDaysMs;
  });
  const last30 = activePilotEvidence.filter(entry => now - new Date(entry.occurred_at).getTime() <= thirtyDaysMs);
  const recentEntries = entries.filter(entry => entry.trust !== 'stale' && now - new Date(entry.occurred_at).getTime() <= fourteenDaysMs);

  const countKinds = (bucket: typeof activePilotEvidence) => ({
    evidence: bucket.length,
    weekly_reports: bucket.filter(entry => entry.scope.includes('weekly-report') || (entry.summary || entry.content).startsWith('Pilot weekly report for ')).length,
    observations: bucket.filter(entry => entry.scope.includes('observations')).length,
  });

  const last7Counts = countKinds(last7);
  const previous7Counts = countKinds(previous7);
  const last30Counts = countKinds(last30);

  return {
    ok: true,
    windows: {
      last_7d: last7Counts,
      previous_7d: previous7Counts,
      last_30d: last30Counts,
    },
    deltas: {
      evidence_7d_vs_prev_7d: last7Counts.evidence - previous7Counts.evidence,
      weekly_reports_7d_vs_prev_7d: last7Counts.weekly_reports - previous7Counts.weekly_reports,
      observations_7d_vs_prev_7d: last7Counts.observations - previous7Counts.observations,
    },
    activity: {
      active_authors_last_14d: new Set(recentEntries.map(entry => entry.author).filter(Boolean)).size,
      active_scopes_last_14d: new Set(recentEntries.flatMap(entry => entry.scope || []).filter(Boolean)).size,
    },
    pressure: {
      review_queue: summary.review_queue.items.length,
      stale_prone_active: summary.hygiene.stale_prone_entries_active,
      likely_test_active: summary.hygiene.likely_test_entries_active,
      promotable_active: summary.promotable_queue.items.length,
    },
    latest_weekly_report: summary.latest_weekly_report,
  };
}

async function runTeamPilotSummary(): Promise<{
  ok: boolean;
  status: 'healthy' | 'watch' | 'at_risk';
  rationale: string[];
  recommended_next_steps: string[];
  activity: Awaited<ReturnType<typeof runPilotTrends>>['activity'];
  pressure: Awaited<ReturnType<typeof runPilotTrends>>['pressure'];
  cadence: Awaited<ReturnType<typeof runPilotSummary>>['latest_weekly_report'];
  trends: Awaited<ReturnType<typeof runPilotTrends>>['deltas'];
}> {
  const [summary, trends] = await Promise.all([
    runPilotSummary(),
    runPilotTrends(),
  ]);

  const rationale: string[] = [];
  const nextSteps: string[] = [];
  let riskScore = 0;

  if (!summary.ok) {
    riskScore += 3;
    rationale.push('Service health is degraded.');
    nextSteps.push('Restore service health before interpreting pilot results.');
  }
  if (!summary.latest_weekly_report || summary.latest_weekly_report.freshness === 'stale') {
    riskScore += 2;
    rationale.push('Weekly pilot evidence cadence is stale or missing.');
    nextSteps.push('Record a current weekly pilot report.');
  } else if (summary.latest_weekly_report.freshness === 'aging') {
    riskScore += 1;
    rationale.push('Weekly pilot evidence is aging and should be refreshed soon.');
  }
  if (summary.review_queue.items.length > 5) {
    riskScore += 2;
    rationale.push(`Review queue pressure is elevated (${summary.review_queue.items.length} items).`);
    nextSteps.push('Triage the current review queue and close low-confidence items.');
  } else if (summary.review_queue.items.length > 0) {
    riskScore += 1;
    rationale.push(`Review queue still has ${summary.review_queue.items.length} actionable items.`);
  }
  if (summary.hygiene.stale_prone_entries_active > 10) {
    riskScore += 2;
    rationale.push(`Stale-prone trace backlog remains high (${summary.hygiene.stale_prone_entries_active}).`);
    nextSteps.push('Use cleanup controls to reduce stale-prone residue in active views.');
  }
  if (summary.hygiene.likely_test_entries_active > 0) {
    riskScore += 2;
    rationale.push(`Likely test/demo noise is still active (${summary.hygiene.likely_test_entries_active}).`);
    nextSteps.push('Run hygiene cleanup on likely test/demo records.');
  }
  if (trends.deltas.evidence_7d_vs_prev_7d < 0) {
    riskScore += 1;
    rationale.push('Pilot evidence creation slowed compared with the previous week.');
    nextSteps.push('Check whether participants are still using SCL during normal work.');
  } else if (trends.deltas.evidence_7d_vs_prev_7d > 0) {
    rationale.push('Pilot evidence creation is improving week over week.');
  }
  if (trends.activity.active_authors_last_14d < 2) {
    riskScore += 1;
    rationale.push('Very few active authors are visible in the recent pilot window.');
    nextSteps.push('Increase participation breadth before drawing broad conclusions.');
  }

  if (nextSteps.length === 0) {
    nextSteps.push('Continue the weekly pilot loop and keep collecting concrete value examples.');
  }
  if (rationale.length === 0) {
    rationale.push('Pilot signals look stable with no immediate operational pressure.');
  }

  const status = riskScore >= 5 ? 'at_risk' : riskScore >= 2 ? 'watch' : 'healthy';

  return {
    ok: true,
    status,
    rationale,
    recommended_next_steps: nextSteps.slice(0, 5),
    activity: trends.activity,
    pressure: trends.pressure,
    cadence: summary.latest_weekly_report,
    trends: trends.deltas,
  };
}

async function runPilotHotspots(): Promise<{
  ok: boolean;
  stale_prone_by_scope: Array<{ scope: string; count: number }>;
  likely_test_by_source: Array<{ source: string; count: number }>;
  active_entries_by_author: Array<{ author: string; count: number }>;
  review_queue_by_scope: Array<{ scope: string; count: number }>;
}> {
  const actionableSince = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
  const [entries, reviewQueue] = await Promise.all([
    getRecentEntries({ limit: 300, include_stale: false, since: actionableSince }),
    getReviewQueue({ limit: 100, since: actionableSince, exclude_sources: ['git_commit'], pilot_mode: true }),
  ]);

  const bump = (map: Map<string, number>, key: string | undefined) => {
    if (!key) return;
    map.set(key, (map.get(key) || 0) + 1);
  };
  const toSorted = (map: Map<string, number>) =>
    [...map.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 8);

  const staleProneByScope = new Map<string, number>();
  const likelyTestBySource = new Map<string, number>();
  const activeEntriesByAuthor = new Map<string, number>();
  const reviewQueueByScope = new Map<string, number>();

  for (const entry of entries) {
    bump(activeEntriesByAuthor, entry.author || 'unknown');
    if (classifyCurationPolicy(entry).policy === 'stale_prone') {
      const scopes = entry.scope.length > 0 ? entry.scope : ['unscoped'];
      for (const scope of scopes) bump(staleProneByScope, scope);
    }
    if (isLikelyPilotNoise(entry) && classifyCurationPolicy(entry).policy !== 'durable') {
      bump(likelyTestBySource, entry.source);
    }
  }

  for (const item of reviewQueue.items) {
    const scopes = item.node.scope.length > 0 ? item.node.scope : ['unscoped'];
    for (const scope of scopes) bump(reviewQueueByScope, scope);
  }

  return {
    ok: true,
    stale_prone_by_scope: toSorted(staleProneByScope).map(({ name, count }) => ({ scope: name, count })),
    likely_test_by_source: toSorted(likelyTestBySource).map(({ name, count }) => ({ source: name, count })),
    active_entries_by_author: toSorted(activeEntriesByAuthor).map(({ name, count }) => ({ author: name, count })),
    review_queue_by_scope: toSorted(reviewQueueByScope).map(({ name, count }) => ({ scope: name, count })),
  };
}

async function runPilotCleanupCandidates(): Promise<{
  ok: boolean;
  likely_test: Array<{ cid: string; summary: string; source: string; author: string; scope: string[] }>;
  stale_prone: Array<{ cid: string; summary: string; source: string; author: string; scope: string[] }>;
}> {
  const actionableSince = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const entries = await getRecentEntries({ limit: 300, include_stale: false, since: actionableSince });

  const formatEntry = (entry: Awaited<ReturnType<typeof getRecentEntries>>[number]) => ({
    cid: entry.cid,
    summary: entry.summary || entry.content.slice(0, 120),
    source: entry.source,
    author: entry.author,
    scope: entry.scope || [],
  });

  const likelyTest = entries
    .filter(entry => isLikelyPilotNoise(entry) && classifyCurationPolicy(entry).policy !== 'durable')
    .slice(0, 12)
    .map(formatEntry);

  const staleProne = entries
    .filter(entry => classifyCurationPolicy(entry).policy === 'stale_prone')
    .slice(0, 12)
    .map(formatEntry);

  return {
    ok: true,
    likely_test: likelyTest,
    stale_prone: staleProne,
  };
}

async function runPilotOperatorDigest(): Promise<{
  ok: boolean;
  generated_at: string;
  team_status: Awaited<ReturnType<typeof runTeamPilotSummary>>;
  hotspots: Awaited<ReturnType<typeof runPilotHotspots>>;
  cleanup_candidates: Awaited<ReturnType<typeof runPilotCleanupCandidates>>;
  review_candidates: Array<{
    cid: string;
    summary: string;
    recommended_action: 'review' | 'promote' | 'stale';
    severity: 'low' | 'medium' | 'high';
    scope: string[];
    source: string;
  }>;
}> {
  const [teamStatus, hotspots, cleanupCandidates, reviewQueue] = await Promise.all([
    runTeamPilotSummary(),
    runPilotHotspots(),
    runPilotCleanupCandidates(),
    getReviewQueue({ limit: 8, exclude_sources: ['git_commit'], pilot_mode: true }),
  ]);

  return {
    ok: true,
    generated_at: new Date().toISOString(),
    team_status: teamStatus,
    hotspots,
    cleanup_candidates: cleanupCandidates,
    review_candidates: reviewQueue.items.map(item => ({
      cid: item.node.cid,
      summary: item.node.summary || item.node.content.slice(0, 120),
      recommended_action: item.recommended_action,
      severity: item.severity,
      scope: item.node.scope || [],
      source: item.node.source,
    })),
  };
}

async function runPilotRetrospective(scopeLabel = 'shared-context-layer'): Promise<{
  ok: boolean;
  generated_at: string;
  content: string;
}> {
  const [metrics, trends, signals, digest] = await Promise.all([
    runPilotMetrics(),
    runPilotTrends(),
    runPilotSignals(),
    runPilotOperatorDigest(),
  ]);

  const date = new Date().toISOString().slice(0, 10);
  const topReview = digest.review_candidates.slice(0, 5).map(item =>
    `- ${item.cid}: ${item.summary} (${item.recommended_action}, ${item.severity})`
  ).join('\n') || '- none';

  const content = [
    `Pilot retrospective for ${scopeLabel}`,
    '',
    `Date: ${date}`,
    '',
    'Overall status:',
    `- Status: ${digest.team_status.status}`,
    `- Latest weekly cadence: ${digest.team_status.cadence ? `${digest.team_status.cadence.age_days}d old (${digest.team_status.cadence.freshness})` : 'missing'}`,
    `- Review queue pressure: ${digest.team_status.pressure.review_queue}`,
    `- Stale-prone active: ${digest.team_status.pressure.stale_prone_active}`,
    `- Test noise active: ${digest.team_status.pressure.likely_test_active}`,
    '',
    'Pilot activity:',
    `- Evidence last 14d: ${metrics.evidence_last_14d}`,
    `- Weekly reports last 14d: ${metrics.weekly_reports_last_14d}`,
    `- Observations last 14d: ${metrics.observations_last_14d}`,
    `- Active authors 14d: ${trends.activity.active_authors_last_14d}`,
    `- Active scopes 14d: ${trends.activity.active_scopes_last_14d}`,
    '',
    'Signal counts (last 14d):',
    `- Helped: ${signals.last_14d.helped || 0}`,
    `- Hurt: ${signals.last_14d.hurt || 0}`,
    `- False positives: ${signals.last_14d.false_positive || 0}`,
    `- Missing context: ${signals.last_14d.missing_context || 0}`,
    `- Cleanup decisions: ${signals.last_14d.cleanup || 0}`,
    `- Promotion decisions: ${signals.last_14d.promotion || 0}`,
    '',
    'Why this status:',
    ...digest.team_status.rationale.map(line => `- ${line}`),
    '',
    'Recommended next steps:',
    ...digest.team_status.recommended_next_steps.map(line => `- ${line}`),
    '',
    'Top unresolved review items:',
    topReview,
  ].join('\n');

  return {
    ok: true,
    generated_at: new Date().toISOString(),
    content,
  };
}

type PilotChecklistItem = {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
};

function buildPilotChecklist(summary: Awaited<ReturnType<typeof runPilotSummary>>): PilotChecklistItem[] {
  const reviewCount = summary.review_queue.items.length;
  const promotableCount = summary.promotable_queue.items.length;
  const staleProneCount = summary.hygiene.stale_prone_entries_active;
  const likelyTestCount = summary.hygiene.likely_test_entries_active;
  const latestWeeklyReport = summary.latest_weekly_report;

  return [
    {
      id: 'health',
      label: 'Service health',
      status: summary.ok ? 'pass' : 'fail',
      detail: summary.ok ? 'Doctor checks and pilot summary are healthy.' : 'Service is degraded and needs operator attention first.',
    },
    {
      id: 'review-queue',
      label: 'Actionable review queue',
      status: reviewCount === 0 ? 'pass' : reviewCount <= 5 ? 'warn' : 'fail',
      detail: reviewCount === 0
        ? 'No current review backlog in the 14-day pilot window.'
        : `${reviewCount} item(s) still need human review or curation.`,
    },
    {
      id: 'promotions',
      label: 'Promotable candidates',
      status: promotableCount === 0 ? 'pass' : 'warn',
      detail: promotableCount === 0
        ? 'No promotable items are waiting on endorsement.'
        : `${promotableCount} item(s) are ready for explicit promotion review.`,
    },
    {
      id: 'trace-backlog',
      label: 'Trace backlog',
      status: staleProneCount === 0 ? 'pass' : staleProneCount <= 10 ? 'warn' : 'fail',
      detail: staleProneCount === 0
        ? 'No stale-prone active trace items are accumulating.'
        : `${staleProneCount} stale-prone active item(s) are still in the working set.`,
    },
    {
      id: 'test-noise',
      label: 'Test/demo noise',
      status: likelyTestCount === 0 ? 'pass' : 'fail',
      detail: likelyTestCount === 0
        ? 'No likely test/demo entries are active.'
        : `${likelyTestCount} likely test/demo item(s) are still active and should be cleaned up.`,
    },
    {
      id: 'weekly-cadence',
      label: 'Weekly evidence cadence',
      status: !latestWeeklyReport
        ? 'fail'
        : latestWeeklyReport.freshness === 'fresh'
          ? 'pass'
          : latestWeeklyReport.freshness === 'aging'
            ? 'warn'
            : 'fail',
      detail: !latestWeeklyReport
        ? 'No recorded weekly report has been found yet.'
        : `Latest weekly report is ${latestWeeklyReport.age_days} day(s) old (${latestWeeklyReport.freshness}).`,
    },
  ];
}

function buildPilotWeeklyReport(
  summary: Awaited<ReturnType<typeof runPilotSummary>>,
  weekLabel: string,
  scopeLabel: string,
  opts?: {
    observations?: string[];
    next_priorities?: string[];
  }
): string {
  const reviewItems = summary.review_queue.items || [];
  const promotableItems = summary.promotable_queue.items || [];
  const checklist = buildPilotChecklist(summary);
  const date = new Date().toISOString().slice(0, 10);
  const observations = (opts?.observations && opts.observations.length > 0)
    ? opts.observations.map(item => `- ${item}`)
    : [
        '- Add concrete value signals here.',
        '- Add false positives, stale-memory incidents, or missing-context failures here.',
        '- Add cleanup or promotion decisions made during the weekly review here.',
      ];
  const nextPriorities = (opts?.next_priorities && opts.next_priorities.length > 0)
    ? opts.next_priorities.map(item => `- ${item}`)
    : ['-', '-', '-'];

  const topReview = reviewItems.slice(0, 3).map((item: any) =>
    `- ${item.node.cid}: ${item.node.summary} (${item.recommended_action}, ${item.curation_policy})`
  ).join('\n') || '- none';

  const topPromotable = promotableItems.slice(0, 3).map((item: any) =>
    `- ${item.node.cid}: ${item.node.summary}`
  ).join('\n') || '- none';

  const checklistLines = checklist.map(item =>
    `- ${item.label}: ${item.status} - ${item.detail}`
  ).join('\n');

  return [
    `Pilot weekly report for ${weekLabel}`,
    '',
    `Date: ${date}`,
    `Scope: ${scopeLabel}`,
    '',
    'System state:',
    `- Health: ${summary.ok ? 'ok' : 'degraded'}`,
    `- Review queue: ${summary.review_queue.items.length}`,
    `- Trace backlog: ${summary.review_queue_backlog}`,
    `- Promotable queue: ${summary.promotable_queue.items.length}`,
    `- Stale-prone active: ${summary.hygiene.stale_prone_entries_active}`,
    `- Likely test noise active: ${summary.hygiene.likely_test_entries_active}`,
    `- Recent entries: ${summary.recent_entries}`,
    `- Active authors: ${summary.active_authors}`,
    `- Active scopes: ${summary.active_scopes}`,
    '',
    'Operator checklist:',
    checklistLines,
    '',
    'Top review items:',
    topReview,
    '',
    'Top promotable candidates:',
    topPromotable,
    '',
    'Operator observations:',
    ...observations,
    '',
    'Next changes to prioritize:',
    ...nextPriorities,
  ].join('\n');
}

function createMcpServer(): McpServer {
  const mcp = new McpServer({
    name: 'shared-context-layer',
    version: '0.3.0',
  });

  // --- Tool: context_record ---
  mcp.tool(
    'context_record',
    'Record a piece of shared context — a decision, convention, discovery, procedure, or active work item. Call this when you make architectural decisions, discover gotchas, establish conventions, capture reusable procedures, or start/finish significant work. Scope tags are auto-normalized (e.g. "auth-service" and "authentication" both map to "auth").',
    {
      content: z.string().describe('The knowledge to record'),
      kind: z.enum(['architecture', 'decision', 'convention', 'active_work', 'insight', 'gotcha', 'procedure'])
        .describe('What type of knowledge this is'),
      tier: z.enum(['L0', 'L1', 'L2', 'L3']).optional()
        .describe('Abstraction level (auto-detected from kind if not set)'),
      scope: z.array(z.string()).optional()
        .describe('Module/feature tags, e.g. ["auth", "oauth"]. Tags are auto-normalized.'),
      namespace: z.string().optional()
        .describe('Namespace boundary, e.g. team:shared-context-layer or org:demo'),
      relates_to: z.array(z.string()).optional()
        .describe('CIDs of related context nodes'),
      supersedes: z.string().optional()
        .describe('CID of the context node this replaces'),
      author: z.string()
        .describe('Identity of the agent/engineer recording this'),
      source: z.enum(['agent_session', 'git_commit', 'pr_description', 'pr_review', 'manual', 'artifact_file']).optional()
        .describe('How this context was captured'),
      access: z.enum(['public', 'internal', 'confidential', 'restricted']).optional()
        .describe('Access classification'),
      allow_lossy: z.boolean().optional()
        .describe('When superseding, skip anti-condense claim-coverage warnings'),
      when_to_use: z.string().optional()
        .describe('Procedure: when to apply this procedure'),
      steps: z.string().optional()
        .describe('Procedure: markdown/text steps'),
      failure_modes: z.string().optional()
        .describe('Procedure: known failure modes'),
      evidence_cids: z.array(z.string()).optional()
        .describe('Procedure: CIDs of supporting evidence nodes'),
    },
    async (params) => {
      try {
        const result = await recordContext({
          content: params.content,
          kind: params.kind as Kind,
          tier: params.tier as Tier | undefined,
          namespace: params.namespace,
          scope: params.scope,
          relates_to: params.relates_to,
          supersedes: params.supersedes,
          author: params.author,
          source: params.source as Source | undefined,
          access: params.access as AccessLevel | undefined,
          allow_lossy: params.allow_lossy,
          when_to_use: params.when_to_use,
          steps: params.steps,
          failure_modes: params.failure_modes,
          evidence_cids: params.evidence_cids,
        });

        let response = `Context recorded. CID: ${result.cid}`;

        if (result.warnings && result.warnings.length > 0) {
          response += `\n\n⚠️ ${result.warnings.length} warning(s):\n`;
          for (const w of result.warnings) {
            response += `- ${w}\n`;
          }
        }

        if (result.conflicts.length > 0) {
          response += `\n\n⚠️ ${result.conflicts.length} potential conflict(s) detected:\n`;
          for (const c of result.conflicts) {
            response += `- Similarity ${c.similarity.toFixed(3)} with CID ${c.node_b.cid}: "${c.node_b.summary}"\n`;
          }
          response += `\nUse context_conflicts to review and resolve.`;
        }

        return {
          content: [{ type: 'text' as const, text: response }],
        };
      } catch (err) {
        return {
          content: [{
            type: 'text' as const,
            text: `Error recording context: ${(err as Error).message}`,
          }],
          isError: true,
        };
      }
    }
  );

  // --- Tool: context_query ---
  mcp.tool(
    'context_query',
    'Search shared team context using natural language. Returns relevant decisions, conventions, architecture, procedures, and insights ranked by semantic similarity. Use serve_mode=guidance for a short task brief with mandatory citations (no full content dump). Scope tags are auto-expanded (e.g. querying "auth-service" also matches entries tagged "auth").',
    {
      query: z.string().describe('Natural language query'),
      tiers: z.array(z.enum(['L0', 'L1', 'L2', 'L3'])).optional()
        .describe('Which tiers to search (default: all non-stale)'),
      trust_min: z.enum(['authoritative', 'consensus', 'individual', 'tentative']).optional()
        .describe('Minimum trust level to include'),
      namespace: z.string().optional()
        .describe('Filter to a namespace boundary'),
      access_max: z.enum(['public', 'internal', 'confidential', 'restricted']).optional()
        .describe('Highest access level the caller is allowed to see'),
      scope: z.array(z.string()).optional()
        .describe('Filter to specific modules/features (auto-expanded with aliases)'),
      since: z.string().optional()
        .describe('Only entries after this ISO datetime'),
      limit: z.number().optional()
        .describe('Max results (default: 10 raw / 5 guidance)'),
      sources: z.array(z.enum(['agent_session', 'git_commit', 'pr_description', 'pr_review', 'manual', 'artifact_file'])).optional()
        .describe('Only include results from these source types'),
      exclude_sources: z.array(z.enum(['agent_session', 'git_commit', 'pr_description', 'pr_review', 'manual', 'artifact_file'])).optional()
        .describe('Exclude results from these source types'),
      retrieval_mode: z.enum(['balanced', 'durable', 'full']).optional()
        .describe('balanced keeps current behavior, durable hides low-value commit artifacts by default, full keeps every source class in play'),
      serve_mode: z.enum(['raw', 'guidance']).optional()
        .describe('raw (default) returns full content; guidance returns extractive task brief + citations only'),
      explain: z.boolean().optional()
        .describe('Include ranking metadata that explains why each result matched'),
    },
    async (params) => {
      try {
        const serveMode = params.serve_mode || 'raw';

        if (serveMode === 'guidance') {
          const guided = await queryContextGuidance({
            query: params.query,
            tiers: params.tiers as Tier[] | undefined,
            trust_min: params.trust_min as Trust | undefined,
            namespace: params.namespace,
            access_max: params.access_max as AccessLevel | undefined,
            scope: params.scope,
            since: params.since,
            limit: params.limit,
            sources: params.sources as Source[] | undefined,
            exclude_sources: params.exclude_sources as Source[] | undefined,
            retrieval_mode: params.retrieval_mode,
          });

          let text = `## Guidance\n${guided.guidance}\n\n## Citations\n`;
          if (guided.citations.length === 0) {
            text += 'None.\n';
          } else {
            guided.citations.forEach((c, i) => {
              text += `${i + 1}. cid=${c.cid} | kind=${c.kind} | trust=${c.trust} | summary=${c.summary}\n`;
              if (params.explain) {
                const match = guided.matches[i];
                if (match) {
                  text += `   why: ${match.ranking_mode} rank | score ${match.score.toFixed(3)} | ${match.quality_reasons.join(', ') || 'no boosts'}\n`;
                }
              }
            });
          }

          return {
            content: [{ type: 'text' as const, text }],
          };
        }

        const detailed = await queryContextDetailed({
          query: params.query,
          tiers: params.tiers as Tier[] | undefined,
          trust_min: params.trust_min as Trust | undefined,
          namespace: params.namespace,
          access_max: params.access_max as AccessLevel | undefined,
          scope: params.scope,
          since: params.since,
          limit: params.limit,
          sources: params.sources as Source[] | undefined,
          exclude_sources: params.exclude_sources as Source[] | undefined,
          retrieval_mode: params.retrieval_mode,
          serve_mode: 'raw',
        });
        const results = detailed.map(result => result.node);

        if (results.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: 'No matching context found.',
            }],
          };
        }

        const formatted = detailed.map((result, i) => {
          const r = result.node;
          const why = params.explain
            ? `\n**Why:** ${result.ranking_mode} rank | score ${result.score.toFixed(3)} | semantic ${result.semantic_score?.toFixed(3) ?? 'n/a'} | lexical ${result.lexical_score} | quality ${result.quality_score.toFixed(3)}${result.matched_scope.length > 0 ? ` | matched scope: ${result.matched_scope.join(', ')}` : ''}${result.quality_reasons.length > 0 ? ` | boosts: ${result.quality_reasons.join(', ')}` : ''}\n**Trust:** ${result.trust_rationale}\n**Source:** ${result.source_rationale}\n**Policy:** ${result.curation_policy} | ${result.policy_rationale}`
            : '';

          return `### ${i + 1}. [${r.tier}/${r.trust}] ${r.summary}
**Kind:** ${r.kind} | **Scope:** ${(r.scope || []).join(', ') || 'none'} | **Author:** ${r.author}
**CID:** ${r.cid} | **Recorded:** ${r.occurred_at}

${r.content}${why}`;
        }).join('\n\n---\n\n');

        return {
          content: [{
            type: 'text' as const,
            text: `Found ${results.length} results:\n\n${formatted}`,
          }],
        };
      } catch (err) {
        return {
          content: [{
            type: 'text' as const,
            text: `Error querying context: ${(err as Error).message}`,
          }],
          isError: true,
        };
      }
    }
  );

  // --- Tool: context_update ---
  mcp.tool(
    'context_update',
    'Modify existing context: promote or demote trust level, mark as stale, supersede with newer context, or expire. Procedures need outcome=success or outcome=human to promote to consensus/authoritative. Use strict_preserve on supersede to block lossy replacements.',
    {
      target: z.string().describe('CID of the context node to update'),
      action: z.enum(['promote', 'demote', 'stale', 'supersede', 'expire'])
        .describe('What to do: promote/demote trust, mark stale, supersede, or expire'),
      new_trust: z.enum(['authoritative', 'consensus', 'individual', 'tentative']).optional()
        .describe('Explicit new trust level (for promote/demote)'),
      reason: z.string().optional()
        .describe('Why this update is being made'),
      superseded_by: z.string().optional()
        .describe('CID of the node that replaces this one (required for supersede action)'),
      author: z.string()
        .describe('Who is making this update'),
      outcome: z.enum(['success', 'failure', 'human']).optional()
        .describe('Procedure outcome gate for promote: success/human required for consensus+; failure records fail_count without raising trust'),
      evidence: z.string().optional()
        .describe('Free-text evidence (PR URL, CI id, reason) audited with the update'),
      strict_preserve: z.boolean().optional()
        .describe('On supersede: fail if new content drops old claims'),
      allow_lossy: z.boolean().optional()
        .describe('On supersede: skip anti-condense claim coverage checks'),
    },
    async (params) => {
      try {
        const result = await updateContext({
          target: params.target,
          action: params.action as UpdateAction,
          new_trust: params.new_trust as Trust | undefined,
          reason: params.reason,
          superseded_by: params.superseded_by,
          author: params.author,
          outcome: params.outcome as PromoteOutcome | undefined,
          evidence: params.evidence,
          strict_preserve: params.strict_preserve,
          allow_lossy: params.allow_lossy,
        });

        return {
          content: [{
            type: 'text' as const,
            text: result.success ? result.message : `Failed: ${result.message}`,
          }],
          isError: !result.success,
        };
      } catch (err) {
        return {
          content: [{
            type: 'text' as const,
            text: `Error updating context: ${(err as Error).message}`,
          }],
          isError: true,
        };
      }
    }
  );

  // --- Tool: context_conflicts ---
  mcp.tool(
    'context_conflicts',
    'Surface unresolved contradictions in shared context. Shows pairs of context entries that are semantically similar but potentially contradictory. Can also resolve conflicts or scan for missed conflicts retroactively.',
    {
      action: z.enum(['list', 'resolve', 'scan']).optional()
        .describe('list (default) to see conflicts, resolve to fix one, scan to find missed conflicts retroactively'),
      scope: z.array(z.string()).optional()
        .describe('Filter conflicts to specific modules/features'),
      include_resolved: z.boolean().optional()
        .describe('Include conflicts where one side is already stale (default: false)'),
      keep: z.string().optional()
        .describe('CID of the node to keep (for resolve action)'),
      discard: z.string().optional()
        .describe('CID of the node to discard (for resolve action)'),
      reason: z.string().optional()
        .describe('Why this resolution was chosen'),
      author: z.string().optional()
        .describe('Who is resolving the conflict'),
    },
    async (params) => {
      try {
        const action = params.action || 'list';

        if (action === 'resolve') {
          if (!params.keep || !params.discard || !params.author) {
            return {
              content: [{
                type: 'text' as const,
                text: 'To resolve a conflict, provide: keep (CID to keep), discard (CID to discard), and author.',
              }],
              isError: true,
            };
          }

          const result = await resolveConflict({
            keep: params.keep,
            discard: params.discard,
            reason: params.reason,
            author: params.author,
          });

          return {
            content: [{ type: 'text' as const, text: result.message }],
            isError: !result.success,
          };
        }

        if (action === 'scan') {
          const result = await scanConflicts();

          if (result.found === 0) {
            return {
              content: [{
                type: 'text' as const,
                text: 'Scan complete. No new conflicts found.',
              }],
            };
          }

          let text = `Scan complete. Found ${result.found} new conflict(s):\n\n`;
          for (const pair of result.pairs) {
            text += `- "${pair.node_a.summary}" vs "${pair.node_b.summary}" (similarity: ${pair.similarity.toFixed(3)})\n`;
          }
          text += `\nUse context_conflicts with action "list" to see full details.`;

          return {
            content: [{ type: 'text' as const, text }],
          };
        }

        // List conflicts
        const { conflicts } = await getConflicts({
          scope: params.scope,
          include_resolved: params.include_resolved,
        });

        if (conflicts.length === 0) {
          return {
            content: [{
              type: 'text' as const,
              text: 'No unresolved conflicts found.',
            }],
          };
        }

        let text = `## ${conflicts.length} Unresolved Conflict(s)\n\n`;

        for (let i = 0; i < conflicts.length; i++) {
          const c = conflicts[i];
          const label = c.is_duplicate ? '🔄 Potential Duplicate' : '⚠️ Potential Contradiction';

          text += `### ${i + 1}. ${label} (similarity: ${c.similarity.toFixed(3)})\n\n`;
          text += `**Entry A** — CID: ${c.node_a.cid}\n`;
          text += `- Trust: ${c.node_a.trust} | Tier: ${c.node_a.tier} | Author: ${c.node_a.author}\n`;
          text += `- Scope: ${(c.node_a.scope || []).join(', ')}\n`;
          text += `- Content: ${c.node_a.content}\n\n`;
          text += `**Entry B** — CID: ${c.node_b.cid}\n`;
          text += `- Trust: ${c.node_b.trust} | Tier: ${c.node_b.tier} | Author: ${c.node_b.author}\n`;
          text += `- Scope: ${(c.node_b.scope || []).join(', ')}\n`;
          text += `- Content: ${c.node_b.content}\n\n`;
          text += `To resolve: use context_conflicts with action "resolve", keep=<CID>, discard=<CID>\n`;
          text += `---\n\n`;
        }

        return {
          content: [{ type: 'text' as const, text }],
        };
      } catch (err) {
        return {
          content: [{
            type: 'text' as const,
            text: `Error with conflicts: ${(err as Error).message}`,
          }],
          isError: true,
        };
      }
    }
  );

  // --- Tool: context_status ---
  mcp.tool(
    'context_status',
    'See what other agents are currently working on and what decisions were made recently. Useful at the start of a work session to understand team state.',
    {
      namespace: z.string().optional()
        .describe('Filter to a namespace boundary'),
      access_max: z.enum(['public', 'internal', 'confidential', 'restricted']).optional()
        .describe('Highest access level the caller is allowed to see'),
      scope: z.array(z.string()).optional()
        .describe('Filter to specific modules/features (auto-expanded with aliases)'),
    },
    async (params) => {
      try {
        const status = await getStatus({ namespace: params.namespace, access_max: params.access_max as AccessLevel | undefined, scope: params.scope });

        let text = `${status.health.summary_line}\n\n## Active Work (L2)\n\n`;
        if (status.active_work.length === 0) {
          text += 'No active work items.\n';
        } else {
          for (const item of status.active_work) {
            text += `- **${item.summary}** (by ${item.author}, scope: ${(item.scope || []).join(', ')})\n  ${item.content.substring(0, 200)}${item.content.length > 200 ? '...' : ''}\n\n`;
          }
        }

        text += '\n## Recent Decisions (L1, last 24h)\n\n';
        if (status.recent_decisions.length === 0) {
          text += 'No recent decisions.\n';
        } else {
          for (const item of status.recent_decisions) {
            text += `- **${item.summary}** (by ${item.author}, scope: ${(item.scope || []).join(', ')})\n  ${item.content.substring(0, 200)}${item.content.length > 200 ? '...' : ''}\n\n`;
          }
        }

        return {
          content: [{ type: 'text' as const, text }],
        };
      } catch (err) {
        return {
          content: [{
            type: 'text' as const,
            text: `Error fetching status: ${(err as Error).message}`,
          }],
          isError: true,
        };
      }
    }
  );

  // --- Tool: context_init ---
  mcp.tool(
    'context_init',
    'Initialize a new agent session with relevant shared context. Call this at the start of every session to load architecture, recent decisions, active work, store health, and unresolved conflicts.',
    {
      namespace: z.string().optional()
        .describe('Filter to a namespace boundary'),
      access_max: z.enum(['public', 'internal', 'confidential', 'restricted']).optional()
        .describe('Highest access level the caller is allowed to see'),
      scope: z.array(z.string()).optional()
        .describe('What the engineer plans to work on (auto-expanded with aliases)'),
      max_tokens: z.number().optional()
        .describe('Token budget for context (default: 4000)'),
      agent: z.string().optional()
        .describe('Identity of the agent/engineer starting this session'),
    },
    async (params) => {
      try {
        const session = await initSession({
          scope: params.scope,
          namespace: params.namespace,
          access_max: params.access_max as AccessLevel | undefined,
          max_tokens: params.max_tokens,
          agent: params.agent || 'unknown',
          session_id: `mcp-${Date.now()}`,
        });

        let text = `# Shared Context — Session Init\n\n${session.health.summary_line}\n\n`;

        text += '## Architecture (L0)\n\n';
        if (session.architecture.length === 0) {
          text += 'No architecture context recorded yet.\n';
        } else {
          for (const item of session.architecture) {
            text += `### ${item.summary}\n${item.content}\n\n`;
          }
        }

        text += '## Recent Decisions (L1)\n\n';
        if (session.recent_decisions.length === 0) {
          text += 'No recent decisions.\n';
        } else {
          for (const item of session.recent_decisions) {
            text += `- **${item.summary}** (${item.author}): ${item.content.substring(0, 300)}\n\n`;
          }
        }

        text += '## Active Work by Others (L2)\n\n';
        if (session.active_work.length === 0) {
          text += 'No active work items.\n';
        } else {
          for (const item of session.active_work) {
            text += `- **${item.author}** is working on: ${item.summary}\n`;
          }
        }

        if (session.conflicts.length > 0) {
          text += `\n## ⚠️ Unresolved Conflicts (${session.conflicts.length})\n\n`;
          for (const conflict of session.conflicts) {
            text += `- **${conflict.node_a.summary || conflict.node_a.cid}** vs **${conflict.node_b.summary || conflict.node_b.cid}** (similarity: ${conflict.similarity.toFixed(3)})\n`;
            text += `  Use context_conflicts to review and resolve.\n`;
          }
        }

        return {
          content: [{ type: 'text' as const, text }],
        };
      } catch (err) {
        return {
          content: [{
            type: 'text' as const,
            text: `Error initializing session: ${(err as Error).message}`,
          }],
          isError: true,
        };
      }
    }
  );

  return mcp;
}

// --- HTTP Server with Streamable HTTP Transport ---
async function main() {
  validateStartupConfig();

  // Initialize SurrealDB schema
  await initSchema();

  // Load scope aliases from DB (seeds on first run)
  await loadAliases();

  // Track transports by session ID for session reuse
  const transports = new Map<string, StreamableHTTPServerTransport>();

  const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    // CORS headers for LAN access
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, DELETE');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id');
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Health check endpoint
    if (req.url === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', version: '0.3.0' }));
      return;
    }

    // Dashboard — serve static HTML
    if ((req.url === '/' || req.url === '/dashboard') && req.method === 'GET') {
      const fs = await import('fs/promises');
      const path = await import('path');
      const dashboardPath = path.join(import.meta.dirname, 'dashboard.html');
      try {
        const html = await fs.readFile(dashboardPath, 'utf-8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
      } catch {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Dashboard not found');
      }
      return;
    }

    // REST API — JSON endpoints for git hooks, scripts, and CLI
    if (req.url?.startsWith('/api/')) {
      // Parse JSON body for POST/DELETE
      const readBody = (): Promise<string> => new Promise((resolve) => {
        let body = '';
        req.on('data', (chunk: Buffer) => { body += chunk; });
        req.on('end', () => resolve(body));
      });

      try {
        // POST endpoints
        if (req.method === 'POST') {
          const raw = await readBody();
          const payload = raw ? JSON.parse(raw) : {};

          if (req.url === '/api/record') {
            const result = await recordContext({
              ...payload,
              namespace: typeof payload.namespace === 'string' ? payload.namespace : undefined,
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              ok: true,
              cid: result.cid,
              conflicts: result.conflicts.length,
              warnings: result.warnings || [],
            }));
          } else if (req.url === '/api/query') {
            const serveMode = payload.serve_mode === 'guidance' ? 'guidance' : 'raw';
            if (serveMode === 'guidance') {
              const guided = await queryContextGuidance({
                ...payload,
                namespace: typeof payload.namespace === 'string' ? payload.namespace : undefined,
              });
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                ok: true,
                guidance: guided.guidance,
                citations: guided.citations,
                results: guided.matches.map(m => m.node),
              }));
            } else {
              const detailed = await queryContextDetailed({
                ...payload,
                namespace: typeof payload.namespace === 'string' ? payload.namespace : undefined,
              });
              const results = detailed.map(result => result.node);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true, results, explain: detailed }));
            }
          } else if (req.url === '/api/aliases') {
            // Add alias: { alias, canonical, source? }
            await addAlias(payload.alias, payload.canonical, payload.source || 'manual');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          } else if (req.url === '/api/namespaces') {
            await addNamespace(payload.namespace, payload.description, payload.owner, {
              default_access: typeof payload.default_access === 'string' ? payload.default_access as AccessLevel : undefined,
              max_access: typeof payload.max_access === 'string' ? payload.max_access as AccessLevel : undefined,
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          } else if (req.url === '/api/admin/stale') {
            const cids = Array.isArray(payload.cids) ? payload.cids.filter((cid: unknown) => typeof cid === 'string') : [];
            const author = typeof payload.author === 'string' && payload.author.trim() ? payload.author : 'unknown';
            const reason = typeof payload.reason === 'string' ? payload.reason : 'bulk stale';

            if (cids.length === 0) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'cids array is required' }));
              return;
            }

            const results = [];
            for (const cid of cids) {
              results.push({
                cid,
                ...(await updateContext({ target: cid, action: 'stale', reason, author })),
              });
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              ok: true,
              updated: results.filter((r: { success: boolean }) => r.success).length,
              results,
            }));
          } else if (req.url === '/api/admin/promote') {
            const cids = Array.isArray(payload.cids) ? payload.cids.filter((cid: unknown) => typeof cid === 'string') : [];
            const author = typeof payload.author === 'string' && payload.author.trim() ? payload.author : 'unknown';
            const reason = typeof payload.reason === 'string' ? payload.reason : 'bulk promote';
            const new_trust = typeof payload.new_trust === 'string' ? payload.new_trust as Trust : undefined;
            const outcome = typeof payload.outcome === 'string' ? payload.outcome as 'success' | 'failure' | 'human' : undefined;
            const evidence = typeof payload.evidence === 'string' ? payload.evidence : undefined;

            if (cids.length === 0) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'cids array is required' }));
              return;
            }

            const results = [];
            for (const cid of cids) {
              results.push({
                cid,
                ...(await updateContext({
                  target: cid,
                  action: 'promote',
                  reason,
                  author,
                  new_trust,
                  outcome,
                  evidence,
                })),
              });
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              ok: true,
              updated: results.filter((r: { success: boolean }) => r.success).length,
              results,
            }));
          } else if (req.url === '/api/admin/resummarize') {
            const source = typeof payload.source === 'string' ? payload.source as Source : undefined;
            const limit = typeof payload.limit === 'number' ? payload.limit : undefined;
            const include_stale = payload.include_stale === true;
            const apply = payload.apply === true;

            const result = await resummarizeEntries({ source, limit, include_stale, apply });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, ...result }));
          } else if (req.url === '/api/review-queue/action') {
            const target = typeof payload.target === 'string' ? payload.target.trim() : '';
            const action = typeof payload.action === 'string' ? payload.action.trim() : '';
            const author = typeof payload.author === 'string' && payload.author.trim() ? payload.author.trim() : 'unknown';
            const reason = typeof payload.reason === 'string' ? payload.reason : undefined;
            const superseded_by = typeof payload.superseded_by === 'string' ? payload.superseded_by : undefined;

            if (!target) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'target is required' }));
              return;
            }

            if (!['promote', 'stale', 'supersede', 'demote', 'expire'].includes(action)) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'action must be one of promote, stale, supersede, demote, expire' }));
              return;
            }

            const result = await updateContext({
              target,
              action: action as 'promote' | 'stale' | 'supersede' | 'demote' | 'expire',
              author,
              reason,
              superseded_by,
            });

            res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: result.success, ...result }));
          } else if (req.url === '/api/pilot-weekly-report/record') {
            const week = typeof payload.week === 'string' && payload.week.trim() ? payload.week.trim() : 'current-week';
            const scope = typeof payload.scope === 'string' && payload.scope.trim() ? payload.scope.trim() : 'shared-context-layer';
            const author = typeof payload.author === 'string' && payload.author.trim() ? payload.author.trim() : 'dashboard-operator';
            const namespace = typeof payload.namespace === 'string' && payload.namespace.trim() ? payload.namespace.trim() : 'default';
            const access = typeof payload.access === 'string' ? payload.access as AccessLevel : undefined;
            const observations = Array.isArray(payload.observations)
              ? payload.observations.filter((item: unknown) => typeof item === 'string').map((item: string) => item.trim()).filter(Boolean)
              : [];
            const nextPriorities = Array.isArray(payload.next_priorities)
              ? payload.next_priorities.filter((item: unknown) => typeof item === 'string').map((item: string) => item.trim()).filter(Boolean)
              : [];
            const report = await runPilotSummary();
            const content = buildPilotWeeklyReport(report, week, scope, {
              observations,
              next_priorities: nextPriorities,
            });
            const result = await recordContext({
              author,
              kind: 'insight',
              source: 'manual',
              namespace,
              access,
              scope: ['shared-context-layer', 'phase-3', 'pilot', 'weekly-report'],
              content,
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              ok: true,
              cid: result.cid,
              week,
              scope,
              content,
              conflicts: result.conflicts.length,
              warnings: result.warnings || [],
            }));
          } else if (req.url === '/api/pilot-observation') {
            const author = typeof payload.author === 'string' && payload.author.trim() ? payload.author.trim() : 'unknown';
            const note = typeof payload.note === 'string' ? payload.note.trim() : '';
            const category = typeof payload.category === 'string' && payload.category.trim() ? payload.category.trim().toLowerCase() : 'general';
            const namespace = typeof payload.namespace === 'string' && payload.namespace.trim() ? payload.namespace.trim() : 'default';
            const access = typeof payload.access === 'string' ? payload.access as AccessLevel : undefined;
            const scope = Array.isArray(payload.scope)
              ? payload.scope.filter((item: unknown) => typeof item === 'string').map((item: string) => item.trim()).filter(Boolean)
              : [];

            if (!note) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'note is required' }));
              return;
            }

            const observationContent = `Pilot observation (${category}): ${note}`;
            const duplicateWindowStart = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
            const recentObservations = await getRecentEntries({
              limit: 100,
              namespace,
              access_max: access,
              since: duplicateWindowStart,
              scope: ['pilot', 'observations', category],
              kind: 'insight',
            });
            const duplicate = recentObservations.find(entry =>
              entry.author === author &&
              entry.namespace === namespace &&
              entry.content === observationContent &&
              entry.trust !== 'stale'
            );

            if (duplicate) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                ok: true,
                cid: duplicate.cid,
                category,
                deduped: true,
                warnings: ['Skipped duplicate pilot observation from the last 24 hours'],
              }));
              return;
            }

            const result = await recordContext({
              author,
              kind: 'insight',
              source: 'manual',
              namespace,
              access,
              scope: Array.from(new Set(['pilot', 'observations', category, ...scope])),
              content: observationContent,
            });

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, cid: result.cid, category, warnings: result.warnings || [] }));
          } else if (req.url === '/api/pilot-weekly-report/render') {
            const week = typeof payload.week === 'string' && payload.week.trim() ? payload.week.trim() : 'current-week';
            const scope = typeof payload.scope === 'string' && payload.scope.trim() ? payload.scope.trim() : 'shared-context-layer';
            const observations = Array.isArray(payload.observations)
              ? payload.observations.filter((item: unknown) => typeof item === 'string').map((item: string) => item.trim()).filter(Boolean)
              : [];
            const nextPriorities = Array.isArray(payload.next_priorities)
              ? payload.next_priorities.filter((item: unknown) => typeof item === 'string').map((item: string) => item.trim()).filter(Boolean)
              : [];
            const report = await runPilotSummary();
            const content = buildPilotWeeklyReport(report, week, scope, {
              observations,
              next_priorities: nextPriorities,
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              ok: true,
              week,
              scope,
              generated_at: new Date().toISOString(),
              content,
            }));
          } else {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Unknown API endpoint' }));
          }
          return;
        }

        // GET endpoints
        if (req.method === 'GET') {
          const url = new URL(req.url, `http://${req.headers.host}`);

          if (url.pathname === '/api/status') {
            const namespace = url.searchParams.get('namespace') || undefined;
            const access_max = (url.searchParams.get('access_max') || undefined) as AccessLevel | undefined;
            const scope = url.searchParams.get('scope')?.split(',').filter(Boolean);
            const status = await getStatus({ namespace, access_max, scope });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, ...status }));
          } else if (url.pathname === '/api/conflicts') {
            const scope = url.searchParams.get('scope')?.split(',').filter(Boolean);
            const result = await getConflicts({ scope, include_resolved: url.searchParams.get('resolved') === 'true' });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, ...result }));
          } else if (url.pathname === '/api/log') {
            const limit = parseInt(url.searchParams.get('limit') || '20', 10);
            const namespace = url.searchParams.get('namespace') || undefined;
            const access_max = (url.searchParams.get('access_max') || undefined) as AccessLevel | undefined;
            const scope = url.searchParams.get('scope')?.split(',').filter(Boolean);
            const kind = url.searchParams.get('kind') as Kind | undefined;
            const entries = await getRecentEntries({ limit, namespace, access_max, scope, kind: kind || undefined });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, entries }));
          } else if (url.pathname === '/api/namespaces') {
            const namespaces = await listNamespaces();
            const registry = await listNamespaceRegistry();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, namespaces, registry }));
          } else if (url.pathname === '/api/governance-summary') {
            const report = await runGovernanceSummary();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/governance-audit') {
            const report = await runGovernanceAudit();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/retention-summary') {
            const report = await runRetentionSummary();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/audit-report') {
            const days = parseInt(url.searchParams.get('days') || '14', 10);
            const report = await runAuditReport(days);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/aliases') {
            const aliases = await listAliases();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, aliases }));
          } else if (url.pathname === '/api/signals') {
            const limit = parseInt(url.searchParams.get('limit') || '20', 10);
            const scope = url.searchParams.get('scope')?.split(',').filter(Boolean);
            const signals = await getVotingSignals({ limit, scope });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, signals }));
          } else if (url.pathname === '/api/metrics') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, ...getMetricsSnapshot() }));
          } else if (url.pathname === '/api/doctor') {
            const report = await runDoctor();
            res.writeHead(report.ok ? 200 : 503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/hygiene') {
            const report = await runHygieneReport();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/pilot-summary') {
            const report = await runPilotSummary();
            res.writeHead(report.ok ? 200 : 503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/pilot-checklist') {
            const report = await runPilotSummary();
            const checklist = buildPilotChecklist(report);
            res.writeHead(report.ok ? 200 : 503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: report.ok, generated_at: new Date().toISOString(), items: checklist }));
          } else if (url.pathname === '/api/pilot-history') {
            const limit = parseInt(url.searchParams.get('limit') || '12', 10);
            const history = await runPilotHistory(limit);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(history));
          } else if (url.pathname === '/api/pilot-metrics') {
            const metrics = await runPilotMetrics();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(metrics));
          } else if (url.pathname === '/api/pilot-trends') {
            const trends = await runPilotTrends();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(trends));
          } else if (url.pathname === '/api/team-pilot-summary') {
            const report = await runTeamPilotSummary();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/pilot-hotspots') {
            const report = await runPilotHotspots();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/pilot-cleanup-candidates') {
            const report = await runPilotCleanupCandidates();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/pilot-operator-digest') {
            const report = await runPilotOperatorDigest();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/pilot-signals') {
            const report = await runPilotSignals();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/pilot-retrospective') {
            const scope = url.searchParams.get('scope') || 'shared-context-layer';
            const report = await runPilotRetrospective(scope);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else if (url.pathname === '/api/pilot-weekly-report') {
            const week = url.searchParams.get('week') || 'current-week';
            const scope = url.searchParams.get('scope') || 'shared-context-layer';
            const report = await runPilotSummary();
            const content = buildPilotWeeklyReport(report, week, scope);
            res.writeHead(report.ok ? 200 : 503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              ok: report.ok,
              week,
              scope,
              generated_at: new Date().toISOString(),
              content,
            }));
          } else if (url.pathname === '/api/review-queue') {
            const limit = parseInt(url.searchParams.get('limit') || '25', 10);
            const include_stale = url.searchParams.get('include_stale') === 'true';
            const scope = url.searchParams.get('scope')?.split(',').filter(Boolean);
            const since = url.searchParams.get('since') || undefined;
            const pilot_mode = url.searchParams.get('pilot_mode') === 'true';
            const sources = url.searchParams.get('sources')?.split(',').filter(Boolean) as Source[] | undefined;
            const exclude_sources = url.searchParams.get('exclude_sources')?.split(',').filter(Boolean) as Source[] | undefined;
            const policies = url.searchParams.get('policies')?.split(',').filter(Boolean) as Array<'durable' | 'promotable' | 'review_only' | 'stale_prone'> | undefined;
            const actions = url.searchParams.get('actions')?.split(',').filter(Boolean) as Array<'review' | 'promote' | 'stale'> | undefined;
            const report = await getReviewQueue({ limit, include_stale, scope, sources, exclude_sources, since, pilot_mode, policies, actions });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(report));
          } else {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Unknown API endpoint' }));
          }
          return;
        }

        // DELETE endpoints
        if (req.method === 'DELETE') {
          const url = new URL(req.url, `http://${req.headers.host}`);
          if (url.pathname === '/api/aliases') {
            const alias = url.searchParams.get('alias');
            if (!alias) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'alias parameter required' }));
              return;
            }
            await removeAlias(alias);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          } else if (url.pathname === '/api/namespaces') {
            const namespace = url.searchParams.get('namespace');
            if (!namespace) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'namespace parameter required' }));
              return;
            }
            const removed = await removeNamespace(namespace);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, removed }));
          } else {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Unknown API endpoint' }));
          }
          return;
        }

        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
      } catch (err) {
        logError('server.api_error', { url: req.url, method: req.method, message: (err as Error).message });
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: (err as Error).message }));
        return;
      }
    }

    // MCP endpoint
    if (req.url === '/mcp') {
      const sessionId = req.headers['mcp-session-id'] as string | undefined;

      // Reuse existing session if we have it
      if (sessionId && transports.has(sessionId)) {
        const transport = transports.get(sessionId)!;
        await transport.handleRequest(req, res);
        return;
      }

      if (req.method === 'POST') {
        // New session (or unknown session ID after restart) — create fresh
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          enableJsonResponse: true,
        });

        const server = createMcpServer();

        transport.onclose = () => {
          const sid = (transport as any).sessionId;
          if (sid) transports.delete(sid);
          server.close().catch(() => {});
        };

        await server.connect(transport);
        await transport.handleRequest(req, res);

        const sid = (transport as any).sessionId;
        if (sid) {
          transports.set(sid, transport);
        }
        return;
      }

      // GET or DELETE without valid session
      if (req.method === 'GET' || req.method === 'DELETE') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid or missing session' }));
        return;
      }

      res.writeHead(405);
      res.end('Method not allowed');
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  httpServer.listen(PORT, HOST, () => {
    logInfo('server.started', {
      version: '0.3.0',
      host: HOST,
      port: PORT,
      mcp_endpoint: `http://${HOST}:${PORT}/mcp`,
      rest_base: `http://${HOST}:${PORT}/api`,
      health: `http://${HOST}:${PORT}/health`,
      conflict_threshold: 0.88,
      duplicate_threshold: 0.95,
      surrealdb: process.env.SURREAL_URL || 'http://127.0.0.1:8000',
      ollama: OLLAMA_URL,
    });
  });

  // Graceful shutdown
  process.on('SIGINT', () => {
    logInfo('server.shutting_down');
    for (const transport of transports.values()) {
      transport.close?.();
    }
    httpServer.close();
    process.exit(0);
  });
}

main().catch(err => {
  logError('server.start_failed', { message: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
