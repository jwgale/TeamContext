// Core context engine — content addressing, CRUD, conflict detection
import { createHash } from 'crypto';
import { getDb } from './db.js';
import { generateEmbedding, cosineSimilarity } from './embeddings.js';
import { DateTime } from 'surrealdb';

// Types matching SPEC-v1.md
export type Tier = 'L0' | 'L1' | 'L2' | 'L3';
export type Trust = 'authoritative' | 'consensus' | 'individual' | 'tentative' | 'stale';
export type Kind = 'architecture' | 'decision' | 'convention' | 'active_work' | 'insight' | 'gotcha';
export type AccessLevel = 'public' | 'internal' | 'confidential' | 'restricted';
export type Source = 'agent_session' | 'git_commit' | 'pr_description' | 'manual' | 'artifact_file';
export type UpdateAction = 'promote' | 'demote' | 'stale' | 'supersede' | 'expire';

// Conflict detection thresholds.
// Raised from 0.80 after soak testing: session summaries from the same project
// scored 0.81-0.92 and produced 8 false conflicts in one day. The real conflicts
// (e.g. camelCase vs snake_case conventions) scored ~0.85, but those are better
// caught at a higher threshold with fewer false positives.
const CONFLICT_THRESHOLD = 0.88;
// Entries above this threshold with compatible content are likely duplicates
const DUPLICATE_THRESHOLD = 0.95;

export interface ContextNodeInput {
  content: string;
  kind: Kind;
  tier?: Tier;
  scope?: string[];
  relates_to?: string[];
  supersedes?: string;
  author: string;
  source?: Source;
  access?: AccessLevel;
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
  expiry: string | null;
  access_level: AccessLevel;
}

