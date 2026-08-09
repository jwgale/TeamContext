// Core context engine — content addressing, CRUD, conflict detection
import { createHash } from 'crypto';
import { getDb } from './db.js';
import { generateEmbedding, cosineSimilarity } from './embeddings.js';
import { DateTime } from 'surrealdb';
import { incrementCounter, logWarn } from './telemetry.js';

// Types matching SPEC-v1.md
export type Tier = 'L0' | 'L1' | 'L2' | 'L3';
export type Trust = 'authoritative' | 'consensus' | 'individual' | 'tentative' | 'stale';
export type Kind = 'architecture' | 'decision' | 'convention' | 'active_work' | 'insight' | 'gotcha' | 'procedure';
export type AccessLevel = 'public' | 'internal' | 'confidential' | 'restricted';
export type Source = 'agent_session' | 'git_commit' | 'pr_description' | 'pr_review' | 'manual' | 'artifact_file';
export type UpdateAction = 'promote' | 'demote' | 'stale' | 'supersede' | 'expire';
export type PromoteOutcome = 'success' | 'failure' | 'human';

// Conflict detection thresholds.
// Raised from 0.80 after soak testing: session summaries from the same project
// scored 0.81-0.92 and produced 8 false conflicts in one day. The real conflicts
// (e.g. camelCase vs snake_case conventions) scored ~0.85, but those are better
// caught at a higher threshold with fewer false positives.
const CONFLICT_THRESHOLD = 0.88;
// Entries above this threshold with compatible content are likely duplicates
const DUPLICATE_THRESHOLD = 0.95;

let getDbImpl = getDb;
let generateEmbeddingImpl = generateEmbedding;

export function __setEngineTestDeps(deps: {
  getDb?: typeof getDb;
  generateEmbedding?: typeof generateEmbedding;
}): void {
  if (deps.getDb) getDbImpl = deps.getDb;
  if (deps.generateEmbedding) generateEmbeddingImpl = deps.generateEmbedding;
}

export function __resetEngineTestDeps(): void {
  getDbImpl = getDb;
  generateEmbeddingImpl = generateEmbedding;
}

export interface ContextNodeInput {
  content: string;
  kind: Kind;
  tier?: Tier;
  namespace?: string;
  scope?: string[];
  relates_to?: string[];
  supersedes?: string;
  author: string;
  source?: Source;
  access?: AccessLevel;
  /** When true, skip anti-condense coverage checks on supersedes. */
  allow_lossy?: boolean;
  // Procedure metadata (used when kind === 'procedure'; ignored otherwise)
  when_to_use?: string | null;
  steps?: string | null;
  failure_modes?: string | null;
  evidence_cids?: string[];
  success_count?: number;
  fail_count?: number;
}

export interface ContextNode {
  id: string;
  cid: string;
  content: string;
  summary: string;
  embedding: number[];
  tier: Tier;
  trust: Trust;
  kind: Kind;
  author: string;
  source: Source;
  occurred_at: string;
  ingested_at: string;
  scope: string[];
  namespace: string;
  expiry: string | null;
  access_level: AccessLevel;
  // Procedure metadata (optional; present for kind === 'procedure')
  when_to_use?: string | null;
  steps?: string | null;
  failure_modes?: string | null;
  evidence_cids?: string[];
  success_count?: number;
  fail_count?: number;
}

export interface GuidanceCitation {
  cid: string;
  summary: string;
  kind: Kind;
  tier: Tier;
  trust: Trust;
  score: number;
}

export interface GuidanceResult {
  guidance: string;
  citations: GuidanceCitation[];
  matches: QueryMatch[];
}

export interface StoreHealth {
  namespace: string;
  total_active: number;
  stale_count: number;
  conflict_pairs: number;
  unscoped_active: number;
  procedure_count: number;
  review_only_active: number;
  stale_prone_active: number;
  health_score: number;
  summary_line: string;
}

export interface ConflictPair {
  node_a: ContextNode;
  node_b: ContextNode;
  similarity: number;
}

export interface QueryMatch {
  node: ContextNode;
  score: number;
  ranking_mode: 'semantic' | 'lexical';
  semantic_score: number | null;
  lexical_score: number;
  quality_score: number;
  quality_reasons: string[];
  trust_rationale: string;
  source_rationale: string;
  curation_policy: 'durable' | 'promotable' | 'review_only' | 'stale_prone';
  policy_rationale: string;
  matched_scope: string[];
}

export interface ReviewQueueItem {
  node: ContextNode;
  priority: number;
  severity: 'low' | 'medium' | 'high';
  reasons: string[];
  recommended_action: 'review' | 'promote' | 'stale';
  action_rationale: string;
  curation_policy: 'durable' | 'promotable' | 'review_only' | 'stale_prone';
  policy_rationale: string;
}

export interface NamespaceRegistryEntry {
  namespace: string;
  description: string | null;
  owner: string | null;
  default_access: AccessLevel | null;
  max_access: AccessLevel | null;
}

// --- Scope normalization (DB-backed with in-memory cache) ---

// Seed aliases — loaded into DB on first run, then DB is authoritative
const SEED_ALIASES: Record<string, string> = {
  'auth-service': 'auth',
  'authentication': 'auth',
  'auth-svc': 'auth',
  'billing-service': 'billing',
  'billing-svc': 'billing',
  'payments': 'billing',
  'payment': 'billing',
  'api-gateway': 'api-gateway',
  'gateway': 'api-gateway',
  'apigateway': 'api-gateway',
  'database': 'database',
  'db': 'database',
  'postgres': 'database',
  'postgresql': 'database',
  'webhooks': 'webhooks',
  'webhook': 'webhooks',
  'grpc': 'grpc',
  'protobuf': 'grpc',
  'security': 'security',
  'sec': 'security',
};

// In-memory alias cache — refreshed from DB
let aliasCache: Record<string, string> = {};
let aliasCacheLoaded = false;

// Minimum co-occurrences before auto-learning an alias
const COOCCURRENCE_THRESHOLD = 3;

const AUTO_ALIAS_STOPWORDS = new Set(['service', 'svc', 'module', 'system', 'api']);

function normalizeNamespace(namespace?: string): string {
  const normalized = (namespace || 'default').trim().toLowerCase().replace(/[^a-z0-9:_-]+/g, '-');
  return normalized || 'default';
}

function allowedAccessLevels(accessMax?: AccessLevel): AccessLevel[] {
  const order: AccessLevel[] = ['public', 'internal', 'confidential', 'restricted'];
  const idx = accessMax ? order.indexOf(accessMax) : order.indexOf('internal');
  return order.slice(0, idx >= 0 ? idx + 1 : 2);
}

function accessRank(access: AccessLevel): number {
  return ['public', 'internal', 'confidential', 'restricted'].indexOf(access);
}

async function getNamespaceRegistryEntry(namespace: string): Promise<NamespaceRegistryEntry | null> {
  const db = await getDbImpl();
  const normalized = normalizeNamespace(namespace);
  const [rows] = await db.query<[any[]]>(
    `SELECT * FROM namespace_registry WHERE namespace = $namespace`,
    { namespace: normalized }
  );
  const row = rows?.[0];
  if (!row) return null;
  return {
    namespace: normalizeNamespace(row.namespace),
    description: row.description || null,
    owner: row.owner || null,
    default_access: (row.default_access as AccessLevel | null) || null,
    max_access: (row.max_access as AccessLevel | null) || null,
  };
}

async function resolveNamespaceAccessPolicy(namespace: string, requestedAccess?: AccessLevel): Promise<AccessLevel> {
  const normalized = normalizeNamespace(namespace);

  if (normalized === 'default') {
    const access = requestedAccess || 'internal';
    if (accessRank(access) > accessRank('internal')) {
      throw new Error('confidential or restricted entries must use a registered non-default namespace');
    }
    return access;
  }

  const policy = await getNamespaceRegistryEntry(normalized);
  if (!policy) {
    throw new Error(`namespace "${normalized}" must be registered before use`);
  }

  const resolvedAccess = requestedAccess || policy.default_access || 'internal';
  const maxAccess = policy.max_access || 'restricted';
  if (accessRank(resolvedAccess) > accessRank(maxAccess)) {
    throw new Error(`access level "${resolvedAccess}" exceeds namespace policy max_access "${maxAccess}"`);
  }

  return resolvedAccess;
}

function normalizeAliasToken(token: string): string {
  const trimmed = token.trim().toLowerCase();
  if (trimmed.endsWith('s') && trimmed.length > 3) {
    return trimmed.slice(0, -1);
  }
  return trimmed;
}

function aliasTokens(value: string): string[] {
  return value
    .split(/[^a-z0-9]+/i)
    .map(normalizeAliasToken)
    .filter(token => token.length > 0 && !AUTO_ALIAS_STOPWORDS.has(token));
}

function shouldAutoLearnAlias(a: string, b: string): boolean {
  const normalizedA = a.toLowerCase().replace(/[^a-z0-9]/g, '');
  const normalizedB = b.toLowerCase().replace(/[^a-z0-9]/g, '');

  if (!normalizedA || !normalizedB) return false;
  if (normalizedA === normalizedB) return true;
  if (normalizedA.includes(normalizedB) || normalizedB.includes(normalizedA)) return true;

  const tokensA = aliasTokens(a);
  const tokensB = aliasTokens(b);
  if (tokensA.length === 0 || tokensB.length === 0) return false;

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  const aContainsB = tokensB.every(token => setA.has(token));
  const bContainsA = tokensA.every(token => setB.has(token));

  return aContainsB || bContainsA;
}

export async function loadAliases(): Promise<void> {
  const db = await getDbImpl();

  // Seed on first run: if table is empty, populate from SEED_ALIASES
  const [existing] = await db.query<[any[]]>(`SELECT count() AS c FROM scope_alias GROUP ALL`);
  const count = existing?.[0]?.c ?? 0;

  if (count === 0) {
    for (const [alias, canonical] of Object.entries(SEED_ALIASES)) {
      await db.query(
        `CREATE scope_alias SET alias = $alias, canonical = $canonical, source = 'seed', confidence = 1.0, usage_count = 0, created_at = $now`,
        { alias, canonical, now: new DateTime(new Date().toISOString()) }
      );
    }
    console.log(`Seeded ${Object.keys(SEED_ALIASES).length} scope aliases`);
  }

  // Load all aliases into cache
  const [rows] = await db.query<[any[]]>(`SELECT alias, canonical FROM scope_alias`);
  const cache: Record<string, string> = {};
  if (rows) {
    for (const row of rows) {
      cache[row.alias] = row.canonical;
    }
  }
  aliasCache = cache;
  aliasCacheLoaded = true;
}

function getAliasMap(): Record<string, string> {
  if (!aliasCacheLoaded) {
    // Fallback to seed if cache not loaded yet (shouldn't happen after init)
    return SEED_ALIASES;
  }
  return aliasCache;
}

