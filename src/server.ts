// Shared Context Layer — MCP Server
// Exposes 6 tools: context_record, context_query, context_status, context_init,
// context_update, context_conflicts
// over streamable HTTP transport for LAN access

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer, IncomingMessage, ServerResponse } from 'http';
import { z } from 'zod';
import { getDb, initSchema } from './db.js';
import {
  recordContext,
  queryContext,
  queryContextDetailed,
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
  type Kind,
  type Tier,
  type Trust,
  type Source,
  type AccessLevel,
  type UpdateAction,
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
    version: '0.2.0',
    checks,
    metrics: getMetricsSnapshot(),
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
    version: '0.2.0',
  });

  // --- Tool: context_record ---
  mcp.tool(
    'context_record',
    'Record a piece of shared context — a decision, convention, discovery, or active work item. Call this when you make architectural decisions, discover gotchas, establish conventions, or start/finish significant work. Scope tags are auto-normalized (e.g. "auth-service" and "authentication" both map to "auth").',
    {
      content: z.string().describe('The knowledge to record'),
      kind: z.enum(['architecture', 'decision', 'convention', 'active_work', 'insight', 'gotcha'])
        .describe('What type of knowledge this is'),
      tier: z.enum(['L0', 'L1', 'L2', 'L3']).optional()
        .describe('Abstraction level (auto-detected from kind if not set)'),
      scope: z.array(z.string()).optional()
        .describe('Module/feature tags, e.g. ["auth", "oauth"]. Tags are auto-normalized.'),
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
    },
    async (params) => {
      try {
        const result = await recordContext({
          content: params.content,
          kind: params.kind as Kind,
          tier: params.tier as Tier | undefined,
          scope: params.scope,
          relates_to: params.relates_to,
          supersedes: params.supersedes,
          author: params.author,
          source: params.source as Source | undefined,
          access: params.access as AccessLevel | undefined,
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
    'Search shared team context using natural language. Returns relevant decisions, conventions, architecture, and insights ranked by semantic similarity. Scope tags are auto-expanded (e.g. querying "auth-service" also matches entries tagged "auth").',
    {
      query: z.string().describe('Natural language query'),
      tiers: z.array(z.enum(['L0', 'L1', 'L2', 'L3'])).optional()
        .describe('Which tiers to search (default: all non-stale)'),
      trust_min: z.enum(['authoritative', 'consensus', 'individual', 'tentative']).optional()
        .describe('Minimum trust level to include'),
      scope: z.array(z.string()).optional()
        .describe('Filter to specific modules/features (auto-expanded with aliases)'),
      since: z.string().optional()
        .describe('Only entries after this ISO datetime'),
      limit: z.number().optional()
        .describe('Max results (default: 10)'),
      sources: z.array(z.enum(['agent_session', 'git_commit', 'pr_description', 'pr_review', 'manual', 'artifact_file'])).optional()
        .describe('Only include results from these source types'),
      exclude_sources: z.array(z.enum(['agent_session', 'git_commit', 'pr_description', 'pr_review', 'manual', 'artifact_file'])).optional()
        .describe('Exclude results from these source types'),
      retrieval_mode: z.enum(['balanced', 'durable', 'full']).optional()
        .describe('balanced keeps current behavior, durable hides low-value commit artifacts by default, full keeps every source class in play'),
      explain: z.boolean().optional()
        .describe('Include ranking metadata that explains why each result matched'),
    },
    async (params) => {
      try {
        const detailed = await queryContextDetailed({
          query: params.query,
          tiers: params.tiers as Tier[] | undefined,
          trust_min: params.trust_min as Trust | undefined,
          scope: params.scope,
          since: params.since,
          limit: params.limit,
          sources: params.sources as Source[] | undefined,
          exclude_sources: params.exclude_sources as Source[] | undefined,
          retrieval_mode: params.retrieval_mode,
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
    'Modify existing context: promote or demote trust level, mark as stale, supersede with newer context, or expire. Use this to curate shared context quality over time.',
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
      scope: z.array(z.string()).optional()
        .describe('Filter to specific modules/features (auto-expanded with aliases)'),
    },
    async (params) => {
      try {
        const status = await getStatus({ scope: params.scope });

        let text = '## Active Work (L2)\n\n';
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
    'Initialize a new agent session with relevant shared context. Call this at the start of every session to load architecture, recent decisions, active work, and unresolved conflicts.',
    {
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
          max_tokens: params.max_tokens,
          agent: params.agent || 'unknown',
          session_id: `mcp-${Date.now()}`,
        });

        let text = '# Shared Context — Session Init\n\n';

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
      res.end(JSON.stringify({ status: 'ok', version: '0.2.0' }));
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
            const result = await recordContext(payload);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              ok: true,
              cid: result.cid,
              conflicts: result.conflicts.length,
              warnings: result.warnings || [],
            }));
          } else if (req.url === '/api/query') {
            const detailed = await queryContextDetailed(payload);
            const results = detailed.map(result => result.node);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, results, explain: detailed }));
          } else if (req.url === '/api/aliases') {
            // Add alias: { alias, canonical, source? }
            await addAlias(payload.alias, payload.canonical, payload.source || 'manual');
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

            if (cids.length === 0) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'cids array is required' }));
              return;
            }

            const results = [];
            for (const cid of cids) {
              results.push({
                cid,
                ...(await updateContext({ target: cid, action: 'promote', reason, author })),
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
            const scope = url.searchParams.get('scope')?.split(',').filter(Boolean);
            const status = await getStatus({ scope });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, ...status }));
          } else if (url.pathname === '/api/conflicts') {
            const scope = url.searchParams.get('scope')?.split(',').filter(Boolean);
            const result = await getConflicts({ scope, include_resolved: url.searchParams.get('resolved') === 'true' });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, ...result }));
          } else if (url.pathname === '/api/log') {
            const limit = parseInt(url.searchParams.get('limit') || '20', 10);
            const scope = url.searchParams.get('scope')?.split(',').filter(Boolean);
            const kind = url.searchParams.get('kind') as Kind | undefined;
            const entries = await getRecentEntries({ limit, scope, kind: kind || undefined });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, entries }));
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
      version: '0.2.0',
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