export interface ConflictPair {
  node_a: ContextNode;
  node_b: ContextNode;
  similarity: number;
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

export async function loadAliases(): Promise<void> {
  const db = await getDb();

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
  const db = await getDb();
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
  const db = await getDb();
  const lower = alias.toLowerCase().trim();
  await db.query(`DELETE FROM scope_alias WHERE alias = $alias`, { alias: lower });
  delete aliasCache[lower];
  return true;
}

export async function listAliases(): Promise<Array<{ alias: string; canonical: string; source: string; confidence: number; usage_count: number }>> {
  const db = await getDb();
  const [rows] = await db.query<[any[]]>(`SELECT alias, canonical, source, confidence, usage_count FROM scope_alias ORDER BY canonical, alias`);
  return rows || [];
}

// Track co-occurrence of scopes and learn aliases when threshold is met
async function trackCooccurrence(scopes: string[]): Promise<void> {
  if (scopes.length < 2) return;
  const db = await getDb();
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
        // The shorter term becomes canonical, longer becomes alias
        if (newCount >= COOCCURRENCE_THRESHOLD) {
          const aliases = getAliasMap();
          if (!aliases[a] && !aliases[b] && a !== b) {
            const [canonical, alias] = a.length <= b.length ? [a, b] : [b, a];
            await addAlias(alias, canonical, 'learned', 0.7);
            console.log(`Learned alias: "${alias}" → "${canonical}" (${newCount} co-occurrences)`);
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
  const db = await getDb();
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
    case 'convention': return 'L1';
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

// Generate a one-line summary (simple heuristic — first sentence or truncated)
function generateSummary(content: string): string {
  const firstSentence = content.split(/[.!?\n]/)[0].trim();
  if (firstSentence.length <= 120) return firstSentence;
  return firstSentence.substring(0, 117) + '...';
}

export async function recordContext(input: ContextNodeInput): Promise<{ cid: string; conflicts: ConflictPair[]; warnings: string[] }> {
  const db = await getDb();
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

  const tier = input.tier || inferTier(input.kind);
  const trust = inferTrust(tier);
  const cid = computeCid(input.content, input.author, now);
  const summary = generateSummary(input.content);
  const normalizedScope = normalizeScope(input.scope || []);

  // --- L0 scope uniqueness enforcement ---
  // Stateright model checker proved that without this guard, two agents can
  // independently create conflicting L0 entries in the same scope.
  let supersededL0Ids: string[] = [];
  if (tier === 'L0' && normalizedScope.length > 0) {
    const expandedScope = expandScopeForQuery(normalizedScope);
    const [existingL0] = await db.query<[ContextNode[]]>(
      `SELECT * FROM context_node WHERE tier = 'L0' AND trust != 'stale' AND scope CONTAINSANY $scope`,
      { scope: expandedScope }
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
    embedding = await generateEmbedding(input.content);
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
      access_level = $access_level`,
    {
      cid,
      content: input.content,
      summary,
      embedding,
      tier,
      trust,
      kind: input.kind,
      author: input.author,
      source: input.source || 'agent_session',
      occurred_at: new DateTime(now),
      ingested_at: new DateTime(now),
      scope: normalizedScope,
      access_level: input.access || 'internal',
    }
  );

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
      await db.query(
        `RELATE $from->supersedes->$to`,
        { from: nodeId, to: (targets[0] as any).id }
      );
      // Mark superseded node as stale
      await db.query(
        `UPDATE $target SET trust = 'stale'`,
        { target: (targets[0] as any).id }
      );
    }
  }

  // Detect semantic conflicts — check existing nodes in same scope
  const conflicts = await detectConflicts(cid, embedding, normalizedScope, nodeId, input.author, input.kind, input.source);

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
  newNodeId: string,
  author: string,
  kind: Kind,
  source?: Source,
): Promise<ConflictPair[]> {
  const db = await getDb();
  const conflicts: ConflictPair[] = [];

  // Find nodes in overlapping scopes (exclude the node we just created)
  // Use expanded scope for broader matching
  let query: string;
  let params: Record<string, unknown>;

  // Bound candidate set to prevent unbounded scans on large databases
  const CONFLICT_SCAN_LIMIT = 200;

  if (scope.length > 0) {
    const expandedScope = expandScopeForQuery(scope);
    query = `SELECT * FROM context_node WHERE cid != $cid AND scope CONTAINSANY $scope AND trust != 'stale' LIMIT ${CONFLICT_SCAN_LIMIT}`;
    params = { cid: newCid, scope: expandedScope };
  } else {
    query = `SELECT * FROM context_node WHERE cid != $cid AND trust != 'stale' LIMIT ${CONFLICT_SCAN_LIMIT}`;
    params = { cid: newCid };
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

export async function queryContext(opts: {
  query: string;
  tiers?: Tier[];
  trust_min?: Trust;
  scope?: string[];
  since?: string;
  limit?: number;
}): Promise<ContextNode[]> {
  const db = await getDb();
  const startTime = Date.now();

  // Generate embedding for the query
  const queryEmbedding = await generateEmbedding(opts.query);

  // Build filter conditions
  const conditions: string[] = ["trust != 'stale'"];
  const params: Record<string, unknown> = {};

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

  // Rank by cosine similarity to query
  const scored = results
    .filter(r => r.embedding && r.embedding.length > 0)
    .map(r => ({
      node: r,
      score: cosineSimilarity(queryEmbedding, r.embedding),
    }))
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
      count: scored.length,
      elapsed,
    }
  );

  return scored.map(s => s.node);
}

export async function updateContext(opts: {
  target: string;
  action: UpdateAction;
  new_trust?: Trust;
  reason?: string;
  superseded_by?: string;
  author: string;
}): Promise<{ success: boolean; message: string }> {
  const db = await getDb();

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
      await db.query(`UPDATE $id SET trust = $trust`, { id: node.id, trust: newTrust });
      await auditLog(db, 'update_promote', opts.author, [opts.target]);
      return { success: true, message: `Promoted ${opts.target} from ${node.trust} to ${newTrust}` };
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
      await db.query(`UPDATE $id SET trust = 'stale'`, { id: node.id });
      markViewAction(opts.target, opts.author, 'supersede'); // voting signal
      // Create supersedes edge from new node to old
      const [newNodes] = await db.query<[ContextNode[]]>(
        `SELECT * FROM context_node WHERE cid = $cid`,
        { cid: opts.superseded_by }
      );
      if (newNodes && newNodes.length > 0) {
        await db.query(
          `RELATE $from->supersedes->$to`,
          { from: (newNodes[0] as any).id, to: node.id }
        );
      }
      await auditLog(db, 'update_supersede', opts.author, [opts.target, opts.superseded_by]);
      return { success: true, message: `${opts.target} superseded by ${opts.superseded_by}` };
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
  scope?: string[];
  include_resolved?: boolean;
}): Promise<{
  conflicts: Array<{
    node_a: ContextNode;
    node_b: ContextNode;
    similarity: number;
    is_duplicate: boolean;
    detected_at: string;
  }>;
}> {
  const db = await getDb();

  // Query conflict edges with full node data
  const [edges] = await db.query<[any[]]>(
    `SELECT *, in.cid AS in_cid, in.content AS in_content, in.summary AS in_summary,
            in.tier AS in_tier, in.trust AS in_trust, in.kind AS in_kind,
            in.author AS in_author, in.scope AS in_scope, in.occurred_at AS in_occurred_at,
            out.cid AS out_cid, out.content AS out_content, out.summary AS out_summary,
            out.tier AS out_tier, out.trust AS out_trust, out.kind AS out_kind,
            out.author AS out_author, out.scope AS out_scope, out.occurred_at AS out_occurred_at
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
  const db = await getDb();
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
  const db = await getDb();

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

  await db.query(`UPDATE $id SET trust = 'stale'`, { id: (discarded[0] as any).id });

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

export async function getStatus(opts?: {
  scope?: string[];
}): Promise<{ active_work: ContextNode[]; recent_decisions: ContextNode[] }> {
  const db = await getDb();

  let scopeFilter = '';
  const params: Record<string, unknown> = {};

  if (opts?.scope && opts.scope.length > 0) {
    const expandedScope = expandScopeForQuery(opts.scope);
    scopeFilter = `AND scope CONTAINSANY $scope`;
    params.scope = expandedScope;
  }

  // Active L2 work items
  const [activeWork] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE tier = 'L2' AND trust != 'stale' ${scopeFilter} ORDER BY occurred_at DESC LIMIT 20`,
    params
  );

  // Recent L1 decisions (last 24 hours)
  const oneDayAgo = new DateTime(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
  const [recentDecisions] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE tier = 'L1' AND occurred_at >= $since ${scopeFilter} ORDER BY occurred_at DESC LIMIT 20`,
    { ...params, since: oneDayAgo }
  );

  return {
    active_work: activeWork || [],
    recent_decisions: recentDecisions || [],
  };
}

export async function initSession(opts?: {
  scope?: string[];
  max_tokens?: number;
  agent?: string;
  session_id?: string;
}): Promise<{
  architecture: ContextNode[];
  recent_decisions: ContextNode[];
  active_work: ContextNode[];
  conflicts: ConflictPair[];
}> {
  const db = await getDb();

  let scopeFilter = '';
  const params: Record<string, unknown> = {};

  if (opts?.scope && opts.scope.length > 0) {
    const expandedScope = expandScopeForQuery(opts.scope);
    scopeFilter = `AND scope CONTAINSANY $scope`;
    params.scope = expandedScope;
  }

  // L0 architecture — always loaded
  const [architecture] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE tier = 'L0' AND trust != 'stale' ${scopeFilter} ORDER BY occurred_at DESC`,
    params
  );

  // L1 recent decisions relevant to scope
  const oneWeekAgo = new DateTime(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString());
  const [recentDecisions] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE tier = 'L1' AND trust != 'stale' AND occurred_at >= $since ${scopeFilter} ORDER BY occurred_at DESC LIMIT 10`,
    { ...params, since: oneWeekAgo }
  );

  // L2 active work by other agents in overlapping scope
  const [activeWork] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node WHERE tier = 'L2' AND trust != 'stale' ${scopeFilter} ORDER BY occurred_at DESC LIMIT 10`,
    params
  );

  // Unresolved conflicts
  const { conflicts: conflictList } = await getConflicts({ scope: opts?.scope });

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

  return {
    architecture: architecture || [],
    recent_decisions: recentDecisions || [],
    active_work: activeWork || [],
    conflicts,
  };
}

export async function getRecentEntries(opts?: {
  limit?: number;
  scope?: string[];
  kind?: Kind;
}): Promise<ContextNode[]> {
  const db = await getDb();
  const conditions: string[] = ["trust != 'stale'"];
  const params: Record<string, unknown> = {};

  if (opts?.scope && opts.scope.length > 0) {
    const expandedScope = expandScopeForQuery(opts.scope);
    conditions.push('scope CONTAINSANY $scope');
    params.scope = expandedScope;
  }

  if (opts?.kind) {
    conditions.push('kind = $kind');
    params.kind = opts.kind;
  }

  const limit = opts?.limit || 20;
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [results] = await db.query<[ContextNode[]]>(
    `SELECT * FROM context_node ${whereClause} ORDER BY occurred_at DESC LIMIT $limit`,
    { ...params, limit }
  );

  return results || [];
}

// --- Voting signal instrumentation ---
// Track which context nodes are served to which agents.
// This data will inform the production voting feature:
// - Nodes viewed by many agents without being staled = high implicit trust
// - Agents who view the same scopes = potential voting peers
// - Time between view and supersede/stale = endorsement signal

async function trackContextViews(nodes: ContextNode[], agent: string, sessionId: string): Promise<void> {
  const db = await getDb();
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
  const db = await getDb();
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
  const db = await getDb();
  const limit = opts?.limit || 20;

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