export async function addAlias(alias: string, canonical: string, source: 'manual' | 'learned' = 'manual', confidence = 1.0): Promise<void> {
  const db = await getDbImpl();
  const lower = alias.toLowerCase().trim();
  const canon = canonical.toLowerCase().trim();

  // Upsert — update if exists, create if not
  const [existing] = await db.query<[any[]]>(
    `SELECT * FROM scope_alias WHERE alias = $alias`,
    { alias: lower }
  );

  if (existing && existing.length > 0) {
    await db.query(
      `UPDATE scope_alias SET canonical = $canonical, source = $source, confidence = $confidence WHERE alias = $alias`,
      { alias: lower, canonical: canon, source, confidence }
    );
  } else {
    await db.query(
      `CREATE scope_alias SET alias = $alias, canonical = $canonical, source = $source, confidence = $confidence, usage_count = 0, created_at = $now`,
      { alias: lower, canonical: canon, source, confidence, now: new DateTime(new Date().toISOString()) }
    );
  }

  // Refresh cache
  aliasCache[lower] = canon;
}

export async function removeAlias(alias: string): Promise<boolean> {
  const db = await getDbImpl();
  const lower = alias.toLowerCase().trim();
  await db.query(`DELETE FROM scope_alias WHERE alias = $alias`, { alias: lower });
  delete aliasCache[lower];
  return true;
}

export async function listAliases(): Promise<Array<{ alias: string; canonical: string; source: string; confidence: number; usage_count: number }>> {
  const db = await getDbImpl();
  const [rows] = await db.query<[any[]]>(`SELECT alias, canonical, source, confidence, usage_count FROM scope_alias ORDER BY canonical, alias`);
  return rows || [];
}

// Track co-occurrence of scopes and learn aliases when threshold is met
async function trackCooccurrence(scopes: string[]): Promise<void> {
  if (scopes.length < 2) return;
  const db = await getDbImpl();
  const now = new DateTime(new Date().toISOString());

  // Track all pairs
  for (let i = 0; i < scopes.length; i++) {
    for (let j = i + 1; j < scopes.length; j++) {
      const [a, b] = [scopes[i], scopes[j]].sort();

      const [existing] = await db.query<[any[]]>(
        `SELECT * FROM scope_cooccurrence WHERE scope_a = $a AND scope_b = $b`,
        { a, b }
      );

      if (existing && existing.length > 0) {
        const newCount = (existing[0].count || 0) + 1;
        await db.query(
          `UPDATE scope_cooccurrence SET count = $count, last_seen = $now WHERE scope_a = $a AND scope_b = $b`,
          { a, b, count: newCount, now }
        );

        // If threshold met and no alias exists, learn one
        // Only auto-learn morphological variants, not arbitrary co-occurrence pairs.
        if (newCount >= COOCCURRENCE_THRESHOLD) {
          const aliases = getAliasMap();
          if (!aliases[a] && !aliases[b] && a !== b && shouldAutoLearnAlias(a, b)) {
            const [canonical, alias] = a.length <= b.length ? [a, b] : [b, a];
            await addAlias(alias, canonical, 'learned', 0.7);
            logWarn('scope_alias.learned', { alias, canonical, cooccurrences: newCount });
          }
        }
      } else {
        await db.query(
          `CREATE scope_cooccurrence SET scope_a = $a, scope_b = $b, count = 1, last_seen = $now`,
          { a, b, now }
        );
      }
    }
  }
}

// Increment usage count for matched aliases
async function bumpAliasUsage(scopes: string[]): Promise<void> {
  const db = await getDbImpl();
  const aliases = getAliasMap();
  for (const tag of scopes) {
    const lower = tag.toLowerCase().trim();
    if (aliases[lower]) {
      await db.query(
        `UPDATE scope_alias SET usage_count = usage_count + 1 WHERE alias = $alias`,
        { alias: lower }
      );
    }
  }
}

export function normalizeScope(scope: string[]): string[] {
  const aliases = getAliasMap();
  const normalized = new Set<string>();
  for (const tag of scope) {
    const lower = tag.toLowerCase().trim();
    const canonical = aliases[lower] || lower;
    normalized.add(canonical);
    if (canonical !== lower) {
      normalized.add(lower);
    }
  }
  return Array.from(normalized);
}

function expandScopeForQuery(scope: string[]): string[] {
  const aliases = getAliasMap();
  const expanded = new Set<string>();
  for (const tag of scope) {
    const lower = tag.toLowerCase().trim();
    expanded.add(lower);
    const canonical = aliases[lower];
    if (canonical) expanded.add(canonical);
    // Reverse — find all aliases that map to the same canonical
    const target = canonical || lower;
    for (const [alias, canon] of Object.entries(aliases)) {
      if (canon === target) expanded.add(alias);
    }
  }
  return Array.from(expanded);
}

// Auto-detect tier from kind if not specified
function inferTier(kind: Kind): Tier {
  switch (kind) {
    case 'architecture': return 'L0';
    case 'decision':
    case 'convention':
    case 'procedure': return 'L1';
    case 'active_work': return 'L2';
    case 'insight':
    case 'gotcha': return 'L3';
  }
}

// Auto-detect trust from tier
function inferTrust(tier: Tier): Trust {
  switch (tier) {
    case 'L0': return 'authoritative';
    case 'L1': return 'consensus';
    case 'L2': return 'individual';
    case 'L3': return 'tentative';
  }
}

// Generate content-addressed ID
function computeCid(content: string, author: string, timestamp: string): string {
  const hash = createHash('sha256');
  hash.update(content);
  hash.update(author);
  hash.update(timestamp);
  return hash.digest('hex').substring(0, 16);
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function stripCommitPrefix(line: string): string {
  return line.replace(/^\[[^\]]+@[a-f0-9]{6,}\]\s*/i, '').trim();
}

function isIgnoredSummaryLine(line: string): boolean {
  return /^(co-authored-by:|files changed:|usage:|# shared context|#\s+\[l\d\/|\[l\d\/)/i.test(line);
}

function isMeaningfulCommitTitle(line: string): boolean {
  if (!line || line.length < 12) return false;
  if (isIgnoredSummaryLine(line)) return false;
  if (/^(add|fix|update|change|refactor|cleanup|wip)$/i.test(line)) return false;
  return true;
}

function truncateSummary(text: string, maxLength = 140): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 3).trimEnd()}...`;
}

function summaryCandidates(content: string, source?: Source): string[] {
  const normalized = content
    .split('\n')
    .map(line => {
      const cleaned = normalizeWhitespace(line.replace(/^[-*#>\d.)\s]+/, ''));
      return source === 'git_commit' ? stripCommitPrefix(cleaned) : cleaned;
    })
    .filter(line => line.length >= 12 && !isIgnoredSummaryLine(line));

  const sentences = content
    .split(/(?<=[.!?])\s+|\n+/)
    .map(part => {
      const cleaned = normalizeWhitespace(part.replace(/^[-*#>\d.)\s]+/, ''));
      return source === 'git_commit' ? stripCommitPrefix(cleaned) : cleaned;
    })
    .filter(part => part.length >= 12 && !isIgnoredSummaryLine(part));

  return Array.from(new Set([...normalized, ...sentences])).slice(0, 12);
}

function scoreSummaryCandidate(candidate: string): number {
  const lower = candidate.toLowerCase();
  let score = 0;

  if (candidate.length >= 40 && candidate.length <= 140) score += 4;
  else if (candidate.length >= 24 && candidate.length <= 180) score += 2;
  else score -= 2;

  if (/^(decision|architecture|convention|observation|active work|insight|gotcha|procedure):/.test(lower)) {
    score += 5;
  }

  if (/\b(should|must|will|use|prefer|avoid|record|fix|support|introduce|replace|improve)\b/.test(lower)) {
    score += 2;
  }

  if (/\b(test data|dummy|placeholder|sample)\b/.test(lower)) {
    score -= 4;
  }

  if (/^\[[^\]]+@[a-f0-9]{6,}\]/.test(candidate)) {
    score -= 6;
  }

  if (/^(co-authored-by:|files changed:|usage:)/i.test(candidate)) {
    score -= 6;
  }

  if (/[,:;]/.test(candidate)) score += 1;
  if (candidate.split(' ').length < 4) score -= 3;

  return score;
}

// Generate a one-line summary from the most useful sentence/line, not just the first one.
function generateSummary(content: string, source?: Source): string {
  if (source === 'git_commit') {
    const firstLine = content
      .split('\n')
      .map(line => stripCommitPrefix(normalizeWhitespace(line)))
      .find(line => line.length > 0);

    if (firstLine && isMeaningfulCommitTitle(firstLine)) {
      return truncateSummary(firstLine, 140);
    }
  }

  const candidates = summaryCandidates(content, source);
  if (candidates.length === 0) {
    return truncateSummary(normalizeWhitespace(content), 140);
  }

  const best = candidates
    .map(candidate => ({ candidate, score: scoreSummaryCandidate(candidate) }))
    .sort((a, b) => b.score - a.score)[0]?.candidate;

  return truncateSummary(best || candidates[0], 140);
}

export function __summarizeContentForTest(content: string, source?: Source): string {
  return generateSummary(content, source);
}

function normalizeText(text: string): string {
  return text.toLowerCase();
}

function tokenizeQuery(query: string): string[] {
  return Array.from(new Set(
    normalizeText(query)
      .split(/[^a-z0-9]+/)
      .map(token => token.trim())
      .filter(token => token.length >= 2)
  ));
}

function lexicalScore(query: string, node: ContextNode): number {
  const haystacks = [
    normalizeText(node.summary || ''),
    normalizeText(node.content || ''),
    ...(node.scope || []).map(normalizeText),
  ];
  const tokens = tokenizeQuery(query);

  if (tokens.length === 0) {
    const normalizedQuery = normalizeText(query).trim();
    return normalizedQuery && haystacks.some(text => text.includes(normalizedQuery)) ? 1 : 0;
  }

  let score = 0;
  for (const token of tokens) {
    for (const text of haystacks) {
      if (text.includes(token)) {
        score += 1;
        break;
      }
    }
  }
  return score;
}

function trustWeight(trust: Trust): number {
  switch (trust) {
    case 'authoritative': return 0.06;
    case 'consensus': return 0.045;
    case 'individual': return 0.02;
    case 'tentative': return 0;
    case 'stale': return -1;
  }
}

function explainTrust(trust: Trust): string {
  switch (trust) {
    case 'authoritative': return 'authoritative: canonical team guidance, highest default reliability';
    case 'consensus': return 'consensus: shared team agreement, usually durable';
    case 'individual': return 'individual: useful working context, but not team-wide policy';
    case 'tentative': return 'tentative: exploratory context, verify before relying on it';
    case 'stale': return 'stale: superseded or no longer reliable';
  }
}

function tierWeight(tier: Tier): number {
  switch (tier) {
    case 'L0': return 0.03;
    case 'L1': return 0.02;
    case 'L2': return 0.01;
    case 'L3': return 0;
  }
}

function sourceWeight(source: Source): number {
  switch (source) {
    case 'manual': return 0.02;
    case 'artifact_file': return 0.015;
    case 'pr_description': return 0.01;
    case 'pr_review': return 0.01;
    case 'agent_session': return 0.005;
    case 'git_commit': return -0.03;
  }
}

function explainSource(source: Source): string {
  switch (source) {
    case 'manual': return 'manual: deliberately captured by a human or operator';
    case 'artifact_file': return 'artifact_file: sourced from a durable project artifact such as a spec or roadmap';
    case 'pr_description': return 'pr_description: extracted from change intent, often higher signal than raw commits';
    case 'pr_review': return 'pr_review: curated review conclusions, risks, and requested changes from pull request discussion';
    case 'agent_session': return 'agent_session: useful session memory, but may reflect local reasoning rather than settled policy';
    case 'git_commit': return 'git_commit: good implementation trace, but often noisier than durable knowledge artifacts';
  }
}

export function classifyCurationPolicy(node: ContextNode): {
  policy: 'durable' | 'promotable' | 'review_only' | 'stale_prone';
  rationale: string;
} {
  const durableKinds = new Set<Kind>(['architecture', 'decision', 'convention', 'procedure']);
  const durableSources = new Set<Source>(['artifact_file', 'manual', 'pr_description', 'pr_review']);
  const promotableKinds = new Set<Kind>(['architecture', 'decision', 'convention', 'gotcha', 'insight', 'procedure']);

  if ((node.source === 'git_commit') || (node.source === 'agent_session' && node.kind === 'active_work')) {
    return {
      policy: 'stale_prone',
      rationale: 'trace-style or temporary workflow context should usually age out unless someone promotes it',
    };
  }

  if (node.trust !== 'stale' && (node.trust === 'authoritative' || node.trust === 'consensus') && durableKinds.has(node.kind) && durableSources.has(node.source)) {
    return {
      policy: 'durable',
      rationale: 'high-trust architectural or decision context from a durable source should remain broadly retrievable',
    };
  }

  if (node.trust === 'individual' && promotableKinds.has(node.kind) && durableSources.has(node.source)) {
    return {
      policy: 'promotable',
      rationale: 'individual context from a durable source can be promoted after team validation',
    };
  }

  return {
    policy: 'review_only',
    rationale: 'useful context, but it should be reviewed deliberately before becoming durable shared memory',
  };
}

export function isLikelyPilotNoise(node: ContextNode): boolean {
  const metaPattern = /^(phase \d+ .* tranche:|complete phase \d+|pilot weekly report for |likely test noise active:|stale-prone active:|review queue:|trace backlog:)/i;
  const testLikePattern = /(^test[-_:])|\b(test data|demo|sample|dummy|placeholder|fixture|throwaway)\b/i;
  if ((node.scope || []).includes('weekly-report')) return false;
  if ((node.scope || []).includes('pilot') && (node.scope || []).includes('execution')) return false;
  if (metaPattern.test(node.summary || '') || metaPattern.test(node.content || '')) return false;
  if ((node.scope || []).includes('observations')) return true;
  if ((node.scope || []).some(tag => /^test/i.test(tag))) return true;
  return testLikePattern.test(node.summary || '') || testLikePattern.test(node.content || '');
}

function qualitySignals(node: ContextNode, matchedScope: string[]): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;

  const trustBoost = trustWeight(node.trust);
  if (trustBoost !== 0) {
    score += trustBoost;
    reasons.push(`trust:${node.trust}${trustBoost > 0 ? '+' : ''}${trustBoost.toFixed(3)}`);
  }

  const tierBoost = tierWeight(node.tier);
  if (tierBoost !== 0) {
    score += tierBoost;
    reasons.push(`tier:${node.tier}+${tierBoost.toFixed(3)}`);
  }

  const sourceBoost = sourceWeight(node.source);
  if (sourceBoost !== 0) {
    score += sourceBoost;
    reasons.push(`source:${node.source}${sourceBoost > 0 ? '+' : ''}${sourceBoost.toFixed(3)}`);
  }

  if (matchedScope.length > 0) {
    const scopeBoost = Math.min(0.04, matchedScope.length * 0.02);
    score += scopeBoost;
    reasons.push(`scope:+${scopeBoost.toFixed(3)}`);
  }

  const policy = classifyCurationPolicy(node).policy;
  const policyBoost = policy === 'durable'
    ? 0.025
    : policy === 'promotable'
      ? 0.01
      : policy === 'stale_prone'
        ? -0.02
        : 0;
  if (policyBoost !== 0) {
    score += policyBoost;
    reasons.push(`policy:${policy}${policyBoost > 0 ? '+' : ''}${policyBoost.toFixed(3)}`);
  }

  return { score, reasons };
}

function isSupportTelemetryEntry(node: ContextNode): boolean {
  const scope = node.scope || [];
  if (scope.includes('observations')) return true;
  if (scope.includes('weekly-report')) return true;
  if (scope.includes('pilot') && scope.includes('execution')) return true;
  return false;
}

function isSupportToolingEntry(node: ContextNode): boolean {
  if (isSupportTelemetryEntry(node)) return true;
  if (node.source === 'git_commit') return true;

  const summary = `${node.summary || ''}\n${node.content || ''}`;
  if (/^(phase \d+ .* tranche:|phase \d+ completion:|complete phase \d+|pilot weekly report for |likely test noise active:|stale-prone active:|review queue:|trace backlog:)/im.test(summary)) {
    return true;
  }

  return false;
}

function isSupportTelemetryFocusedQuery(opts: {
  query: string;
  scope?: string[];
}): boolean {
  const query = opts.query.toLowerCase();
  const expandedScope = new Set(expandScopeForQuery(opts.scope || []));

  if (
    expandedScope.has('observations') ||
    expandedScope.has('pilot') ||
    expandedScope.has('weekly-report') ||
    expandedScope.has('helped') ||
    expandedScope.has('hurt') ||
    expandedScope.has('false_positive') ||
    expandedScope.has('missing_context')
  ) {
    return true;
  }

  return /\b(observation|observations|pilot|weekly report|weekly-report|helped|hurt|false positive|missing context|cleanup|promotion)\b/.test(query);
}

// --- Anti-condense helpers (supersede claim coverage) ---

const DROP_CLAIM_MARKER = /dropped:|no longer true:|supersedes claim:/i;

function extractClaims(text: string): string[] {
  const raw = (text || '')
    .split(/[.\n]+/)
    .map(part => normalizeWhitespace(part.replace(/^[-*#>\d.)\s]+/, '')))
    .filter(part => part.length >= 24)
    .filter(part => !isIgnoredSummaryLine(part))
    .filter(part => !/^#{1,6}\s/.test(part));
  return Array.from(new Set(raw)).slice(0, 40);
}

function significantTokens(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter(token => token.length > 3);
}

function claimCoveredByNew(claim: string, newText: string): boolean {
  const newLower = (newText || '').toLowerCase();
  const tokens = significantTokens(claim);
  if (tokens.length === 0) return true;
  const hits = tokens.filter(token => newLower.includes(token)).length;
  if (hits / tokens.length >= 0.5) return true;

  // Explicit drop markers: a drop-marker line that shares significant tokens covers the claim.
  if (DROP_CLAIM_MARKER.test(newText || '')) {
    const lines = (newText || '').split('\n');
    for (const line of lines) {
      if (!DROP_CLAIM_MARKER.test(line)) continue;
      const lineTokens = significantTokens(line);
      if (lineTokens.length === 0) continue;
      const lineHits = tokens.filter(token => lineTokens.includes(token) || line.toLowerCase().includes(token)).length;
      if (lineHits / tokens.length >= 0.3) return true;
      // Whole claim snippet explicitly dropped
      if (line.toLowerCase().includes(claim.slice(0, Math.min(40, claim.length)).toLowerCase())) return true;
    }
  }
  return false;
}

function findUncoveredClaims(oldNode: ContextNode, newContent: string, newSummary: string): string[] {
  const oldText = `${oldNode.summary || ''}\n${oldNode.content || ''}`;
  const newText = `${newSummary || ''}\n${newContent || ''}`;
  const claims = extractClaims(oldText);
  return claims.filter(claim => !claimCoveredByNew(claim, newText));
}

function procedureMetaFromInput(input: ContextNodeInput): {
  when_to_use: string | null;
  steps: string | null;
  failure_modes: string | null;
  evidence_cids: string[];
  success_count: number;
  fail_count: number;
} {
  if (input.kind !== 'procedure') {
    return {
      when_to_use: null,
      steps: null,
      failure_modes: null,
      evidence_cids: [],
      success_count: 0,
      fail_count: 0,
    };
  }
  return {
    when_to_use: input.when_to_use ?? null,
    steps: input.steps ?? null,
    failure_modes: input.failure_modes ?? null,
    evidence_cids: Array.isArray(input.evidence_cids) ? input.evidence_cids : [],
    success_count: typeof input.success_count === 'number' ? input.success_count : 0,
    fail_count: typeof input.fail_count === 'number' ? input.fail_count : 0,
  };
}

export async function recordContext(input: ContextNodeInput): Promise<{ cid: string; conflicts: ConflictPair[]; warnings: string[] }> {
  const now = new Date().toISOString();
  const warnings: string[] = [];

  // --- Input validation ---
  if (!input.content || input.content.trim().length === 0) {
    throw new Error('Content is required and cannot be empty');
  }
  if (!input.author || input.author.trim().length === 0) {
    throw new Error('Author is required');
  }
  if (input.content.length > 50000) {
    throw new Error('Content exceeds maximum length of 50,000 characters');
  }

  const db = await getDbImpl();

  const tier = input.tier || inferTier(input.kind);
  const trust = inferTrust(tier);
  const cid = computeCid(input.content, input.author, now);
  const resolvedSource = input.source || 'agent_session';
  const summary = generateSummary(input.content, resolvedSource);
  const namespace = normalizeNamespace(input.namespace);
  const normalizedScope = normalizeScope(input.scope || []);
  const accessLevel = await resolveNamespaceAccessPolicy(namespace, input.access);
  const procedureMeta = procedureMetaFromInput(input);

  // --- L0 scope uniqueness enforcement ---
  // Stateright model checker proved that without this guard, two agents can
  // independently create conflicting L0 entries in the same scope.
  let supersededL0Ids: string[] = [];
  if (tier === 'L0' && normalizedScope.length > 0) {
    const expandedScope = expandScopeForQuery(normalizedScope);
    const [existingL0] = await db.query<[ContextNode[]]>(
      `SELECT * FROM context_node WHERE tier = 'L0' AND trust != 'stale' AND namespace = $namespace AND scope CONTAINSANY $scope`,
      { namespace, scope: expandedScope }
    );
    if (existingL0 && existingL0.length > 0) {
      // Auto-supersede existing L0 nodes in this scope
      for (const existing of existingL0) {
        await db.query(`UPDATE $id SET trust = 'stale'`, { id: (existing as any).id });
        supersededL0Ids.push((existing as any).id);
        warnings.push(
          `Auto-superseded existing L0 entry "${existing.summary || existing.cid}" in overlapping scope`
        );
      }
    }
  }

  // --- Embedding generation with fallback ---
  let embedding: number[];
  try {
    embedding = await generateEmbeddingImpl(input.content);
  } catch (err) {
    warnings.push(`Embedding generation failed: ${(err as Error).message}. Node recorded without embedding.`);
    embedding = [];
  }

  // Create the node
  const [created] = await db.query<[ContextNode[]]>(
    `CREATE context_node SET
      cid = $cid,
      content = $content,
      summary = $summary,
      embedding = $embedding,
      tier = $tier,
      trust = $trust,
      kind = $kind,
      author = $author,
      source = $source,
      occurred_at = $occurred_at,
      ingested_at = $ingested_at,
      scope = $scope,
      namespace = $namespace,
      access_level = $access_level,
      when_to_use = $when_to_use,
      steps = $steps,
      failure_modes = $failure_modes,
      evidence_cids = $evidence_cids,
      success_count = $success_count,
      fail_count = $fail_count`,
    {
      cid,
      content: input.content,
      summary,
      embedding,
      tier,
      trust,
      kind: input.kind,
      author: input.author,
      source: resolvedSource,
      occurred_at: new DateTime(now),
      ingested_at: new DateTime(now),
      scope: normalizedScope,
      namespace,
      access_level: accessLevel,
      when_to_use: procedureMeta.when_to_use,
      steps: procedureMeta.steps,
      failure_modes: procedureMeta.failure_modes,
      evidence_cids: procedureMeta.evidence_cids,
      success_count: procedureMeta.success_count,
      fail_count: procedureMeta.fail_count,
    }
  );
  incrementCounter('records_created');

  const nodeId = (created as any)?.[0]?.id;

  // Create supersede edges for auto-superseded L0 nodes
  if (nodeId && supersededL0Ids.length > 0) {
    for (const oldId of supersededL0Ids) {
      await db.query(
        `RELATE $from->supersedes->$to`,
        { from: nodeId, to: oldId }
      );
    }
  }

  // Create relationship edges
  if (input.relates_to && nodeId) {
    for (const relatedCid of input.relates_to) {
      const [targets] = await db.query<[ContextNode[]]>(
        `SELECT * FROM context_node WHERE cid = $cid`,
        { cid: relatedCid }
      );
      if (targets && targets.length > 0) {
        await db.query(
          `RELATE $from->related_to->$to`,
          { from: nodeId, to: (targets[0] as any).id }
        );
      }
    }
  }

  if (input.supersedes && nodeId) {
    const [targets] = await db.query<[ContextNode[]]>(
      `SELECT * FROM context_node WHERE cid = $cid`,
      { cid: input.supersedes }
    );
    if (targets && targets.length > 0) {
      const oldNode = targets[0] as ContextNode;
      // Anti-condense: warn when new content drops old claims (default allow)
      if (!input.allow_lossy) {
        const uncovered = findUncoveredClaims(oldNode, input.content, summary);
        if (uncovered.length > 0) {
          const snippets = uncovered.slice(0, 5).map(c => `"${c.slice(0, 80)}"`).join('; ');
          warnings.push(
            `Anti-condense: new content may drop ${uncovered.length} claim(s) from superseded ${input.supersedes}: ${snippets}`
          );
          if (oldNode.kind === 'procedure' && input.kind === 'procedure') {
            warnings.push(
              'Procedure supersede: carry forward steps/failure_modes (or mark dropped: / no longer true: / supersedes claim:).'
            );
          }
        }
      }
      await db.query(
        `RELATE $from->supersedes->$to`,
        { from: nodeId, to: (oldNode as any).id }
      );
      // Mark superseded node as stale
      await db.query(
        `UPDATE $id SET trust = 'stale'`,
        { id: (oldNode as any).id }
      );
    }
  }

  // Detect semantic conflicts — check existing nodes in same scope
  const conflicts = await detectConflicts(cid, embedding, normalizedScope, namespace, nodeId, input.author, input.kind, input.source);

  // Track scope co-occurrence for alias learning
  await trackCooccurrence(normalizedScope);
  // Bump usage counts for matched aliases
  await bumpAliasUsage(input.scope || []);

  // Audit log
  await db.query(
    `CREATE audit_log SET
      timestamp = $ts,
      operation = 'record',
      agent_id = $agent,
      engineer = $engineer,
      scopes_accessed = $scopes`,
    {
      ts: new DateTime(now),
      agent: input.author,
      engineer: input.author.split('-')[0],
      scopes: normalizedScope,
    }
  );

  return { cid, conflicts, warnings };
}

// Kinds that represent progress updates rather than competing claims.
// Same-author entries of these kinds should not conflict with each other.
const PROGRESS_KINDS: Set<string> = new Set(['active_work', 'insight', 'gotcha']);

async function detectConflicts(
  newCid: string,
  newEmbedding: number[],
  scope: string[],
  namespace: string,
  newNodeId: string,
  author: string,
  kind: Kind,
  source?: Source,
): Promise<ConflictPair[]> {
  const db = await getDbImpl();
  const conflicts: ConflictPair[] = [];

  // Find nodes in overlapping scopes (exclude the node we just created)
  // Use expanded scope for broader matching
  let query: string;
  let params: Record<string, unknown>;

  // Bound candidate set to prevent unbounded scans on large databases
  const CONFLICT_SCAN_LIMIT = 200;

  if (scope.length > 0) {
    const expandedScope = expandScopeForQuery(scope);
    query = `SELECT * FROM context_node WHERE cid != $cid AND namespace = $namespace AND scope CONTAINSANY $scope AND trust != 'stale' LIMIT ${CONFLICT_SCAN_LIMIT}`;
    params = { cid: newCid, namespace, scope: expandedScope };
  } else {
    query = `SELECT * FROM context_node WHERE cid != $cid AND namespace = $namespace AND trust != 'stale' LIMIT ${CONFLICT_SCAN_LIMIT}`;
    params = { cid: newCid, namespace };
  }

  const [candidates] = await db.query<[ContextNode[]]>(query, params);

  if (!candidates) return conflicts;

  // Skip conflict detection if the new node has no embedding (fallback mode)
  if (!newEmbedding || newEmbedding.length === 0) return conflicts;

  for (const candidate of candidates) {
    if (!candidate.embedding || candidate.embedding.length === 0) continue;

    // Skip same-author progress entries — session summaries, insights, and
    // gotchas from the same author are updates, not contradictions.
    if (candidate.author === author && PROGRESS_KINDS.has(kind) && PROGRESS_KINDS.has(candidate.kind)) {
      continue;
    }

    // Skip git commit vs git commit — commits from the same repo are always
    // semantically similar. Cross-source conflicts (commit vs decision) still fire.
    if (source === 'git_commit' && candidate.source === 'git_commit') {
      continue;
    }

    const similarity = cosineSimilarity(newEmbedding, candidate.embedding);

    if (similarity > CONFLICT_THRESHOLD) {
      const isDuplicate = similarity > DUPLICATE_THRESHOLD;

      conflicts.push({
        node_a: { cid: newCid } as ContextNode,
        node_b: candidate,
        similarity,
      });
      incrementCounter('conflicts_detected');

      // Create conflicts_with edge
      if (newNodeId && (candidate as any).id) {
        await db.query(
          `RELATE $from->conflicts_with->$to SET similarity = $sim, is_duplicate = $dup, detected_at = $ts`,
          {
            from: newNodeId,
            to: (candidate as any).id,
            sim: similarity,
            dup: isDuplicate,
            ts: new DateTime(new Date().toISOString()),
          }
        );
      }
    }
  }

  return conflicts;
}

export async function queryContextDetailed(opts: {
  query: string;
  tiers?: Tier[];
  trust_min?: Trust;
  namespace?: string;
  access_max?: AccessLevel;
  scope?: string[];
  since?: string;
  limit?: number;
  sources?: Source[];
  exclude_sources?: Source[];
  retrieval_mode?: 'balanced' | 'durable' | 'full';
  /** raw (default) or guidance — ranking is identical; guidance synthesis is separate. */
  serve_mode?: 'raw' | 'guidance';
}): Promise<QueryMatch[]> {
  const db = await getDbImpl();
  const startTime = Date.now();
  incrementCounter('queries_executed');

  // Generate embedding for the query
  let queryEmbedding: number[] = [];
  try {
    queryEmbedding = await generateEmbeddingImpl(opts.query);
  } catch (err) {
    logWarn('query.embedding_fallback', { query: opts.query, message: (err as Error).message });
  }

  // Build filter conditions
  const conditions: string[] = ["trust != 'stale'"];
  const params: Record<string, unknown> = {};

  conditions.push('namespace = $namespace');
  params.namespace = normalizeNamespace(opts.namespace);
  conditions.push('access_level IN $allowed_access');
  params.allowed_access = allowedAccessLevels(opts.access_max);

  if (opts.tiers && opts.tiers.length > 0) {
    conditions.push('tier IN $tiers');
    params.tiers = opts.tiers;
  }

  if (opts.scope && opts.scope.length > 0) {
    // Expand scope to include aliases for broader matching
    const expandedScope = expandScopeForQuery(opts.scope);
    conditions.push('scope CONTAINSANY $scope');
    params.scope = expandedScope;
  }

  if (opts.since) {
    conditions.push('occurred_at >= $since');
    params.since = new DateTime(opts.since);
  }

  const retrievalMode = opts.retrieval_mode || 'balanced';
  if (retrievalMode === 'durable' && !opts.sources && !opts.exclude_sources) {
    conditions.push('source NOT IN $excluded_sources');
    params.excluded_sources = ['git_commit'];
  }

  if (opts.sources && opts.sources.length > 0) {
    conditions.push('source IN $sources');
    params.sources = opts.sources;
  }

  if (opts.exclude_sources && opts.exclude_sources.length > 0) {
    conditions.push('source NOT IN $excluded_sources');
    params.excluded_sources = opts.exclude_sources;
  }

  const trustOrder: Trust[] = ['authoritative', 'consensus', 'individual', 'tentative', 'stale'];
  if (opts.trust_min) {
    const minIndex = trustOrder.indexOf(opts.trust_min);
    const allowedTrusts = trustOrder.slice(0, minIndex + 1);
    conditions.push('trust IN $allowed_trusts');
    params.allowed_trusts = allowedTrusts;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = opts.limit || 10;

  const [results] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node ${whereClause}`,
    params
  );

  if (!results || results.length === 0) return [];

  const useSemanticRanking = queryEmbedding.length > 0;
  const hasExplicitSourceControls = !!((opts.sources && opts.sources.length > 0) || (opts.exclude_sources && opts.exclude_sources.length > 0));
  const broadDefaultFilter = retrievalMode !== 'full' && !hasExplicitSourceControls;
  const supportTelemetryFocusedQuery = isSupportTelemetryFocusedQuery(opts);

  // Rank semantically when embeddings are available, otherwise degrade to lexical matching.
  const scopedQuery = opts.scope && opts.scope.length > 0 ? new Set(expandScopeForQuery(opts.scope)) : null;

  const scored = results
    .map(r => {
      const semanticScore = useSemanticRanking && r.embedding && r.embedding.length > 0
        ? cosineSimilarity(queryEmbedding, r.embedding)
        : -1;
      const lexical = lexicalScore(opts.query, r);
      const matchedScope = scopedQuery ? (r.scope || []).filter(tag => scopedQuery.has(tag)) : [];
      const quality = qualitySignals(r, matchedScope);
      const score = semanticScore >= 0
        ? semanticScore + (lexical * 0.01) + quality.score
        : lexical + quality.score;
      return {
        node: r,
        score,
        ranking_mode: semanticScore >= 0 ? 'semantic' as const : 'lexical' as const,
        semantic_score: semanticScore >= 0 ? semanticScore : null,
        lexical_score: lexical,
        quality_score: quality.score,
        quality_reasons: quality.reasons,
        trust_rationale: explainTrust(r.trust),
        source_rationale: explainSource(r.source),
        curation_policy: classifyCurationPolicy(r).policy,
        policy_rationale: classifyCurationPolicy(r).rationale,
        matched_scope: matchedScope,
      };
    })
    .filter(item => {
      if (!useSemanticRanking) {
        return item.lexical_score > 0;
      }
      return item.score > 0;
    });

  const preferred = scored.filter(item => {
    if (!broadDefaultFilter) return true;
    if (item.node.source === 'git_commit') return false;
    if (isSupportTelemetryEntry(item.node) && !supportTelemetryFocusedQuery) return false;
    return true;
  });

  const nonTelemetryFallback = scored.filter(item => {
    if (!broadDefaultFilter) return true;
    if (isSupportTelemetryEntry(item.node) && !supportTelemetryFocusedQuery) return false;
    return true;
  });

  const filtered = broadDefaultFilter
    ? preferred.length > 0
      ? preferred
      : nonTelemetryFallback
    : scored;

  const ranked = filtered
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  // Audit log
  const elapsed = Date.now() - startTime;
  await db.query(
    `CREATE audit_log SET
      timestamp = $ts,
      operation = 'query',
      agent_id = 'system',
      engineer = 'system',
      query = $query,
      results_count = $count,
      response_time_ms = $elapsed`,
    {
      ts: new DateTime(new Date().toISOString()),
      query: opts.query,
      count: ranked.length,
      elapsed,
    }
  );

  return ranked;
}

export async function queryContext(opts: {
  query: string;
  tiers?: Tier[];
  trust_min?: Trust;
  namespace?: string;
  access_max?: AccessLevel;
  scope?: string[];
  since?: string;
  limit?: number;
  sources?: Source[];
  exclude_sources?: Source[];
  retrieval_mode?: 'balanced' | 'durable' | 'full';
  serve_mode?: 'raw' | 'guidance';
}): Promise<ContextNode[]> {
  const results = await queryContextDetailed(opts);
  return results.map(result => result.node);
}

const GUIDANCE_KIND_PRIORITY: Record<string, number> = {
  procedure: 6,
  decision: 5,
  architecture: 4,
  gotcha: 3,
  convention: 2,
  insight: 1,
  active_work: 0,
};

const TRUST_RANK: Record<string, number> = {
  authoritative: 4,
  consensus: 3,
  individual: 2,
  tentative: 1,
  stale: 0,
};

function trimGuidanceText(text: string, maxLen = 160): string {
  const cleaned = normalizeWhitespace(text || '');
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3).trimEnd()}...`;
}

function buildGuidanceText(query: string, matches: QueryMatch[]): string {
  if (matches.length === 0) {
    return `Guidance for: ${query}\n\nNo matching context found.`;
  }

  const lines: string[] = [`Guidance for: ${query}`];
  const procedures = matches.filter(m => m.node.kind === 'procedure');
  if (procedures.length > 0) {
    lines.push('');
    lines.push('Do this:');
    for (const match of procedures.slice(0, 3)) {
      const n = match.node;
      const body = n.when_to_use || n.steps || n.summary || n.content;
      lines.push(`- ${trimGuidanceText(body, 140)} [cid:${n.cid}]`);
    }
  }

  // Prefer higher trust/tier/procedure/decision/architecture/gotcha
  const ranked = [...matches].sort((a, b) => {
    const kindDelta = (GUIDANCE_KIND_PRIORITY[b.node.kind] || 0) - (GUIDANCE_KIND_PRIORITY[a.node.kind] || 0);
    if (kindDelta !== 0) return kindDelta;
    const trustDelta = (TRUST_RANK[b.node.trust] || 0) - (TRUST_RANK[a.node.trust] || 0);
    if (trustDelta !== 0) return trustDelta;
    return b.score - a.score;
  });

  const bulletBudget = Math.min(8, Math.max(3, ranked.length));
  const usedCids = new Set(procedures.slice(0, 3).map(m => m.node.cid));
  lines.push('');
  lines.push('Key context:');
  for (const match of ranked) {
    if (usedCids.has(match.node.cid)) continue;
    if (lines.filter(l => l.startsWith('- ')).length >= bulletBudget) break;
    lines.push(`- ${trimGuidanceText(match.node.summary || match.node.content, 140)} [cid:${match.node.cid}]`);
    usedCids.add(match.node.cid);
  }

  // Surface uncertainty when top matches share scope but diverge in content
  for (let i = 0; i < Math.min(matches.length, 5); i++) {
    for (let j = i + 1; j < Math.min(matches.length, 5); j++) {
      const a = matches[i].node;
      const b = matches[j].node;
      const scopeA = new Set(a.scope || []);
      const scopeOverlap = (b.scope || []).some(s => scopeA.has(s));
      if (!scopeOverlap && (a.scope || []).length > 0) continue;
      const tokensA = new Set(significantTokens(a.content || a.summary || ''));
      const tokensB = significantTokens(b.content || b.summary || '');
      if (tokensA.size === 0 || tokensB.length === 0) continue;
      const overlap = tokensB.filter(t => tokensA.has(t)).length / Math.max(tokensB.length, 1);
      // Similar scope/topic but low content overlap → potential conflict
      if (overlap < 0.35 && (a.summary || '') !== (b.summary || '')) {
        lines.push(
          `- Uncertainty: conflicting guidance between [cid:${a.cid}] and [cid:${b.cid}] — verify before acting.`
        );
        break;
      }
    }
    if (lines.some(l => l.includes('Uncertainty:'))) break;
  }

  // Ensure 3–8 bullets when possible
  const bullets = lines.filter(l => l.startsWith('- '));
  if (bullets.length > 8) {
    // Rebuild keeping header sections + first 8 bullets
    const rebuilt: string[] = [];
    let bulletCount = 0;
    for (const line of lines) {
      if (line.startsWith('- ')) {
        if (bulletCount >= 8) continue;
        bulletCount++;
      }
      rebuilt.push(line);
    }
    return rebuilt.join('\n');
  }

  return lines.join('\n');
}

export async function queryContextGuidance(opts: {
  query: string;
  tiers?: Tier[];
  trust_min?: Trust;
  namespace?: string;
  access_max?: AccessLevel;
  scope?: string[];
  since?: string;
  limit?: number;
  sources?: Source[];
  exclude_sources?: Source[];
  retrieval_mode?: 'balanced' | 'durable' | 'full';
}): Promise<GuidanceResult> {
  const limit = opts.limit ?? 5;
  const matches = await queryContextDetailed({ ...opts, limit, serve_mode: 'guidance' });
  const guidance = buildGuidanceText(opts.query, matches);
  const citations: GuidanceCitation[] = matches.map(m => ({
    cid: m.node.cid,
    summary: m.node.summary || '',
    kind: m.node.kind,
    tier: m.node.tier,
    trust: m.node.trust,
    score: m.score,
  }));
  return { guidance, citations, matches };
}

export async function updateContext(opts: {
  target: string;
  action: UpdateAction;
  new_trust?: Trust;
  reason?: string;
  superseded_by?: string;
  author: string;
  /** Outcome gate for procedure promote: success | failure | human */
  outcome?: PromoteOutcome;
  /** Free-text evidence (PR URL, CI id, reason) — audited in message */
  evidence?: string;
  /** When true, supersede fails if new content drops old claims */
  strict_preserve?: boolean;
  /** When true, skip anti-condense checks on supersede */
  allow_lossy?: boolean;
}): Promise<{ success: boolean; message: string }> {
  const db = await getDbImpl();
  incrementCounter('context_updates');

  // Find the target node
  const [targets] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE cid = $cid`,
    { cid: opts.target }
  );

  if (!targets || targets.length === 0) {
    return { success: false, message: `No context node found with CID: ${opts.target}` };
  }

  const node = targets[0] as any;
  const now = new Date().toISOString();
  const evidenceNote = opts.evidence ? ` (evidence: ${opts.evidence})` : '';

  // Guard: cannot modify stale nodes (stale marking is idempotent, promote is explicitly guarded below)
  if (node.trust === 'stale' && opts.action !== 'promote' && opts.action !== 'stale') {
    return { success: false, message: `Cannot ${opts.action} a stale node. CID: ${opts.target}` };
  }

  switch (opts.action) {
    case 'promote': {
      if (node.trust === 'stale') {
        return { success: false, message: `Cannot promote a stale node. Mark it as non-stale first or create a new entry. CID: ${opts.target}` };
      }
      const newTrust = opts.new_trust || getNextTrust(node.trust);
      if (newTrust === node.trust) {
        return { success: false, message: `${opts.target} is already at ${node.trust} trust level` };
      }

      const promotingToHighTrust = newTrust === 'consensus' || newTrust === 'authoritative';
      const isProcedure = node.kind === 'procedure';

      // Outcome failure: always record fail_count for procedures; never raise trust
      if (isProcedure && opts.outcome === 'failure') {
        const failCount = (typeof node.fail_count === 'number' ? node.fail_count : 0) + 1;
        await db.query(`UPDATE $id SET fail_count = $fail_count`, { id: node.id, fail_count: failCount });
        await auditLog(db, 'update_promote_failure', opts.author, [opts.target]);
        return {
          success: false,
          message: `Procedure outcome=failure recorded (fail_count=${failCount}); trust not raised for ${opts.target}${evidenceNote}`,
        };
      }

      // Outcome gate: procedure promote to consensus/authoritative requires success or human
      if (isProcedure && promotingToHighTrust) {
        if (opts.outcome !== 'success' && opts.outcome !== 'human') {
          return {
            success: false,
            message: `Outcome gate: procedure ${opts.target} cannot promote to ${newTrust} without outcome=success or outcome=human`,
          };
        }
      }

      const updates: Record<string, unknown> = { id: node.id, trust: newTrust };
      let successMsg = `Promoted ${opts.target} from ${node.trust} to ${newTrust}`;
      if (isProcedure && opts.outcome === 'success') {
        const successCount = (typeof node.success_count === 'number' ? node.success_count : 0) + 1;
        updates.success_count = successCount;
        await db.query(
          `UPDATE $id SET trust = $trust, success_count = $success_count`,
          updates
        );
        successMsg += ` (success_count=${successCount})`;
      } else {
        await db.query(`UPDATE $id SET trust = $trust`, { id: node.id, trust: newTrust });
      }
      if (opts.outcome && !isProcedure) {
        successMsg += ` [outcome=${opts.outcome} noted]`;
      } else if (opts.outcome === 'human' && isProcedure) {
        successMsg += ' (human-approved)';
      }
      successMsg += evidenceNote;
      await auditLog(db, 'update_promote', opts.author, [opts.target]);
      return { success: true, message: successMsg };
    }

    case 'demote': {
      const newTrust = opts.new_trust || getPrevTrust(node.trust);
      if (newTrust === node.trust) {
        return { success: false, message: `${opts.target} is already at ${node.trust} trust level` };
      }
      await db.query(`UPDATE $id SET trust = $trust`, { id: node.id, trust: newTrust });
      await auditLog(db, 'update_demote', opts.author, [opts.target]);
      return { success: true, message: `Demoted ${opts.target} from ${node.trust} to ${newTrust}` };
    }

    case 'stale': {
      // Idempotent — marking an already-stale node stale is a no-op success
      if (node.trust === 'stale') {
        return { success: true, message: `${opts.target} is already stale` };
      }
      await db.query(`UPDATE $id SET trust = 'stale'`, { id: node.id });
      markViewAction(opts.target, opts.author, 'stale'); // voting signal
      await auditLog(db, 'update_stale', opts.author, [opts.target]);
      return { success: true, message: `Marked ${opts.target} as stale${opts.reason ? ': ' + opts.reason : ''}` };
    }

    case 'supersede': {
      if (!opts.superseded_by) {
        return { success: false, message: 'superseded_by CID is required for supersede action' };
      }
      // Create supersedes edge from new node to old; anti-condense checks first
      const [newNodes] = await db.query<[ContextNode[]]>(
        `SELECT * FROM context_node WHERE cid = $cid`,
        { cid: opts.superseded_by }
      );
      let antiCondenseNote = '';
      if (newNodes && newNodes.length > 0 && !opts.allow_lossy) {
        const newNode = newNodes[0] as ContextNode;
        const uncovered = findUncoveredClaims(node as ContextNode, newNode.content, newNode.summary);
        if (uncovered.length > 0) {
          const snippets = uncovered.slice(0, 5).map(c => `"${c.slice(0, 80)}"`).join('; ');
          if (opts.strict_preserve) {
            return {
              success: false,
              message: `Anti-condense (strict_preserve): supersede blocked — ${uncovered.length} uncovered claim(s) from ${opts.target}: ${snippets}`,
            };
          }
          antiCondenseNote = ` [anti-condense warning: ${uncovered.length} claim(s) may be dropped: ${snippets}]`;
          if ((node as ContextNode).kind === 'procedure' && newNode.kind === 'procedure') {
            antiCondenseNote += ' Procedure supersede: carry steps/failure_modes or mark dropped claims.';
          }
        }
      }
      await db.query(`UPDATE $id SET trust = 'stale'`, { id: node.id });
      markViewAction(opts.target, opts.author, 'supersede'); // voting signal
      if (newNodes && newNodes.length > 0) {
        await db.query(
          `RELATE $from->supersedes->$to`,
          { from: (newNodes[0] as any).id, to: node.id }
        );
      }
      await auditLog(db, 'update_supersede', opts.author, [opts.target, opts.superseded_by]);
      return { success: true, message: `${opts.target} superseded by ${opts.superseded_by}${antiCondenseNote}` };
    }

    case 'expire': {
      const expiryDate = new DateTime(now);
      await db.query(`UPDATE $id SET trust = 'stale', expiry = $expiry`, { id: node.id, expiry: expiryDate });
      await auditLog(db, 'update_expire', opts.author, [opts.target]);
      return { success: true, message: `Expired ${opts.target}` };
    }

    default:
      return { success: false, message: `Unknown action: ${opts.action}` };
  }
}

function getNextTrust(current: Trust): Trust {
  const order: Trust[] = ['tentative', 'individual', 'consensus', 'authoritative'];
  const idx = order.indexOf(current);
  return idx < order.length - 1 ? order[idx + 1] : current;
}

function getPrevTrust(current: Trust): Trust {
  const order: Trust[] = ['tentative', 'individual', 'consensus', 'authoritative'];
  const idx = order.indexOf(current);
  return idx > 0 ? order[idx - 1] : current;
}

export async function getConflicts(opts?: {
  namespace?: string;
  scope?: string[];
  include_resolved?: boolean;
  include_support_tooling?: boolean;
}): Promise<{
  conflicts: Array<{
    node_a: ContextNode;
    node_b: ContextNode;
    similarity: number;
    is_duplicate: boolean;
    detected_at: string;
  }>;
}> {
  const db = await getDbImpl();

  // Query conflict edges with full node data
  const [edges] = await db.query<[any[]]>(
    `SELECT *, in.cid AS in_cid, in.content AS in_content, in.summary AS in_summary,
            in.tier AS in_tier, in.trust AS in_trust, in.kind AS in_kind, in.source AS in_source,
            in.author AS in_author, in.scope AS in_scope, in.occurred_at AS in_occurred_at, in.namespace AS in_namespace,
            out.cid AS out_cid, out.content AS out_content, out.summary AS out_summary,
            out.tier AS out_tier, out.trust AS out_trust, out.kind AS out_kind, out.source AS out_source,
            out.author AS out_author, out.scope AS out_scope, out.occurred_at AS out_occurred_at, out.namespace AS out_namespace
     FROM conflicts_with
     ORDER BY similarity DESC
     LIMIT 50`
  );

  if (!edges || edges.length === 0) {
    return { conflicts: [] };
  }

  const conflicts = edges
    .filter(edge => {
      // Filter out conflicts where either node is stale (resolved)
      if (!opts?.include_resolved) {
        if (edge.in_trust === 'stale' || edge.out_trust === 'stale') return false;
      }
      if (opts?.namespace) {
        const namespace = normalizeNamespace(opts.namespace);
        if ((edge.in_namespace || 'default') !== namespace || (edge.out_namespace || 'default') !== namespace) return false;
      }
      // Filter by scope if provided
      if (opts?.scope && opts.scope.length > 0) {
        const expandedScope = expandScopeForQuery(opts.scope);
        const inScope = edge.in_scope || [];
        const outScope = edge.out_scope || [];
        const hasOverlap = expandedScope.some(
          (s: string) => inScope.includes(s) || outScope.includes(s)
        );
        if (!hasOverlap) return false;
      }

      if (!opts?.include_support_tooling) {
        const nodeA = {
          cid: edge.out_cid,
          content: edge.out_content,
          summary: edge.out_summary,
          tier: edge.out_tier,
          trust: edge.out_trust,
          kind: edge.out_kind,
          author: edge.out_author,
          scope: edge.out_scope || [],
          namespace: edge.out_namespace || 'default',
          occurred_at: edge.out_occurred_at,
          source: edge.out_source || 'manual',
        } as ContextNode;
        const nodeB = {
          cid: edge.in_cid,
          content: edge.in_content,
          summary: edge.in_summary,
          tier: edge.in_tier,
          trust: edge.in_trust,
          kind: edge.in_kind,
          author: edge.in_author,
          scope: edge.in_scope || [],
          namespace: edge.in_namespace || 'default',
          occurred_at: edge.in_occurred_at,
          source: edge.in_source || 'manual',
        } as ContextNode;

        if (isSupportToolingEntry(nodeA) || isSupportToolingEntry(nodeB)) return false;
      }
      return true;
    })
    .map((edge: any) => ({
      node_a: {
        cid: edge.out_cid,
        content: edge.out_content,
        summary: edge.out_summary,
        tier: edge.out_tier,
        trust: edge.out_trust,
        kind: edge.out_kind,
        author: edge.out_author,
        scope: edge.out_scope,
        namespace: edge.out_namespace || 'default',
        occurred_at: edge.out_occurred_at,
      } as ContextNode,
      node_b: {
        cid: edge.in_cid,
        content: edge.in_content,
        summary: edge.in_summary,
        tier: edge.in_tier,
        trust: edge.in_trust,
        kind: edge.in_kind,
        author: edge.in_author,
        scope: edge.in_scope,
        namespace: edge.in_namespace || 'default',
        occurred_at: edge.in_occurred_at,
      } as ContextNode,
      similarity: edge.similarity || 0,
      is_duplicate: edge.is_duplicate || false,
      detected_at: edge.detected_at || '',
    }));

  return { conflicts };
}

// Retroactive conflict scan — finds conflicts between existing entries
// that were missed at record time (e.g. due to threshold changes)
// WARNING: O(n²) — bounded to SCAN_LIMIT nodes to prevent OOM on large databases
const SCAN_LIMIT = 500;

export async function scanConflicts(): Promise<{ found: number; pairs: ConflictPair[]; scanned: number }> {
  const db = await getDbImpl();
  const pairs: ConflictPair[] = [];

  const [nodes] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE trust != 'stale' ORDER BY occurred_at DESC LIMIT ${SCAN_LIMIT}`
  );

  if (!nodes || nodes.length < 2) return { found: 0, pairs, scanned: 0 };

  // Check all pairs for conflicts not yet recorded
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      if (!a.embedding?.length || !b.embedding?.length) continue;

      const similarity = cosineSimilarity(a.embedding, b.embedding);
      if (similarity <= CONFLICT_THRESHOLD) continue;

      // Check if edge already exists
      const [existing] = await db.query<[any[]]>(
        `SELECT * FROM conflicts_with WHERE (in = $a AND out = $b) OR (in = $b AND out = $a)`,
        { a: (a as any).id, b: (b as any).id }
      );

      if (existing && existing.length > 0) continue;

      const isDuplicate = similarity > DUPLICATE_THRESHOLD;

      // Create the edge
      await db.query(
        `RELATE $from->conflicts_with->$to SET similarity = $sim, is_duplicate = $dup, detected_at = $ts`,
        {
          from: (a as any).id,
          to: (b as any).id,
          sim: similarity,
          dup: isDuplicate,
          ts: new DateTime(new Date().toISOString()),
        }
      );

      pairs.push({
        node_a: a,
        node_b: b,
        similarity,
      });
    }
  }

  return { found: pairs.length, pairs, scanned: nodes.length };
}

export async function resolveConflict(opts: {
  keep: string;
  discard: string;
  reason?: string;
  author: string;
}): Promise<{ success: boolean; message: string }> {
  const db = await getDbImpl();

  // Validate: keep and discard can't be the same
  if (opts.keep === opts.discard) {
    return { success: false, message: 'Cannot keep and discard the same node' };
  }

  // Mark the discarded node as stale
  const [discarded] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE cid = $cid`,
    { cid: opts.discard }
  );

  if (!discarded || discarded.length === 0) {
    return { success: false, message: `No node found with CID: ${opts.discard}` };
  }

  // Guard: already resolved (idempotent)
  if ((discarded[0] as any).trust === 'stale') {
    return { success: true, message: `${opts.discard} is already stale — conflict may have been resolved by another agent` };
  }

  // Verify the kept node still exists and is active
  const [kept] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE cid = $cid`,
    { cid: opts.keep }
  );

  if (!kept || kept.length === 0) {
    return { success: false, message: `Kept node not found with CID: ${opts.keep}. Discard was still marked stale.` };
  }

  if ((kept[0] as any).trust === 'stale') {
    return { success: false, message: `Kept node ${opts.keep} is already stale — both sides of the conflict are now stale. Review needed.` };
  }

  await db.query(`UPDATE $id SET trust = 'stale'`, { id: (discarded[0] as any).id });

  // Promote the kept node if it's low-trust (conflict resolution is a consensus signal)
  const currentTrust = (kept[0] as any).trust;
  if (currentTrust === 'tentative' || currentTrust === 'individual') {
    await db.query(`UPDATE $id SET trust = 'consensus'`, { id: (kept[0] as any).id });
  }

  await auditLog(db, 'resolve_conflict', opts.author, [opts.keep, opts.discard]);

  return {
    success: true,
    message: `Conflict resolved. Kept ${opts.keep}, discarded ${opts.discard}${opts.reason ? '. Reason: ' + opts.reason : ''}`,
  };
}

/**
 * Store health strip for agents.
 *
 * Health score heuristic (0–100 integer):
 * - Start at 100
 * - Subtract for stale ratio (up to 30), conflict density (5 each, cap 25),
 *   unscoped active ratio (up to 20), stale_prone active ratio (up to 20)
 * - Floor at 0
 */
export async function getStoreHealth(opts?: {
  namespace?: string;
  access_max?: AccessLevel;
  scope?: string[];
}): Promise<StoreHealth> {
  const db = await getDbImpl();
  const namespace = normalizeNamespace(opts?.namespace);
  const allowed = new Set(allowedAccessLevels(opts?.access_max));

  // Prefer SELECT * then filter in JS so FakeDb / simple stores keep working
  const [rows] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE namespace = $namespace`,
    { namespace }
  );

  let nodes = (rows || []).filter(n => allowed.has(n.access_level || 'internal'));
  if (opts?.scope && opts.scope.length > 0) {
    const expanded = new Set(expandScopeForQuery(opts.scope));
    nodes = nodes.filter(n => (n.scope || []).some(tag => expanded.has(tag)));
  }

  const active = nodes.filter(n => n.trust !== 'stale');
  const stale = nodes.filter(n => n.trust === 'stale');
  const unscoped = active.filter(n => !n.scope || n.scope.length === 0);
  const procedures = active.filter(n => n.kind === 'procedure');
  let reviewOnly = 0;
  let staleProne = 0;
  for (const node of active) {
    const policy = classifyCurationPolicy(node).policy;
    if (policy === 'review_only') reviewOnly++;
    if (policy === 'stale_prone') staleProne++;
  }

  const { conflicts } = await getConflicts({
    namespace,
    scope: opts?.scope,
    include_resolved: false,
  });
  const conflictPairs = conflicts.length;

  const totalAll = active.length + stale.length;
  let score = 100;
  if (totalAll > 0) {
    score -= Math.round((stale.length / totalAll) * 30);
  }
  if (active.length > 0) {
    score -= Math.round((unscoped.length / active.length) * 20);
    score -= Math.round((staleProne / active.length) * 20);
  }
  score -= Math.min(25, conflictPairs * 5);
  score = Math.max(0, Math.min(100, Math.round(score)));

  const summary_line =
    `health ${score}/100 · ${active.length} active · ${conflictPairs} conflicts · ${unscoped.length} unscoped · ${procedures.length} procedures`;

  return {
    namespace,
    total_active: active.length,
    stale_count: stale.length,
    conflict_pairs: conflictPairs,
    unscoped_active: unscoped.length,
    procedure_count: procedures.length,
    review_only_active: reviewOnly,
    stale_prone_active: staleProne,
    health_score: score,
    summary_line,
  };
}

export async function getStatus(opts?: {
  namespace?: string;
  access_max?: AccessLevel;
  scope?: string[];
}): Promise<{ active_work: ContextNode[]; recent_decisions: ContextNode[]; health: StoreHealth }> {
  const db = await getDbImpl();

  let scopeFilter = '';
  const params: Record<string, unknown> = {
    namespace: normalizeNamespace(opts?.namespace),
    allowed_access: allowedAccessLevels(opts?.access_max),
  };

  if (opts?.scope && opts.scope.length > 0) {
    const expandedScope = expandScopeForQuery(opts.scope);
    scopeFilter = `AND scope CONTAINSANY $scope`;
    params.scope = expandedScope;
  }

  // Active L2 work items
  const [activeWork] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE namespace = $namespace AND access_level IN $allowed_access AND tier = 'L2' AND trust != 'stale' AND source != 'git_commit' ${scopeFilter} ORDER BY occurred_at DESC LIMIT 20`,
    params
  );

  // Recent L1 decisions (last 24 hours)
  const oneDayAgo = new DateTime(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
  const [recentDecisions] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE namespace = $namespace AND access_level IN $allowed_access AND tier = 'L1' AND trust != 'stale' AND source != 'git_commit' AND occurred_at >= $since ${scopeFilter} ORDER BY occurred_at DESC LIMIT 20`,
    { ...params, since: oneDayAgo }
  );

  const health = await getStoreHealth({
    namespace: opts?.namespace,
    access_max: opts?.access_max,
    scope: opts?.scope,
  });

  return {
    active_work: activeWork || [],
    recent_decisions: recentDecisions || [],
    health,
  };
}

export async function initSession(opts?: {
  namespace?: string;
  access_max?: AccessLevel;
  scope?: string[];
  max_tokens?: number;
  agent?: string;
  session_id?: string;
}): Promise<{
  architecture: ContextNode[];
  recent_decisions: ContextNode[];
  active_work: ContextNode[];
  conflicts: ConflictPair[];
  health: StoreHealth;
}> {
  const db = await getDbImpl();

  let scopeFilter = '';
  const params: Record<string, unknown> = {
    namespace: normalizeNamespace(opts?.namespace),
    allowed_access: allowedAccessLevels(opts?.access_max),
  };
  const agentFilter = opts?.agent ? `AND author != $agent` : '';
  if (opts?.agent) params.agent = opts.agent;

  if (opts?.scope && opts.scope.length > 0) {
    const expandedScope = expandScopeForQuery(opts.scope);
    scopeFilter = `AND scope CONTAINSANY $scope`;
    params.scope = expandedScope;
  }

  // L0 architecture — always loaded
  const [architecture] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE namespace = $namespace AND access_level IN $allowed_access AND tier = 'L0' AND trust != 'stale' AND source != 'git_commit' ${scopeFilter} ORDER BY occurred_at DESC`,
    params
  );

  // L1 recent decisions relevant to scope
  const oneWeekAgo = new DateTime(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString());
  const [recentDecisions] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE namespace = $namespace AND access_level IN $allowed_access AND tier = 'L1' AND trust != 'stale' AND source != 'git_commit' AND occurred_at >= $since ${scopeFilter} ORDER BY occurred_at DESC LIMIT 10`,
    { ...params, since: oneWeekAgo }
  );

  // L2 active work by other agents in overlapping scope
  const [activeWork] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE namespace = $namespace AND access_level IN $allowed_access AND tier = 'L2' AND trust != 'stale' AND source != 'git_commit' ${agentFilter} ${scopeFilter} ORDER BY occurred_at DESC LIMIT 10`,
    params
  );

  // Unresolved conflicts
  const { conflicts: conflictList } = await getConflicts({ namespace: opts?.namespace, scope: opts?.scope });

  const conflicts: ConflictPair[] = conflictList.map(c => ({
    node_a: c.node_a,
    node_b: c.node_b,
    similarity: c.similarity,
  }));

  // Track context views for voting signal analysis
  const allServed = [...(architecture || []), ...(recentDecisions || []), ...(activeWork || [])];
  const agent = opts?.agent || 'unknown';
  const sessionId = opts?.session_id || `init-${Date.now()}`;
  trackContextViews(allServed, agent, sessionId);

  // Audit log
  await db.query(
    `CREATE audit_log SET
      timestamp = $ts,
      operation = 'init',
      agent_id = $agent,
      engineer = 'system',
      scopes_accessed = $scopes`,
    {
      ts: new DateTime(new Date().toISOString()),
      agent,
      scopes: opts?.scope || [],
    }
  );

  const health = await getStoreHealth({
    namespace: opts?.namespace,
    access_max: opts?.access_max,
    scope: opts?.scope,
  });

  return {
    architecture: architecture || [],
    recent_decisions: recentDecisions || [],
    active_work: activeWork || [],
    conflicts,
    health,
  };
}

export async function getRecentEntries(opts?: {
  limit?: number;
  namespace?: string;
  access_max?: AccessLevel;
  scope?: string[];
  kind?: Kind;
  include_stale?: boolean;
  since?: string;
}): Promise<ContextNode[]> {
  const db = await getDbImpl();
  const conditions: string[] = [];
  const params: Record<string, unknown> = {};

  conditions.push('namespace = $namespace');
  params.namespace = normalizeNamespace(opts?.namespace);
  conditions.push('access_level IN $allowed_access');
  params.allowed_access = allowedAccessLevels(opts?.access_max);

  if (!opts?.include_stale) {
    conditions.push("trust != 'stale'");
  }

  if (opts?.scope && opts.scope.length > 0) {
    const expandedScope = expandScopeForQuery(opts.scope);
    conditions.push('scope CONTAINSANY $scope');
    params.scope = expandedScope;
  }

  if (opts?.kind) {
    conditions.push('kind = $kind');
    params.kind = opts.kind;
  }

  if (opts?.since) {
    conditions.push('occurred_at >= $since');
    params.since = new DateTime(opts.since);
  }

  const limit = opts?.limit || 20;
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [results] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node ${whereClause} ORDER BY occurred_at DESC LIMIT $limit`,
    { ...params, limit }
  );

  return results || [];
}

export async function listNamespaces(): Promise<Array<{ namespace: string; count: number }>> {
  const db = await getDbImpl();
  const [rows] = await db.query<[Array<{ namespace?: string; count?: number }> ]>(
    `SELECT namespace, count() AS count FROM context_node GROUP BY namespace ORDER BY count DESC LIMIT 50`
  );
  const merged = new Map<string, number>();
  for (const row of rows || []) {
    const namespace = normalizeNamespace(row.namespace);
    merged.set(namespace, (merged.get(namespace) || 0) + (row.count || 0));
  }
  return [...merged.entries()]
    .map(([namespace, count]) => ({ namespace, count }))
    .sort((a, b) => b.count - a.count || a.namespace.localeCompare(b.namespace));
}

export async function addNamespace(
  namespace: string,
  description?: string,
  owner?: string,
  policy?: { default_access?: AccessLevel; max_access?: AccessLevel }
): Promise<void> {
  const db = await getDbImpl();
  const normalized = normalizeNamespace(namespace);
  const [existing] = await db.query<[any[]]>(
    `SELECT * FROM namespace_registry WHERE namespace = $namespace`,
    { namespace: normalized }
  );

  if (existing && existing.length > 0) {
    await db.query(
      `UPDATE namespace_registry SET description = $description, owner = $owner, default_access = $default_access, max_access = $max_access WHERE namespace = $namespace`,
      {
        namespace: normalized,
        description: description || null,
        owner: owner || null,
        default_access: policy?.default_access || null,
        max_access: policy?.max_access || null,
      }
    );
  } else {
    await db.query(
      `CREATE namespace_registry SET namespace = $namespace, description = $description, owner = $owner, default_access = $default_access, max_access = $max_access, created_at = $now`,
      {
        namespace: normalized,
        description: description || null,
        owner: owner || null,
        default_access: policy?.default_access || null,
        max_access: policy?.max_access || null,
        now: new DateTime(new Date().toISOString()),
      }
    );
  }
}

export async function removeNamespace(namespace: string): Promise<boolean> {
  const db = await getDbImpl();
  const normalized = normalizeNamespace(namespace);
  if (normalized === 'default') return false;
  const [inUseRows] = await db.query<[Array<{ count?: number }> ]>(
    `SELECT count() AS count FROM context_node WHERE namespace = $namespace GROUP ALL`,
    { namespace: normalized }
  );
  if ((inUseRows?.[0]?.count || 0) > 0) return false;
  await db.query(`DELETE FROM namespace_registry WHERE namespace = $namespace`, { namespace: normalized });
  return true;
}

export async function listNamespaceRegistry(): Promise<NamespaceRegistryEntry[]> {
  const db = await getDbImpl();
  const [rows] = await db.query<[any[]]>(
    `SELECT namespace, description, owner, default_access, max_access FROM namespace_registry ORDER BY namespace`
  );
  return (rows || []).map(row => ({
    namespace: normalizeNamespace(row.namespace),
    description: row.description || null,
    owner: row.owner || null,
    default_access: (row.default_access as AccessLevel | null) || null,
    max_access: (row.max_access as AccessLevel | null) || null,
  }));
}

export async function resummarizeEntries(opts?: {
  source?: Source;
  limit?: number;
  include_stale?: boolean;
  apply?: boolean;
}): Promise<{
  scanned: number;
  changed: number;
  updated: number;
  entries: Array<{ cid: string; source: Source; old_summary: string; new_summary: string }>;
}> {
  const db = await getDbImpl();
  const conditions: string[] = [];
  const params: Record<string, unknown> = {};

  if (!opts?.include_stale) {
    conditions.push("trust != 'stale'");
  }

  if (opts?.source) {
    conditions.push('source = $source');
    params.source = opts.source;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = opts?.limit || 100;
  const [entries] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node ${whereClause} ORDER BY occurred_at DESC LIMIT ${limit}`,
    params
  );

  const changes = (entries || [])
    .map(entry => {
      const newSummary = generateSummary(entry.content || '', entry.source);
      return {
        cid: entry.cid,
        source: entry.source,
        old_summary: entry.summary || '',
        new_summary: newSummary,
      };
    })
    .filter(change => change.new_summary && change.new_summary !== change.old_summary);

  if (opts?.apply) {
    for (const change of changes) {
      await db.query(
        `UPDATE context_node SET summary = $summary WHERE cid = $cid`,
        { cid: change.cid, summary: change.new_summary }
      );
    }
  }

  return {
    scanned: entries?.length || 0,
    changed: changes.length,
    updated: opts?.apply ? changes.length : 0,
    entries: changes,
  };
}

function weakSummary(summary: string, source: Source, kind?: Kind): boolean {
  const normalized = summary.trim();
  if (source === 'artifact_file' && kind === 'decision' && /^(created|updated|added)\s+[a-z0-9._ -]+$/i.test(normalized) && normalized.length >= 12) {
    return false;
  }
  if (!summary || summary.trim().length < 16) return true;
  if (source === 'git_commit' && /^\[[^\]]+@[a-f0-9]{6,}\]/i.test(summary)) return true;
  if (/^(add|fix|update|change|cleanup)$/i.test(summary.trim())) return true;
  return false;
}

function reviewSeverity(priority: number): 'low' | 'medium' | 'high' {
  if (priority >= 45) return 'high';
  if (priority >= 20) return 'medium';
  return 'low';
}

function reviewSignals(node: ContextNode): {
  priority: number;
  severity: 'low' | 'medium' | 'high';
  reasons: string[];
  recommended_action: 'review' | 'promote' | 'stale';
  action_rationale: string;
  curation_policy: 'durable' | 'promotable' | 'review_only' | 'stale_prone';
  policy_rationale: string;
} | null {
  const reasons: string[] = [];
  let priority = 0;
  const hasEmbedding = !!(node.embedding && node.embedding.length > 0);
  const hasWeakSummary = weakSummary(node.summary || '', node.source, node.kind);
  const policy = classifyCurationPolicy(node);

  if (node.trust === 'tentative') {
    priority += 40;
    reasons.push('tentative trust should be reviewed before relying on it broadly');
  } else if (node.trust === 'individual' && node.kind !== 'active_work') {
    priority += 20;
    reasons.push('individual trust indicates local context rather than team-level agreement');
  }

  if (node.source === 'git_commit') {
    priority += 15;
    reasons.push('git commit source is useful trace data but usually needs human curation');
  } else if (node.source === 'agent_session' && (node.trust === 'tentative' || node.trust === 'individual' || node.kind === 'active_work')) {
    priority += 10;
    reasons.push('agent session source may capture local reasoning that is not yet settled');
  }

  if (!hasEmbedding) {
    priority += 10;
    reasons.push('missing embedding reduces retrieval quality and semantic matching');
  }

  if (hasWeakSummary) {
    priority += 15;
    reasons.push('summary quality is weak and may hide the real meaning of the entry');
  }

  if (priority === 0) return null;

  const recommended_action = (policy.policy === 'stale_prone') && hasWeakSummary && !hasEmbedding
    ? 'stale'
    : policy.policy === 'promotable'
      ? 'promote'
      : 'review';

  const action_rationale = recommended_action === 'promote'
    ? 'individual context appears strong enough for team-level validation or promotion'
    : recommended_action === 'stale'
      ? 'entry looks low-value enough to retire from active retrieval'
      : 'entry needs human review before it should be trusted or relied on broadly';

  return {
    priority,
    severity: reviewSeverity(priority),
    reasons,
    recommended_action,
    action_rationale,
    curation_policy: policy.policy,
    policy_rationale: policy.rationale,
  };
}

export async function getReviewQueue(opts?: {
  limit?: number;
  include_stale?: boolean;
  scope?: string[];
  sources?: Source[];
  exclude_sources?: Source[];
  since?: string;
  pilot_mode?: boolean;
  policies?: Array<'durable' | 'promotable' | 'review_only' | 'stale_prone'>;
  actions?: Array<'review' | 'promote' | 'stale'>;
}): Promise<{
  ok: boolean;
  scanned: number;
  items: ReviewQueueItem[];
}> {
  const scanLimit = Math.max((opts?.limit || 25) * 4, 200);
  const entries = await getRecentEntries({
    limit: scanLimit,
    include_stale: opts?.include_stale,
    scope: opts?.scope,
    since: opts?.since,
  });
  const allowedSources = opts?.sources && opts.sources.length > 0 ? new Set(opts.sources) : null;
  const excludedSources = opts?.exclude_sources && opts.exclude_sources.length > 0 ? new Set(opts.exclude_sources) : null;
  const allowedPolicies = opts?.policies && opts.policies.length > 0 ? new Set(opts.policies) : null;
  const allowedActions = opts?.actions && opts.actions.length > 0 ? new Set(opts.actions) : null;
  const isPilotMetaRecord = (node: ContextNode) =>
    (node.scope || []).includes('weekly-report') ||
    ((node.scope || []).includes('pilot') && (node.scope || []).includes('execution'));
  const items = entries
    .filter(node => {
      if (allowedSources && !allowedSources.has(node.source)) return false;
      if (excludedSources && excludedSources.has(node.source)) return false;
      if (opts?.pilot_mode && isLikelyPilotNoise(node)) return false;
      if (opts?.pilot_mode && isPilotMetaRecord(node)) return false;
      return true;
    })
    .map(node => {
      const signals = reviewSignals(node);
      return signals ? { node, ...signals } : null;
    })
    .filter(item => {
      if (!item) return false;
      if (allowedPolicies && !allowedPolicies.has(item.curation_policy)) return false;
      if (allowedActions && !allowedActions.has(item.recommended_action)) return false;
      return true;
    })
    .filter((item): item is ReviewQueueItem => item !== null)
    .sort((a, b) => b.priority - a.priority)
    .slice(0, opts?.limit || 25);

  return {
    ok: true,
    scanned: entries.length,
    items,
  };
}

// --- Voting signal instrumentation ---
// Track which context nodes are served to which agents.
// This data will inform the production voting feature:
// - Nodes viewed by many agents without being staled = high implicit trust
// - Agents who view the same scopes = potential voting peers
// - Time between view and supersede/stale = endorsement signal

async function trackContextViews(nodes: ContextNode[], agent: string, sessionId: string): Promise<void> {
  const db = await getDbImpl();
  const now = new DateTime(new Date().toISOString());

  // Fire-and-forget — don't block the response for instrumentation
  for (const node of nodes) {
    if (!node.cid) continue;
    db.query(
      `CREATE context_view SET node_cid = $cid, agent = $agent, session_id = $sid, viewed_at = $now`,
      { cid: node.cid, agent, sid: sessionId, now }
    ).catch((err) => { console.error(`View tracking failed: ${(err as Error).message}`); });
  }
}

// Mark what action was taken on a viewed node (for endorsement analysis)
export async function markViewAction(nodeCid: string, agent: string, action: string): Promise<void> {
  const db = await getDbImpl();
  // Update the most recent view of this node by this agent
  await db.query(
    `UPDATE context_view SET action_taken = $action WHERE node_cid = $cid AND agent = $agent AND action_taken = NONE ORDER BY viewed_at DESC LIMIT 1`,
    { cid: nodeCid, agent, action }
  ).catch(() => {});
}

// Get voting signals for analysis: which nodes have the most implicit endorsements
export async function getVotingSignals(opts?: {
  scope?: string[];
  limit?: number;
}): Promise<Array<{
  cid: string;
  summary: string;
  trust: Trust;
  total_views: number;
  unique_agents: number;
  endorsements: number; // views with no negative action
  supersedes: number;
  stales: number;
}>> {
  const db = await getDbImpl();
  const limit = opts?.limit || 20;
  const expandedScope = opts?.scope && opts.scope.length > 0
    ? expandScopeForQuery(opts.scope)
    : null;

  // Get all views and aggregate in-memory (SurrealDB GROUP BY has limited conditional counting)
  const [allViews] = await db.query<[any[]]>(
    `SELECT node_cid, agent, action_taken, viewed_at FROM context_view ORDER BY viewed_at DESC LIMIT 5000`
  );

  if (!allViews || allViews.length === 0) return [];

  // Aggregate per node
  const nodeStats = new Map<string, {
    total_views: number;
    agents: Set<string>;
    endorsements: number;
    supersedes: number;
    stales: number;
  }>();

  for (const v of allViews) {
    const cid = v.node_cid;
    if (!nodeStats.has(cid)) {
      nodeStats.set(cid, { total_views: 0, agents: new Set(), endorsements: 0, supersedes: 0, stales: 0 });
    }
    const stats = nodeStats.get(cid)!;
    stats.total_views++;
    stats.agents.add(v.agent);
    if (!v.action_taken) {
      stats.endorsements++;
    } else if (v.action_taken === 'supersede') {
      stats.supersedes++;
    } else if (v.action_taken === 'stale') {
      stats.stales++;
    }
  }

  // Sort by total views, limit
  const sorted = [...nodeStats.entries()]
    .sort((a, b) => b[1].total_views - a[1].total_views)
    .slice(0, limit);

  // Enrich with node data
  const results = [];
  for (const [cid, stats] of sorted) {
    const [nodes] = await db.query<[ContextNode[]]>(
      `SELECT * FROM context_node WHERE cid = $cid`,
      { cid }
    );
    if (nodes && nodes.length > 0) {
      const node = nodes[0];
      if (expandedScope && !expandedScope.some(scope => (node.scope || []).includes(scope))) {
        continue;
      }
      results.push({
        cid: node.cid,
        summary: node.summary || node.content?.substring(0, 80) || '',
        trust: node.trust,
        total_views: stats.total_views,
        unique_agents: stats.agents.size,
        endorsements: stats.endorsements,
        supersedes: stats.supersedes,
        stales: stats.stales,
      });
    }
  }

  return results;
}

async function auditLog(db: any, operation: string, author: string, cids: string[]): Promise<void> {
  await db.query(
    `CREATE audit_log SET
      timestamp = $ts,
      operation = $op,
      agent_id = $agent,
      engineer = $engineer,
      scopes_accessed = $cids`,
    {
      ts: new DateTime(new Date().toISOString()),
      op: operation,
      agent: author,
      engineer: author.split('-')[0],
      cids,
    }
  );
}
