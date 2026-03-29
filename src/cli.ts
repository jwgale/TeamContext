#!/usr/bin/env node
// ctx — CLI for browsing Shared Context Layer outside agent sessions

import { readdir, readFile, stat } from 'fs/promises';
import path from 'path';

const BASE_URL = process.env.SCL_URL || 'http://127.0.0.1:3100';

// --- Terminal colors ---
const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
};

// --- HTTP helpers ---
async function get(path: string): Promise<any> {
  const res = await fetch(`${BASE_URL}${path}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

async function post(path: string, body: any): Promise<any> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

async function del(path: string): Promise<any> {
  const res = await fetch(`${BASE_URL}${path}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

function parseWritePolicyArgs(args: string[], startIndex = 0): {
  namespace: string;
  access?: 'public' | 'internal' | 'confidential' | 'restricted';
} {
  let namespace = process.env.SCL_NAMESPACE || 'default';
  let access: 'public' | 'internal' | 'confidential' | 'restricted' | undefined;

  for (let i = startIndex; i < args.length; i++) {
    if (args[i] === '--namespace' && args[i + 1]) namespace = args[i + 1];
    else if (args[i] === '--access' && args[i + 1]) access = args[i + 1] as typeof access;
  }

  return { namespace, access };
}

// --- Formatters ---
function tierColor(tier: string): string {
  switch (tier) {
    case 'L0': return c.red;
    case 'L1': return c.yellow;
    case 'L2': return c.blue;
    case 'L3': return c.dim;
    default: return c.reset;
  }
}

function trustBadge(trust: string): string {
  switch (trust) {
    case 'authoritative': return `${c.green}●${c.reset}`;
    case 'consensus': return `${c.yellow}●${c.reset}`;
    case 'individual': return `${c.blue}●${c.reset}`;
    case 'tentative': return `${c.dim}○${c.reset}`;
    case 'stale': return `${c.dim}✗${c.reset}`;
    default: return ' ';
  }
}

function formatNode(node: any, index?: number): string {
  const prefix = index !== undefined ? `${c.dim}${String(index + 1).padStart(2)}.${c.reset} ` : '';
  const tier = `${tierColor(node.tier)}${node.tier}${c.reset}`;
  const trust = trustBadge(node.trust);
  const scope = (node.scope || []).join(', ') || 'none';
  const time = node.occurred_at ? new Date(node.occurred_at).toLocaleString() : '';

  let out = `${prefix}${trust} ${tier} ${c.bold}${node.summary || node.content?.substring(0, 80)}${c.reset}\n`;
  out += `     ${c.dim}${node.kind} | scope: ${scope} | by ${node.author} | ${time}${c.reset}\n`;
  out += `     ${c.dim}cid: ${node.cid}${c.reset}\n`;
  return out;
}

function formatNodeDetail(node: any): string {
  let out = formatNode(node);
  out += `\n${node.content}\n`;
  return out;
}

function formatQueryExplanation(result: any): string {
  const parts = [
    `mode: ${result.ranking_mode}`,
    `score: ${Number(result.score || 0).toFixed(3)}`,
    `semantic: ${result.semantic_score === null || result.semantic_score === undefined ? 'n/a' : Number(result.semantic_score).toFixed(3)}`,
    `lexical: ${result.lexical_score ?? 0}`,
    `quality: ${Number(result.quality_score || 0).toFixed(3)}`,
  ];

  if (result.matched_scope && result.matched_scope.length > 0) {
    parts.push(`matched scope: ${result.matched_scope.join(', ')}`);
  }

  if (result.quality_reasons && result.quality_reasons.length > 0) {
    parts.push(`boosts: ${result.quality_reasons.join(', ')}`);
  }

  let out = `     ${c.dim}${parts.join(' | ')}${c.reset}\n`;
  if (result.trust_rationale) {
    out += `     ${c.dim}trust: ${result.trust_rationale}${c.reset}\n`;
  }
  if (result.source_rationale) {
    out += `     ${c.dim}source: ${result.source_rationale}${c.reset}\n`;
  }
  if (result.curation_policy) {
    out += `     ${c.dim}policy: ${result.curation_policy}${result.policy_rationale ? ` | ${result.policy_rationale}` : ''}${c.reset}\n`;
  }
  return out;
}

function inferArtifactMetadata(filePath: string): {
  kind: string;
  tier: string;
  scope: string[];
} {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const parts = normalized.split('/').filter(Boolean);
  const basename = parts[parts.length - 1] || normalized;
  const stem = basename.replace(/\.[^.]+$/, '');

  let kind = 'insight';
  let tier = 'L3';

  if (/(architecture|design)/i.test(basename)) {
    kind = 'architecture';
    tier = 'L0';
  } else if (/(adr|decision|roadmap|spec)/i.test(basename)) {
    kind = 'decision';
    tier = 'L1';
  } else if (/(convention|standard|policy)/i.test(basename)) {
    kind = 'convention';
    tier = 'L1';
  } else if (/(plan|backlog|milestone)/i.test(basename)) {
    kind = 'active_work';
    tier = 'L2';
  } else if (/(incident|postmortem|gotcha)/i.test(basename)) {
    kind = 'gotcha';
    tier = 'L3';
  }

  const ignored = new Set(['home', 'jason', 'code', 'docs', 'doc', 'research', 'notes', 'specs', 'spec', 'adrs', 'adr', 'plans', 'plan']);
  const candidateScope = [...parts.slice(-4, -1), stem]
    .map(part => part.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, ''))
    .filter(part => part && !ignored.has(part) && part.length > 1);

  return {
    kind,
    tier,
    scope: Array.from(new Set(candidateScope)).slice(0, 6),
  };
}

const ARTIFACT_IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  '.turbo',
  '.venv',
  'venv',
]);

function artifactCandidate(relativePath: string): boolean {
  return /(^|\/)(adr|adrs|spec|specs|plan|plans|roadmap|roadmaps|architecture|design|docs?)\//i.test(relativePath)
    || /(roadmap|spec|adr|decision|convention|policy|architecture|design|plan|backlog|milestone|postmortem|incident|gotcha)\.(md|mdx|txt|rst)$/i.test(relativePath);
}

async function walkArtifactFiles(rootDir: string, baseDir = rootDir, found: string[] = []): Promise<string[]> {
  const entries = await readdir(rootDir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.name !== '.github') continue;
    if (ARTIFACT_IGNORE_DIRS.has(entry.name)) continue;

    const absolutePath = path.join(rootDir, entry.name);
    const relativePath = path.relative(baseDir, absolutePath).replace(/\\/g, '/');

    if (entry.isDirectory()) {
      await walkArtifactFiles(absolutePath, baseDir, found);
      continue;
    }

    if (!entry.isFile()) continue;
    if (artifactCandidate(relativePath)) {
      found.push(absolutePath);
    }
  }

  return found;
}

type ArtifactIngestPreview = {
  path: string;
  kind: string;
  tier: string;
  scope: string[];
  bytes: number;
};

async function collectArtifactPreviews(rootDir: string, limit: number): Promise<ArtifactIngestPreview[]> {
  const files = (await walkArtifactFiles(rootDir)).sort().slice(0, limit);
  const previews: ArtifactIngestPreview[] = [];

  for (const file of files) {
    const content = await readFile(file, 'utf-8');
    const inferred = inferArtifactMetadata(file);
    previews.push({
      path: file,
      kind: inferred.kind,
      tier: inferred.tier,
      scope: inferred.scope,
      bytes: Buffer.byteLength(content, 'utf-8'),
    });
  }

  return previews;
}

// --- Commands ---

async function cmdQuery(args: string[]) {
  const query = args.join(' ');
  if (!query) {
    console.log(`Usage: ctx query <search text> [--scope tag1,tag2] [--limit N] [--mode balanced|durable|full] [--sources a,b] [--exclude-sources a,b] [--explain]`);
    return;
  }

  // Parse flags
  const opts: any = { query };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--scope' && args[i + 1]) {
      opts.scope = args[++i].split(',');
      opts.query = opts.query.replace(`--scope ${args[i]}`, '').trim();
    }
    if (args[i] === '--namespace' && args[i + 1]) {
      opts.namespace = args[++i];
      opts.query = opts.query.replace(`--namespace ${args[i]}`, '').trim();
    }
    if (args[i] === '--access-max' && args[i + 1]) {
      opts.access_max = args[++i];
      opts.query = opts.query.replace(`--access-max ${args[i]}`, '').trim();
    }
    if (args[i] === '--limit' && args[i + 1]) {
      opts.limit = parseInt(args[++i], 10);
      opts.query = opts.query.replace(`--limit ${args[i]}`, '').trim();
    }
    if (args[i] === '--mode' && args[i + 1]) {
      opts.retrieval_mode = args[++i];
    }
    if (args[i] === '--sources' && args[i + 1]) {
      opts.sources = args[++i].split(',');
    }
    if (args[i] === '--exclude-sources' && args[i + 1]) {
      opts.exclude_sources = args[++i].split(',');
    }
    if (args[i] === '--explain') {
      opts.explain = true;
    }
  }
  // Clean up flags from query
  opts.query = opts.query
    .replace(/--scope\s+\S+/g, '')
    .replace(/--namespace\s+\S+/g, '')
    .replace(/--access-max\s+\S+/g, '')
    .replace(/--limit\s+\S+/g, '')
    .replace(/--mode\s+\S+/g, '')
    .replace(/--sources\s+\S+/g, '')
    .replace(/--exclude-sources\s+\S+/g, '')
    .replace(/--explain/g, '')
    .trim();

  const data = await post('/api/query', opts);
  if (!data.results || data.results.length === 0) {
    console.log(`${c.dim}No results found.${c.reset}`);
    return;
  }

  console.log(`\n${c.bold}Found ${data.results.length} result(s):${c.reset}\n`);
  for (let i = 0; i < data.results.length; i++) {
    console.log(formatNode(data.results[i], i));
    if (opts.explain && data.explain && data.explain[i]) {
      process.stdout.write(formatQueryExplanation(data.explain[i]));
    }
  }
}

async function cmdStatus(args: string[]) {
  const params = new URLSearchParams();
  let scopeParts: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--namespace' && args[i + 1]) params.set('namespace', args[++i]);
    else if (args[i] === '--access-max' && args[i + 1]) params.set('access_max', args[++i]);
    else scopeParts.push(args[i]);
  }
  if (scopeParts.length > 0) params.set('scope', scopeParts.join(','));
  const suffix = params.toString() ? `?${params}` : '';
  const data = await get(`/api/status${suffix}`);

  console.log(`\n${c.bold}${c.blue}Active Work (L2)${c.reset}\n`);
  if (!data.active_work || data.active_work.length === 0) {
    console.log(`  ${c.dim}No active work items.${c.reset}`);
  } else {
    for (const item of data.active_work) {
      console.log(formatNode(item));
    }
  }

  console.log(`\n${c.bold}${c.yellow}Recent Decisions (L1, last 24h)${c.reset}\n`);
  if (!data.recent_decisions || data.recent_decisions.length === 0) {
    console.log(`  ${c.dim}No recent decisions.${c.reset}`);
  } else {
    for (const item of data.recent_decisions) {
      console.log(formatNode(item));
    }
  }
}

async function cmdConflicts(args: string[]) {
  const scope = args.length > 0 ? `?scope=${args.join(',')}` : '';
  const data = await get(`/api/conflicts${scope}`);

  if (!data.conflicts || data.conflicts.length === 0) {
    console.log(`\n${c.green}No unresolved conflicts.${c.reset}`);
    return;
  }

  console.log(`\n${c.bold}${c.red}${data.conflicts.length} Unresolved Conflict(s)${c.reset}\n`);
  for (let i = 0; i < data.conflicts.length; i++) {
    const conflict = data.conflicts[i];
    const label = conflict.is_duplicate ? `${c.yellow}DUPLICATE${c.reset}` : `${c.red}CONFLICT${c.reset}`;
    console.log(`${c.bold}${i + 1}. ${label} ${c.dim}(similarity: ${conflict.similarity?.toFixed(3)})${c.reset}\n`);
    console.log(`  ${c.bold}A:${c.reset} [${conflict.node_a.cid}] ${conflict.node_a.summary || conflict.node_a.content?.substring(0, 80)}`);
    console.log(`  ${c.bold}B:${c.reset} [${conflict.node_b.cid}] ${conflict.node_b.summary || conflict.node_b.content?.substring(0, 80)}`);
    console.log();
  }
}

async function cmdLog(args: string[]) {
  let limit = 20;
  let scope: string | undefined;
  let namespace: string | undefined;
  let accessMax: string | undefined;
  let kind: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--limit' && args[i + 1]) limit = parseInt(args[++i], 10);
    else if (args[i] === '--scope' && args[i + 1]) scope = args[++i];
    else if (args[i] === '--namespace' && args[i + 1]) namespace = args[++i];
    else if (args[i] === '--access-max' && args[i + 1]) accessMax = args[++i];
    else if (args[i] === '--kind' && args[i + 1]) kind = args[++i];
  }

  const params = new URLSearchParams();
  params.set('limit', String(limit));
  if (scope) params.set('scope', scope);
  if (namespace) params.set('namespace', namespace);
  if (accessMax) params.set('access_max', accessMax);
  if (kind) params.set('kind', kind);

  const data = await get(`/api/log?${params}`);

  if (!data.entries || data.entries.length === 0) {
    console.log(`${c.dim}No entries found.${c.reset}`);
    return;
  }

  console.log(`\n${c.bold}Recent Context (${data.entries.length} entries):${c.reset}\n`);
  for (let i = 0; i < data.entries.length; i++) {
    console.log(formatNode(data.entries[i], i));
  }
}

async function cmdAliases(args: string[]) {
  const sub = args[0];

  if (sub === 'add') {
    const alias = args[1];
    const canonical = args[2];
    if (!alias || !canonical) {
      console.log(`Usage: ctx aliases add <alias> <canonical>`);
      return;
    }
    await post('/api/aliases', { alias, canonical });
    console.log(`${c.green}Added:${c.reset} "${alias}" → "${canonical}"`);
    return;
  }

  if (sub === 'rm' || sub === 'remove') {
    const alias = args[1];
    if (!alias) {
      console.log(`Usage: ctx aliases rm <alias>`);
      return;
    }
    await del(`/api/aliases?alias=${encodeURIComponent(alias)}`);
    console.log(`${c.green}Removed:${c.reset} "${alias}"`);
    return;
  }

  // Default: list
  const data = await get('/api/aliases');
  if (!data.aliases || data.aliases.length === 0) {
    console.log(`${c.dim}No aliases configured.${c.reset}`);
    return;
  }

  // Group by canonical
  const groups: Record<string, any[]> = {};
  for (const a of data.aliases) {
    if (!groups[a.canonical]) groups[a.canonical] = [];
    groups[a.canonical].push(a);
  }

  console.log(`\n${c.bold}Scope Aliases (${data.aliases.length} total):${c.reset}\n`);
  for (const [canonical, aliases] of Object.entries(groups)) {
    const aliasList = aliases.map((a: any) => {
      const badge = a.source === 'learned' ? `${c.cyan}L${c.reset}` : a.source === 'seed' ? `${c.dim}S${c.reset}` : `${c.green}M${c.reset}`;
      return `${badge} ${a.alias}${a.usage_count > 0 ? ` ${c.dim}(${a.usage_count})${c.reset}` : ''}`;
    }).join(', ');
    console.log(`  ${c.bold}${canonical}${c.reset} ← ${aliasList}`);
  }
  console.log(`\n  ${c.dim}S=seed  M=manual  L=learned  (N)=usage count${c.reset}`);
}

async function cmdSignals(args: string[]) {
  let limit = 20;
  let scope: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--limit' && args[i + 1]) limit = parseInt(args[++i], 10);
    else if (args[i] === '--scope' && args[i + 1]) scope = args[++i];
  }

  const params = new URLSearchParams();
  params.set('limit', String(limit));
  if (scope) params.set('scope', scope);

  const data = await get(`/api/signals?${params}`);

  if (!data.signals || data.signals.length === 0) {
    console.log(`${c.dim}No voting signals yet. Context needs to be viewed by agents first.${c.reset}`);
    return;
  }

  console.log(`\n${c.bold}Voting Signals (${data.signals.length} nodes with views):${c.reset}\n`);
  console.log(`  ${c.dim}${'CID'.padEnd(18)} ${'Trust'.padEnd(14)} ${'Views'.padStart(5)} ${'Agents'.padStart(6)} ${'Endorse'.padStart(7)} ${'Stale'.padStart(5)} ${'Super'.padStart(5)}  Summary${c.reset}`);
  console.log(`  ${c.dim}${'─'.repeat(90)}${c.reset}`);

  for (const s of data.signals) {
    const endorseRate = s.total_views > 0 ? Math.round((s.endorsements / s.total_views) * 100) : 0;
    const endorseColor = endorseRate >= 80 ? c.green : endorseRate >= 50 ? c.yellow : c.red;
    console.log(
      `  ${s.cid.substring(0, 16)}.. ` +
      `${s.trust.padEnd(14)} ` +
      `${String(s.total_views).padStart(5)} ` +
      `${String(s.unique_agents).padStart(6)} ` +
      `${endorseColor}${String(s.endorsements).padStart(7)}${c.reset} ` +
      `${String(s.stales).padStart(5)} ` +
      `${String(s.supersedes).padStart(5)}  ` +
      `${(s.summary || '').substring(0, 40)}`
    );
  }

  console.log(`\n  ${c.dim}Endorse = views with no stale/supersede action (implicit agreement)${c.reset}`);
}

async function cmdObserve(args: string[]) {
  const note = args.join(' ').trim();
  if (!note) {
    console.log(`Usage: ctx observe <your observation>`);
    console.log(`  Example: ctx observe "conflict between session summaries was noise"`);
    return;
  }

  const result = await post('/api/record', {
    content: `Observation: ${note}`,
    kind: 'insight',
    ...parseWritePolicyArgs(args),
    scope: ['observations'],
    author: 'jason',
    source: 'manual',
  });

  console.log(`${c.green}Recorded${c.reset} ${c.dim}(${result.cid})${c.reset}`);
}

async function cmdNamespaces() {
  const data = await get('/api/namespaces');
  console.log(`\n${c.bold}Namespaces${c.reset}\n`);
  for (const item of data.namespaces || []) {
    console.log(`  ${String(item.namespace).padEnd(24)} ${String(item.count).padStart(5)}`);
  }

  if (Array.isArray(data.registry) && data.registry.length > 0) {
    console.log(`\n${c.bold}Registry${c.reset}`);
    for (const item of data.registry) {
      const description = item.description ? ` | ${item.description}` : '';
      const owner = item.owner ? ` | owner: ${item.owner}` : '';
      const policy = item.default_access || item.max_access
        ? ` | access: ${item.default_access || 'internal'} -> ${item.max_access || 'restricted'}`
        : '';
      console.log(`  ${String(item.namespace).padEnd(24)}${description}${owner}${policy}`);
    }
  }
}

async function cmdNamespacesManage(args: string[]) {
  const subcmd = args[0];

  if (!subcmd || subcmd === 'list') {
    await cmdNamespaces();
    return;
  }

  if (subcmd === 'add') {
    const namespace = args[1];
    if (!namespace) {
      console.log(`Usage: ctx namespaces add <namespace> [--description TEXT] [--owner NAME] [--default-access LEVEL] [--max-access LEVEL]`);
      return;
    }

    let description: string | undefined;
    let owner: string | undefined;
    let defaultAccess: 'public' | 'internal' | 'confidential' | 'restricted' | undefined;
    let maxAccess: 'public' | 'internal' | 'confidential' | 'restricted' | undefined;
    for (let i = 2; i < args.length; i++) {
      if (args[i] === '--description' && args[i + 1]) description = args[++i];
      else if (args[i] === '--owner' && args[i + 1]) owner = args[++i];
      else if (args[i] === '--default-access' && args[i + 1]) defaultAccess = args[++i] as typeof defaultAccess;
      else if (args[i] === '--max-access' && args[i + 1]) maxAccess = args[++i] as typeof maxAccess;
    }

    await post('/api/namespaces', {
      namespace,
      description,
      owner,
      default_access: defaultAccess,
      max_access: maxAccess,
    });
    console.log(`${c.green}Registered${c.reset} namespace ${c.bold}${namespace}${c.reset}`);
    return;
  }

  if (subcmd === 'rm' || subcmd === 'remove' || subcmd === 'delete') {
    const namespace = args[1];
    if (!namespace) {
      console.log(`Usage: ctx namespaces rm <namespace>`);
      return;
    }

    const result = await del(`/api/namespaces?namespace=${encodeURIComponent(namespace)}`);
    if (result.removed) {
      console.log(`${c.green}Removed${c.reset} namespace ${c.bold}${namespace}${c.reset}`);
    } else {
      console.log(`${c.yellow}No registry entry${c.reset} for namespace ${c.bold}${namespace}${c.reset}`);
    }
    return;
  }

  console.log(`Usage: ctx namespaces [list|add|rm]`);
}

async function cmdGovernanceSummary() {
  const data = await get('/api/governance-summary');
  console.log(`\n${c.bold}Governance Summary${c.reset}\n`);

  console.log(`${c.bold}Namespaces${c.reset}`);
  for (const item of data.namespaces || []) {
    console.log(`  ${String(item.namespace).padEnd(24)} ${String(item.count).padStart(5)}`);
  }

  console.log(`\n${c.bold}Access Levels${c.reset}`);
  for (const item of data.access_levels || []) {
    console.log(`  ${String(item.access_level).padEnd(24)} ${String(item.count).padStart(5)}`);
  }

  console.log(`\n${c.bold}Namespace / Access Matrix${c.reset}`);
  for (const item of data.namespace_access_matrix || []) {
    console.log(`  ${String(item.namespace).padEnd(20)} ${String(item.access_level).padEnd(14)} ${String(item.count).padStart(5)}`);
  }

  if (Array.isArray(data.namespace_roots) && data.namespace_roots.length > 0) {
    console.log(`\n${c.bold}Namespace Roots${c.reset}`);
    for (const item of data.namespace_roots) {
      console.log(`  ${String(item.root).padEnd(20)} namespaces: ${String(item.namespaces).padStart(3)} | entries: ${String(item.entries).padStart(5)}`);
    }
  }

  if (Array.isArray(data.registry) && data.registry.length > 0) {
    console.log(`\n${c.bold}Registry Policies${c.reset}`);
    for (const item of data.registry) {
      console.log(`  ${String(item.namespace).padEnd(24)} owner: ${item.owner || 'none'} | access: ${item.default_access || 'internal'} -> ${item.max_access || 'restricted'}`);
    }
  }
}

async function cmdGovernanceAudit() {
  const data = await get('/api/governance-audit');
  console.log(`\n${c.bold}Governance Audit${c.reset}\n`);
  console.log(`  Namespaces in use:      ${data.namespaces_in_use}`);
  console.log(`  Registered namespaces:  ${data.registered_namespaces}`);
  console.log(`  Default sensitive rows: ${data.default_namespace_sensitive_entries}`);

  console.log(`\n${c.bold}Issues${c.reset}`);
  for (const issue of data.issues || []) {
    console.log(`  - ${issue}`);
  }

  if ((data.unregistered_namespaces || []).length > 0) {
    console.log(`\n${c.bold}Unregistered Namespaces${c.reset}`);
    for (const namespace of data.unregistered_namespaces) {
      console.log(`  - ${namespace}`);
    }
  }

  if ((data.namespaces_without_owner || []).length > 0) {
    console.log(`\n${c.bold}Owner Gaps${c.reset}`);
    for (const namespace of data.namespaces_without_owner) {
      console.log(`  - ${namespace}`);
    }
  }
}

async function cmdRetentionSummary() {
  const data = await get('/api/retention-summary');
  console.log(`\n${c.bold}Retention Summary${c.reset}\n`);
  console.log(`  Expired entries:         ${data.expired_entries}`);
  console.log(`  Stale entries >30d old:  ${data.stale_entries_older_than_30d}`);
  console.log(`  Stale entries >90d old:  ${data.stale_entries_older_than_90d}`);
}

async function cmdAuditReport(args: string[]) {
  let days = 14;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--days' && args[i + 1]) days = parseInt(args[++i], 10);
  }

  const data = await get(`/api/audit-report?days=${days}`);
  console.log(`\n${c.bold}Audit Report${c.reset}\n`);
  console.log(`  Window: ${data.window_days}d`);

  console.log(`\n${c.bold}Operations${c.reset}`);
  for (const item of data.operations || []) {
    console.log(`  ${String(item.operation).padEnd(24)} ${String(item.count).padStart(5)}`);
  }

  console.log(`\n${c.bold}Engineers${c.reset}`);
  for (const item of data.engineers || []) {
    console.log(`  ${String(item.engineer).padEnd(24)} ${String(item.count).padStart(5)}`);
  }

  console.log(`\n${c.bold}Recent Activity${c.reset}`);
  for (const item of data.recent_activity || []) {
    const detail = item.query ? ` | ${item.query}` : item.results_count !== null && item.results_count !== undefined ? ` | results: ${item.results_count}` : '';
    console.log(`  ${item.timestamp} | ${item.operation} | ${item.engineer}${detail}`);
  }
}

async function cmdIngestArtifact(args: string[]) {
  const targetPath = args.find(arg => !arg.startsWith('--'));
  if (!targetPath) {
    console.log(`Usage: ctx ingest-artifact <path> [--author X] [--scope tag1,tag2] [--kind K] [--tier T] [--dry-run]`);
    return;
  }

  let author = process.env.SCL_AUTHOR || process.env.USER || 'unknown';
  let scopeOverride: string[] | undefined;
  let kindOverride: string | undefined;
  let tierOverride: string | undefined;
  const dryRun = args.includes('--dry-run');
  const policy = parseWritePolicyArgs(args);

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--author' && args[i + 1]) author = args[++i];
    else if (args[i] === '--scope' && args[i + 1]) scopeOverride = args[++i].split(',').map(s => s.trim()).filter(Boolean);
    else if (args[i] === '--kind' && args[i + 1]) kindOverride = args[++i];
    else if (args[i] === '--tier' && args[i + 1]) tierOverride = args[++i];
  }

  const resolvedPath = path.resolve(targetPath);
  const content = await readFile(resolvedPath, 'utf-8');
  const inferred = inferArtifactMetadata(resolvedPath);
  const payload = {
    author,
    content,
    kind: kindOverride || inferred.kind,
    tier: tierOverride || inferred.tier,
    ...policy,
    scope: scopeOverride || inferred.scope,
    source: 'artifact_file',
  };

  if (dryRun) {
    console.log(`\n${c.bold}Artifact Preview${c.reset}\n`);
    console.log(`  Path:   ${resolvedPath}`);
    console.log(`  Kind:   ${payload.kind}`);
    console.log(`  Tier:   ${payload.tier}`);
    console.log(`  Scope:  ${(payload.scope || []).join(', ') || 'none'}`);
    console.log(`  Source: ${payload.source}`);
    console.log(`  Bytes:  ${Buffer.byteLength(content, 'utf-8')}`);
    return;
  }

  const result = await post('/api/record', payload);
  console.log(`${c.green}Recorded${c.reset} ${c.dim}(${result.cid})${c.reset}`);
}

async function cmdIngestPrDescription(args: string[]) {
  const targetPath = args.find(arg => !arg.startsWith('--'));
  if (!targetPath) {
    console.log(`Usage: ctx ingest-pr-description <path> [--author X] [--scope tag1,tag2] [--kind K] [--tier T] [--dry-run]`);
    return;
  }

  let author = process.env.SCL_AUTHOR || process.env.USER || 'unknown';
  let scopeOverride: string[] | undefined;
  let kindOverride: string | undefined;
  let tierOverride: string | undefined;
  const dryRun = args.includes('--dry-run');
  const policy = parseWritePolicyArgs(args);

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--author' && args[i + 1]) author = args[++i];
    else if (args[i] === '--scope' && args[i + 1]) scopeOverride = args[++i].split(',').map(s => s.trim()).filter(Boolean);
    else if (args[i] === '--kind' && args[i + 1]) kindOverride = args[++i];
    else if (args[i] === '--tier' && args[i + 1]) tierOverride = args[++i];
  }

  const resolvedPath = path.resolve(targetPath);
  const content = await readFile(resolvedPath, 'utf-8');
  const inferred = inferArtifactMetadata(resolvedPath);
  const defaultKind = kindOverride || (inferred.kind === 'active_work' ? 'active_work' : 'decision');
  const defaultTier = tierOverride || (defaultKind === 'decision' ? 'L1' : inferred.tier === 'L0' ? 'L1' : inferred.tier);
  const payload = {
    author,
    content,
    kind: defaultKind,
    tier: defaultTier,
    ...policy,
    scope: scopeOverride || inferred.scope,
    source: 'pr_description',
  };

  if (dryRun) {
    console.log(`\n${c.bold}PR Description Preview${c.reset}\n`);
    console.log(`  Path:   ${resolvedPath}`);
    console.log(`  Kind:   ${payload.kind}`);
    console.log(`  Tier:   ${payload.tier}`);
    console.log(`  Scope:  ${(payload.scope || []).join(', ') || 'none'}`);
    console.log(`  Source: ${payload.source}`);
    console.log(`  Bytes:  ${Buffer.byteLength(content, 'utf-8')}`);
    return;
  }

  const result = await post('/api/record', payload);
  console.log(`${c.green}Recorded${c.reset} ${c.dim}(${result.cid})${c.reset}`);
}

async function cmdIngestReviewThread(args: string[]) {
  const targetPath = args.find(arg => !arg.startsWith('--'));
  if (!targetPath) {
    console.log(`Usage: ctx ingest-review-thread <path> [--author X] [--scope tag1,tag2] [--kind K] [--tier T] [--dry-run]`);
    return;
  }

  let author = process.env.SCL_AUTHOR || process.env.USER || 'unknown';
  let scopeOverride: string[] | undefined;
  let kindOverride: string | undefined;
  let tierOverride: string | undefined;
  const dryRun = args.includes('--dry-run');
  const policy = parseWritePolicyArgs(args);

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--author' && args[i + 1]) author = args[++i];
    else if (args[i] === '--scope' && args[i + 1]) scopeOverride = args[++i].split(',').map(s => s.trim()).filter(Boolean);
    else if (args[i] === '--kind' && args[i + 1]) kindOverride = args[++i];
    else if (args[i] === '--tier' && args[i + 1]) tierOverride = args[++i];
  }

  const resolvedPath = path.resolve(targetPath);
  const content = await readFile(resolvedPath, 'utf-8');
  const inferred = inferArtifactMetadata(resolvedPath);
  const normalizedContent = content.toLowerCase();
  const defaultKind = kindOverride || (/(decision|approve|adopt|agreed)/i.test(content)
    ? 'decision'
    : /(risk|bug|blocked|gotcha|issue|regression|requested change)/i.test(content)
      ? 'gotcha'
      : 'insight');
  const defaultTier = tierOverride || (defaultKind === 'decision' ? 'L1' : 'L3');
  const payload = {
    author,
    content,
    kind: defaultKind,
    tier: defaultTier,
    ...policy,
    scope: scopeOverride || inferred.scope,
    source: 'pr_review',
  };

  if (dryRun) {
    console.log(`\n${c.bold}PR Review Preview${c.reset}\n`);
    console.log(`  Path:   ${resolvedPath}`);
    console.log(`  Kind:   ${payload.kind}`);
    console.log(`  Tier:   ${payload.tier}`);
    console.log(`  Scope:  ${(payload.scope || []).join(', ') || 'none'}`);
    console.log(`  Source: ${payload.source}`);
    console.log(`  Bytes:  ${Buffer.byteLength(content, 'utf-8')}`);
    return;
  }

  const result = await post('/api/record', payload);
  console.log(`${c.green}Recorded${c.reset} ${c.dim}(${result.cid})${c.reset}`);
}

async function cmdSessionSummary(args: string[]) {
  const targetPath = args.find(arg => !arg.startsWith('--'));
  if (!targetPath) {
    console.log(`Usage: ctx session-summary <path> [--author X] [--scope tag1,tag2] [--kind K] [--tier T] [--record]`);
    return;
  }

  let author = process.env.SCL_AUTHOR || process.env.USER || 'unknown';
  let scopeOverride: string[] | undefined;
  let kindOverride: string | undefined;
  let tierOverride: string | undefined;
  const record = args.includes('--record');
  const policy = parseWritePolicyArgs(args);

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--author' && args[i + 1]) author = args[++i];
    else if (args[i] === '--scope' && args[i + 1]) scopeOverride = args[++i].split(',').map(s => s.trim()).filter(Boolean);
    else if (args[i] === '--kind' && args[i + 1]) kindOverride = args[++i];
    else if (args[i] === '--tier' && args[i + 1]) tierOverride = args[++i];
  }

  const resolvedPath = path.resolve(targetPath);
  const content = await readFile(resolvedPath, 'utf-8');
  const inferred = inferArtifactMetadata(resolvedPath);
  const defaultKind = kindOverride || (/(decision|conclusion|agreed)/i.test(content)
    ? 'decision'
    : /(gotcha|risk|bug|blocked|follow-up)/i.test(content)
      ? 'gotcha'
      : 'active_work');
  const defaultTier = tierOverride || (defaultKind === 'decision' ? 'L1' : defaultKind === 'active_work' ? 'L2' : 'L3');
  const payload = {
    author,
    content,
    kind: defaultKind,
    tier: defaultTier,
    ...policy,
    scope: scopeOverride || inferred.scope,
    source: 'agent_session',
  };

  console.log(`\n${c.bold}Session Summary Preview${c.reset}\n`);
  console.log(`  Path:   ${resolvedPath}`);
  console.log(`  Kind:   ${payload.kind}`);
  console.log(`  Tier:   ${payload.tier}`);
  console.log(`  Scope:  ${(payload.scope || []).join(', ') || 'none'}`);
  console.log(`  Source: ${payload.source}`);
  console.log(`  Bytes:  ${Buffer.byteLength(content, 'utf-8')}`);

  if (!record) {
    console.log(`\n${c.dim}Dry run only. Re-run with --record to store this session summary in SCL.${c.reset}`);
    return;
  }

  const result = await post('/api/record', payload);
  console.log(`\n${c.green}Recorded${c.reset} ${c.dim}(${result.cid})${c.reset}`);
}

async function cmdPilotObservation(args: string[]) {
  const category = args[0];
  if (!category) {
    console.log('Usage: ctx pilot-observation <helped|hurt|false_positive|missing_context|cleanup|promotion|general> <note> [--author X] [--scope tag1,tag2] [--namespace N] [--access LEVEL]');
    return;
  }

  let author = process.env.SCL_AUTHOR || process.env.USER || 'unknown';
  let scope: string[] = [];
  const noteParts: string[] = [];
  const policy = parseWritePolicyArgs(args, 1);

  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--author' && args[i + 1]) author = args[++i];
    else if (args[i] === '--scope' && args[i + 1]) scope = args[++i].split(',').map(s => s.trim()).filter(Boolean);
    else if (args[i] === '--namespace' && args[i + 1]) i++;
    else if (args[i] === '--access' && args[i + 1]) i++;
    else noteParts.push(args[i]);
  }

  const note = noteParts.join(' ').trim();
  if (!note) {
    console.log('Usage: ctx pilot-observation <category> <note> [--author X] [--scope tag1,tag2] [--namespace N] [--access LEVEL]');
    return;
  }

  const result = await post('/api/pilot-observation', { author, category, note, scope, ...policy });
  console.log(`\n${c.green}Recorded${c.reset} ${c.dim}(${result.cid})${c.reset} ${category}`);
}

async function cmdWatchArtifacts(args: string[]) {
  let rootDir = process.cwd();
  let limit = 30;
  let intervalSeconds = 5;
  let author = process.env.SCL_AUTHOR || process.env.USER || 'unknown';
  const apply = args.includes('--apply');
  const policy = parseWritePolicyArgs(args);

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--root' && args[i + 1]) rootDir = path.resolve(args[++i]);
    else if (args[i] === '--limit' && args[i + 1]) limit = parseInt(args[++i], 10);
    else if (args[i] === '--interval' && args[i + 1]) intervalSeconds = parseInt(args[++i], 10);
    else if (args[i] === '--author' && args[i + 1]) author = args[++i];
  }

  const known = new Map<string, number>();
  const seed = await collectArtifactPreviews(rootDir, limit);
  for (const preview of seed) {
    const stats = await stat(preview.path);
    known.set(preview.path, stats.mtimeMs);
  }

  console.log(`Watching ${rootDir} every ${intervalSeconds}s for artifact changes (${apply ? 'apply' : 'preview'} mode). Press Ctrl+C to stop.`);

  while (true) {
    const previews = await collectArtifactPreviews(rootDir, limit);
    for (const preview of previews) {
      const stats = await stat(preview.path);
      const previousMtime = known.get(preview.path);
      if (previousMtime === undefined || stats.mtimeMs > previousMtime) {
        known.set(preview.path, stats.mtimeMs);
        console.log(`\n${c.bold}Artifact changed${c.reset}: ${preview.path}`);
        console.log(`  ${c.dim}${preview.kind} | ${preview.tier} | scope: ${(preview.scope || []).join(', ') || 'none'}${c.reset}`);
        if (apply) {
          const content = await readFile(preview.path, 'utf-8');
          const result = await post('/api/record', {
            author,
            content,
            kind: preview.kind,
            tier: preview.tier,
            ...policy,
            scope: preview.scope,
            source: 'artifact_file',
          });
          console.log(`  ${c.green}Recorded${c.reset} ${c.dim}(${result.cid})${c.reset}`);
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, intervalSeconds * 1000));
  }
}

async function cmdScanArtifacts(args: string[]) {
  let rootDir = process.cwd();
  let limit = 30;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--root' && args[i + 1]) rootDir = path.resolve(args[++i]);
    else if (args[i] === '--limit' && args[i + 1]) limit = parseInt(args[++i], 10);
  }

  const previews = await collectArtifactPreviews(rootDir, limit);

  console.log(`\n${c.bold}Artifact Scan${c.reset}\n`);
  console.log(`  Root:  ${rootDir}`);
  console.log(`  Found: ${previews.length}`);

  if (previews.length === 0) {
    console.log(`\n${c.dim}No candidate artifact files found.${c.reset}`);
    return;
  }

  for (const preview of previews) {
    console.log(`\n  ${preview.path}`);
    console.log(`    ${c.dim}${preview.kind} | ${preview.tier} | scope: ${(preview.scope || []).join(', ') || 'none'} | ${preview.bytes} bytes${c.reset}`);
  }
}

async function cmdIngestArtifacts(args: string[]) {
  let rootDir = process.cwd();
  let limit = 30;
  let author = process.env.SCL_AUTHOR || process.env.USER || 'unknown';
  const apply = args.includes('--apply');
  const policy = parseWritePolicyArgs(args);

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--root' && args[i + 1]) rootDir = path.resolve(args[++i]);
    else if (args[i] === '--limit' && args[i + 1]) limit = parseInt(args[++i], 10);
    else if (args[i] === '--author' && args[i + 1]) author = args[++i];
  }

  const previews = await collectArtifactPreviews(rootDir, limit);

  console.log(`\n${c.bold}Artifact Ingestion Preview${c.reset}\n`);
  console.log(`  Root:   ${rootDir}`);
  console.log(`  Files:  ${previews.length}`);

  if (previews.length === 0) {
    console.log(`\n${c.dim}No candidate artifact files found.${c.reset}`);
    return;
  }

  for (const preview of previews) {
    console.log(`  ${preview.path}`);
    console.log(`    ${c.dim}${preview.kind} | ${preview.tier} | scope: ${(preview.scope || []).join(', ') || 'none'} | ${preview.bytes} bytes${c.reset}`);
  }

  if (!apply) {
    console.log(`\n${c.dim}Dry run only. Re-run with --apply to ingest these artifacts.${c.reset}`);
    return;
  }

  let created = 0;
  for (const preview of previews) {
    const content = await readFile(preview.path, 'utf-8');
    const result = await post('/api/record', {
      author,
      content,
      kind: preview.kind,
      tier: preview.tier,
      ...policy,
      scope: preview.scope,
      source: 'artifact_file',
    });
    if (result?.cid) created++;
  }

  console.log(`\n${c.green}Recorded:${c.reset} ${created}`);
}

async function cmdDoctor() {
  const [health, doctor] = await Promise.all([
    get('/health'),
    get('/api/doctor'),
  ]);

  console.log(`\n${c.bold}SCL Doctor${c.reset}\n`);
  console.log(`  Server:  ${doctor.ok ? c.green + 'ok' : c.red + 'degraded'}${c.reset}`);
  console.log(`  Version: ${health.version}`);
  console.log(`  DB:      ${doctor.checks.db.ok ? c.green + 'ok' : c.red + 'fail'}${c.reset} ${c.dim}${doctor.checks.db.message || ''}${c.reset}`);
  console.log(`  Ollama:  ${doctor.checks.ollama.ok ? c.green + 'ok' : c.red + 'fail'}${c.reset} ${c.dim}${doctor.checks.ollama.message || ''}${c.reset}`);
  console.log(`  Uptime:  ${doctor.metrics.uptime_seconds}s`);
  console.log(`\n${c.bold}Counters${c.reset}`);
  for (const [key, value] of Object.entries(doctor.metrics.counters)) {
    console.log(`  ${key.padEnd(24)} ${String(value).padStart(6)}`);
  }
}

async function cmdPilotReport() {
  const report = await get('/api/pilot-summary');

  console.log(`\n${c.bold}SCL Pilot Report${c.reset}\n`);
  console.log(`  Health:             ${report.ok ? c.green + 'ok' : c.red + 'degraded'}${c.reset}`);
  console.log(`  Review queue:       ${report.review_queue.items.length}`);
  console.log(`  Trace backlog:      ${report.review_queue_backlog}`);
  console.log(`  Promotable queue:   ${report.promotable_queue.items.length}`);
  console.log(`  Stale-prone active: ${report.hygiene.stale_prone_entries_active}`);
  console.log(`  Test noise active:  ${report.hygiene.likely_test_entries_active}`);
  console.log(`  Recent entries:     ${report.recent_entries}`);
  console.log(`  Active authors:     ${report.active_authors}`);
  console.log(`  Active scopes:      ${report.active_scopes}`);
  if (report.latest_weekly_report) {
    console.log(`  Latest weekly:      ${report.latest_weekly_report.age_days}d old (${report.latest_weekly_report.freshness})`);
  } else {
    console.log(`  Latest weekly:      none recorded`);
  }

  if (report.review_queue.items.length > 0) {
    console.log(`\n${c.bold}Top Review Items${c.reset}`);
    for (const item of report.review_queue.items.slice(0, 5)) {
      console.log(`  ${item.node.cid}  ${item.node.summary}`);
      console.log(`    ${c.dim}${item.recommended_action} | ${item.curation_policy} | ${item.policy_rationale}${c.reset}`);
    }
  }

  if (report.promotable_queue.items.length > 0) {
    console.log(`\n${c.bold}Top Promotable Candidates${c.reset}`);
    for (const item of report.promotable_queue.items.slice(0, 5)) {
      console.log(`  ${item.node.cid}  ${item.node.summary}`);
      console.log(`    ${c.dim}${item.policy_rationale}${c.reset}`);
    }
  }
}

async function cmdPilotChecklist() {
  const checklist = await get('/api/pilot-checklist');
  const items = checklist.items || [];

  console.log(`\n${c.bold}Pilot Checklist${c.reset}\n`);
  if (items.length === 0) {
    console.log(`  ${c.dim}No checklist items returned.${c.reset}`);
    return;
  }

  for (const item of items) {
    const badge = item.status === 'pass'
      ? `${c.green}pass${c.reset}`
      : item.status === 'warn'
        ? `${c.yellow}warn${c.reset}`
        : `${c.red}fail${c.reset}`;
    console.log(`  ${item.label}: ${badge}`);
    console.log(`    ${c.dim}${item.detail}${c.reset}`);
  }
}

async function cmdPilotHistory(args: string[]) {
  let limit = 10;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--limit' && args[i + 1]) limit = parseInt(args[++i], 10);
  }

  const history = await get(`/api/pilot-history?limit=${encodeURIComponent(String(limit))}`);
  const entries = history.entries || [];

  console.log(`\n${c.bold}Pilot History${c.reset}\n`);
  if (entries.length === 0) {
    console.log(`  ${c.dim}No pilot evidence entries found.${c.reset}`);
    return;
  }

  for (let i = 0; i < entries.length; i++) {
    console.log(formatNode(entries[i], i));
  }
}

async function cmdPilotMetrics() {
  const metrics = await get('/api/pilot-metrics');

  console.log(`\n${c.bold}Pilot Metrics${c.reset}\n`);
  console.log(`  Evidence total:         ${metrics.evidence_total}`);
  console.log(`  Evidence last 14d:      ${metrics.evidence_last_14d}`);
  console.log(`  Weekly reports total:   ${metrics.weekly_reports_total}`);
  console.log(`  Weekly reports last14d: ${metrics.weekly_reports_last_14d}`);
  console.log(`  Observations total:     ${metrics.observations_total}`);
  console.log(`  Observations last14d:   ${metrics.observations_last_14d}`);
  console.log(`\n${c.bold}Relevant Counters${c.reset}`);
  console.log(`  records_created         ${metrics.counters.records_created}`);
  console.log(`  queries_executed        ${metrics.counters.queries_executed}`);
  console.log(`  context_updates         ${metrics.counters.context_updates}`);
  console.log(`  doctor_checks           ${metrics.counters.doctor_checks}`);
  console.log(`  conflicts_detected      ${metrics.counters.conflicts_detected}`);
  console.log(`  embedding_failures      ${metrics.counters.embedding_failures}`);
}

async function cmdPilotTrends() {
  const trends = await get('/api/pilot-trends');

  console.log(`\n${c.bold}Pilot Trends${c.reset}\n`);
  console.log(`  Evidence last 7d:       ${trends.windows.last_7d.evidence}`);
  console.log(`  Evidence previous 7d:   ${trends.windows.previous_7d.evidence}`);
  console.log(`  Evidence delta:         ${trends.deltas.evidence_7d_vs_prev_7d >= 0 ? '+' : ''}${trends.deltas.evidence_7d_vs_prev_7d}`);
  console.log(`  Weekly reports last 7d: ${trends.windows.last_7d.weekly_reports}`);
  console.log(`  Weekly delta:           ${trends.deltas.weekly_reports_7d_vs_prev_7d >= 0 ? '+' : ''}${trends.deltas.weekly_reports_7d_vs_prev_7d}`);
  console.log(`  Observations last 7d:   ${trends.windows.last_7d.observations}`);
  console.log(`  Observation delta:      ${trends.deltas.observations_7d_vs_prev_7d >= 0 ? '+' : ''}${trends.deltas.observations_7d_vs_prev_7d}`);
  console.log(`  Active authors 14d:     ${trends.activity.active_authors_last_14d}`);
  console.log(`  Active scopes 14d:      ${trends.activity.active_scopes_last_14d}`);
  console.log(`  Review queue pressure:  ${trends.pressure.review_queue}`);
  console.log(`  Stale-prone active:     ${trends.pressure.stale_prone_active}`);
  console.log(`  Test noise active:      ${trends.pressure.likely_test_active}`);
  console.log(`  Promotable active:      ${trends.pressure.promotable_active}`);
  if (trends.latest_weekly_report) {
    console.log(`  Latest weekly:          ${trends.latest_weekly_report.age_days}d old (${trends.latest_weekly_report.freshness})`);
  } else {
    console.log(`  Latest weekly:          none recorded`);
  }
}

async function cmdTeamPilotSummary() {
  const report = await get('/api/team-pilot-summary');

  console.log(`\n${c.bold}Team Pilot Summary${c.reset}\n`);
  const statusColor = report.status === 'healthy'
    ? c.green
    : report.status === 'watch'
      ? c.yellow
      : c.red;
  console.log(`  Status:                ${statusColor}${report.status}${c.reset}`);
  console.log(`  Active authors 14d:    ${report.activity.active_authors_last_14d}`);
  console.log(`  Active scopes 14d:     ${report.activity.active_scopes_last_14d}`);
  console.log(`  Review queue pressure: ${report.pressure.review_queue}`);
  console.log(`  Stale-prone active:    ${report.pressure.stale_prone_active}`);
  console.log(`  Test noise active:     ${report.pressure.likely_test_active}`);
  console.log(`  Promotable active:     ${report.pressure.promotable_active}`);
  if (report.cadence) {
    console.log(`  Latest weekly:         ${report.cadence.age_days}d old (${report.cadence.freshness})`);
  } else {
    console.log(`  Latest weekly:         none recorded`);
  }
  console.log(`  Evidence delta:        ${report.trends.evidence_7d_vs_prev_7d >= 0 ? '+' : ''}${report.trends.evidence_7d_vs_prev_7d}`);
  console.log(`  Weekly delta:          ${report.trends.weekly_reports_7d_vs_prev_7d >= 0 ? '+' : ''}${report.trends.weekly_reports_7d_vs_prev_7d}`);
  console.log(`  Observation delta:     ${report.trends.observations_7d_vs_prev_7d >= 0 ? '+' : ''}${report.trends.observations_7d_vs_prev_7d}`);

  console.log(`\n${c.bold}Why${c.reset}`);
  for (const line of report.rationale || []) {
    console.log(`  - ${line}`);
  }

  console.log(`\n${c.bold}Next Steps${c.reset}`);
  for (const line of report.recommended_next_steps || []) {
    console.log(`  - ${line}`);
  }
}

async function cmdPilotHotspots() {
  const report = await get('/api/pilot-hotspots');

  console.log(`\n${c.bold}Pilot Hotspots${c.reset}\n`);

  const printSection = (title: string, items: Array<{ label: string; count: number }>) => {
    console.log(`${c.bold}${title}${c.reset}`);
    if (items.length === 0) {
      console.log(`  ${c.dim}none${c.reset}`);
      console.log('');
      return;
    }
    for (const item of items) {
      console.log(`  ${item.label.padEnd(28)} ${String(item.count).padStart(4)}`);
    }
    console.log('');
  };

  printSection('Stale-Prone By Scope', (report.stale_prone_by_scope || []).map((item: any) => ({ label: item.scope, count: item.count })));
  printSection('Likely Test By Source', (report.likely_test_by_source || []).map((item: any) => ({ label: item.source, count: item.count })));
  printSection('Active Entries By Author', (report.active_entries_by_author || []).map((item: any) => ({ label: item.author, count: item.count })));
  printSection('Review Queue By Scope', (report.review_queue_by_scope || []).map((item: any) => ({ label: item.scope, count: item.count })));
}

async function cmdPilotCleanupCandidates() {
  const report = await get('/api/pilot-cleanup-candidates');

  console.log(`\n${c.bold}Pilot Cleanup Candidates${c.reset}\n`);

  const printEntries = (title: string, items: Array<{ cid: string; summary: string; source: string; author: string; scope: string[] }>) => {
    console.log(`${c.bold}${title}${c.reset}`);
    if (items.length === 0) {
      console.log(`  ${c.dim}none${c.reset}\n`);
      return;
    }
    for (const item of items) {
      console.log(`  ${item.cid}  ${item.summary}`);
      console.log(`    ${c.dim}${item.source} | ${item.author} | scope: ${(item.scope || []).join(', ') || 'none'}${c.reset}`);
    }
    console.log('');
  };

  printEntries('Likely Test Candidates', report.likely_test || []);
  printEntries('Stale-Prone Candidates', report.stale_prone || []);
}

async function cmdPilotOperatorDigest() {
  const report = await get('/api/pilot-operator-digest');
  const status = report.team_status;

  console.log(`\n${c.bold}Pilot Operator Digest${c.reset}\n`);
  console.log(`  Generated:             ${new Date(report.generated_at).toLocaleString()}`);
  console.log(`  Status:                ${status.status}`);
  console.log(`  Active authors 14d:    ${status.activity.active_authors_last_14d}`);
  console.log(`  Active scopes 14d:     ${status.activity.active_scopes_last_14d}`);
  console.log(`  Review queue pressure: ${status.pressure.review_queue}`);
  console.log(`  Stale-prone active:    ${status.pressure.stale_prone_active}`);
  console.log(`  Test noise active:     ${status.pressure.likely_test_active}`);

  console.log(`\n${c.bold}Why${c.reset}`);
  for (const line of status.rationale || []) {
    console.log(`  - ${line}`);
  }

  console.log(`\n${c.bold}Next Steps${c.reset}`);
  for (const line of status.recommended_next_steps || []) {
    console.log(`  - ${line}`);
  }

  const printCompact = (title: string, rows: string[]) => {
    console.log(`\n${c.bold}${title}${c.reset}`);
    if (rows.length === 0) {
      console.log(`  ${c.dim}none${c.reset}`);
      return;
    }
    for (const row of rows) {
      console.log(`  - ${row}`);
    }
  };

  printCompact(
    'Hotspots',
    [
      ...(report.hotspots.stale_prone_by_scope || []).slice(0, 3).map((item: any) => `stale-prone scope ${item.scope}: ${item.count}`),
      ...(report.hotspots.review_queue_by_scope || []).slice(0, 3).map((item: any) => `review scope ${item.scope}: ${item.count}`),
    ]
  );

  printCompact(
    'Cleanup Candidates',
    [
      ...(report.cleanup_candidates.likely_test || []).slice(0, 5).map((item: any) => `${item.cid} ${item.summary}`),
      ...(report.cleanup_candidates.stale_prone || []).slice(0, 3).map((item: any) => `${item.cid} ${item.summary}`),
    ]
  );

  printCompact(
    'Review Candidates',
    (report.review_candidates || []).slice(0, 6).map((item: any) =>
      `${item.cid} ${item.summary} (${item.recommended_action}, ${item.severity}, ${(item.scope || []).join(', ') || 'unscoped'})`
    )
  );
}

async function cmdPilotSignals() {
  const report = await get('/api/pilot-signals');
  console.log(`\n${c.bold}Pilot Signals${c.reset}\n`);
  for (const [key, value] of Object.entries(report.last_14d || {})) {
    console.log(`  ${key.padEnd(18)} ${String(value).padStart(4)}`);
  }

  if ((report.recent_observations || []).length > 0) {
    console.log(`\n${c.bold}Recent Observations${c.reset}`);
    for (const item of report.recent_observations.slice(0, 6)) {
      console.log(`  ${item.cid}  ${item.summary}`);
      console.log(`    ${c.dim}${item.author} | scope: ${(item.scope || []).join(', ') || 'none'}${c.reset}`);
    }
  }
}

async function cmdPilotRetrospective(args: string[]) {
  let scope = 'shared-context-layer';
  let author = process.env.SCL_AUTHOR || process.env.USER || 'unknown';
  const record = args.includes('--record');
  const policy = parseWritePolicyArgs(args);

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--scope' && args[i + 1]) scope = args[++i];
    else if (args[i] === '--author' && args[i + 1]) author = args[++i];
  }

  const report = await get(`/api/pilot-retrospective?scope=${encodeURIComponent(scope)}`);
  console.log(`\n${c.bold}Pilot Retrospective${c.reset}\n`);
  console.log(report.content);

  if (!record) {
    console.log(`\n${c.dim}Dry run only. Re-run with --record to store this retrospective in SCL.${c.reset}`);
    return;
  }

  const result = await post('/api/record', {
    author,
    kind: 'insight',
    source: 'manual',
    ...policy,
    scope: ['shared-context-layer', 'phase-5', 'pilot', 'retrospective'],
    content: report.content,
  });

  console.log(`\n${c.green}Recorded${c.reset} ${c.dim}(${result.cid})${c.reset}`);
}

async function cmdPilotWeeklyReport(args: string[]) {
  let week = 'current-week';
  let author = process.env.SCL_AUTHOR || process.env.USER || 'unknown';
  let scope = 'shared-context-layer';
  const record = args.includes('--record');
  const policy = parseWritePolicyArgs(args);

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--week' && args[i + 1]) week = args[++i];
    else if (args[i] === '--author' && args[i + 1]) author = args[++i];
    else if (args[i] === '--scope' && args[i + 1]) scope = args[++i];
  }

  const preview = await get(`/api/pilot-weekly-report?week=${encodeURIComponent(week)}&scope=${encodeURIComponent(scope)}`);
  const content = preview.content;

  console.log(`\n${c.bold}Pilot Weekly Report${c.reset}\n`);
  console.log(content);

  if (!record) {
    console.log(`\n${c.dim}Dry run only. Re-run with --record to store this report in SCL.${c.reset}`);
    return;
  }

  const result = await post('/api/record', {
    author,
    kind: 'insight',
    source: 'manual',
    ...policy,
    scope: ['shared-context-layer', 'phase-3', 'pilot', 'weekly-report'],
    content,
  });

  console.log(`\n${c.green}Recorded${c.reset} ${c.dim}(${result.cid})${c.reset}`);
}

async function cmdHygiene() {
  const report = await get('/api/hygiene');

  console.log(`\n${c.bold}SCL Hygiene${c.reset}\n`);
  console.log(`  Sampled entries:      ${report.sampled_entries}`);
  console.log(`  Stale entries:        ${report.stale_entries}`);
  console.log(`  Missing embeddings:   ${report.missing_embeddings}`);
  console.log(`  Observation entries:  ${report.observation_entries}`);
  console.log(`  Likely test total:    ${report.likely_test_entries_total}`);
  console.log(`  Likely test active:   ${report.likely_test_entries_active}`);
  console.log(`  Likely test stale:    ${report.likely_test_entries_stale}`);
  console.log(`  Stale-prone active:   ${report.stale_prone_entries_active}`);
  console.log(`  Promotable active:    ${report.promotable_entries_active}`);

  if (report.likely_test_cids_active && report.likely_test_cids_active.length > 0) {
    console.log(`\n${c.bold}Likely Test CIDs (Active)${c.reset}`);
    for (const cid of report.likely_test_cids_active) {
      console.log(`  ${cid}`);
    }
  }

  if (report.likely_test_cids_stale && report.likely_test_cids_stale.length > 0) {
    console.log(`\n${c.bold}Likely Test CIDs (Already Stale)${c.reset}`);
    for (const cid of report.likely_test_cids_stale) {
      console.log(`  ${cid}`);
    }
  }

  if (report.stale_prone_cids_active && report.stale_prone_cids_active.length > 0) {
    console.log(`\n${c.bold}Stale-Prone CIDs (Active)${c.reset}`);
    for (const cid of report.stale_prone_cids_active) {
      console.log(`  ${cid}`);
    }
  }

  if (report.promotable_cids_active && report.promotable_cids_active.length > 0) {
    console.log(`\n${c.bold}Promotable CIDs (Active)${c.reset}`);
    for (const cid of report.promotable_cids_active) {
      console.log(`  ${cid}`);
    }
  }
}

async function cmdCleanupTestData(args: string[]) {
  const apply = args.includes('--apply');
  const authorFlag = args.find(arg => arg.startsWith('--author='));
  const author = authorFlag ? authorFlag.split('=')[1] : (process.env.SCL_AUTHOR || process.env.USER || 'unknown');

  const report = await get('/api/hygiene');
  const cids: string[] = report.likely_test_cids_active || [];

  if (cids.length === 0) {
    console.log(`\n${c.green}No likely test/demo entries found.${c.reset}`);
    return;
  }

  console.log(`\n${c.bold}Cleanup Preview${c.reset}\n`);
  console.log(`  Likely test/demo entries: ${c.yellow}${cids.length}${c.reset}`);
  for (const cid of cids) {
    console.log(`  ${cid}`);
  }

  if (!apply) {
    console.log(`\n${c.dim}Dry run only. Re-run with --apply to mark these entries stale.${c.reset}`);
    return;
  }

  const result = await post('/api/admin/stale', {
    cids,
    author,
    reason: 'bulk cleanup of likely test/demo context',
  });

  console.log(`\n${c.green}Marked stale:${c.reset} ${result.updated}`);
}

async function cmdCleanupStaleProne(args: string[]) {
  const apply = args.includes('--apply');
  const authorFlag = args.find(arg => arg.startsWith('--author='));
  const author = authorFlag ? authorFlag.split('=')[1] : (process.env.SCL_AUTHOR || process.env.USER || 'unknown');

  const report = await get('/api/hygiene');
  const cids: string[] = report.stale_prone_cids_active || [];

  if (cids.length === 0) {
    console.log(`\n${c.green}No stale-prone active entries found.${c.reset}`);
    return;
  }

  console.log(`\n${c.bold}Stale-Prone Cleanup Preview${c.reset}\n`);
  console.log(`  Stale-prone active entries: ${c.yellow}${cids.length}${c.reset}`);
  for (const cid of cids) {
    console.log(`  ${cid}`);
  }

  if (!apply) {
    console.log(`\n${c.dim}Dry run only. Re-run with --apply to mark these entries stale.${c.reset}`);
    return;
  }

  const result = await post('/api/admin/stale', {
    cids,
    author,
    reason: 'bulk cleanup of stale-prone context',
  });

  console.log(`\n${c.green}Marked stale:${c.reset} ${result.updated}`);
}

async function cmdPromoteCandidates(args: string[]) {
  const apply = args.includes('--apply');
  const authorFlag = args.find(arg => arg.startsWith('--author='));
  const author = authorFlag ? authorFlag.split('=')[1] : (process.env.SCL_AUTHOR || process.env.USER || 'unknown');
  let scope: string | undefined;
  let limit = 25;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--scope' && args[i + 1]) scope = args[++i];
    else if (args[i] === '--limit' && args[i + 1]) limit = parseInt(args[++i], 10);
  }

  const params = new URLSearchParams();
  params.set('limit', String(limit));
  params.set('policies', 'promotable');
  params.set('actions', 'promote');
  if (scope) params.set('scope', scope);

  const report = await get(`/api/review-queue?${params}`);
  const items = report.items || [];
  const cids = items.map((item: any) => item.node.cid);

  if (cids.length === 0) {
    console.log(`\n${c.green}No promotable candidates found.${c.reset}`);
    return;
  }

  console.log(`\n${c.bold}Promotable Candidates${c.reset}\n`);
  console.log(`  Candidates: ${c.yellow}${cids.length}${c.reset}`);
  for (const item of items) {
    console.log(`  ${item.node.cid}  ${item.node.summary}`);
    console.log(`    ${c.dim}${item.policy_rationale}${c.reset}`);
  }

  if (!apply) {
    console.log(`\n${c.dim}Dry run only. Re-run with --apply to promote these entries.${c.reset}`);
    return;
  }

  const result = await post('/api/admin/promote', {
    cids,
    author,
    reason: 'bulk promote of promotable context',
  });

  console.log(`\n${c.green}Promoted:${c.reset} ${result.updated}`);
}

async function cmdResummarizeArtifacts(args: string[]) {
  const apply = args.includes('--apply');
  let source = 'git_commit';
  let limit = 100;
  const includeStale = args.includes('--include-stale');

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--source' && args[i + 1]) source = args[++i];
    else if (args[i] === '--limit' && args[i + 1]) limit = parseInt(args[++i], 10);
  }

  const result = await post('/api/admin/resummarize', {
    source,
    limit,
    include_stale: includeStale,
    apply,
  });

  console.log(`\n${c.bold}Resummarize Preview${c.reset}\n`);
  console.log(`  Source:   ${source}`);
  console.log(`  Scanned:  ${result.scanned}`);
  console.log(`  Changed:  ${result.changed}`);
  console.log(`  Updated:  ${result.updated}`);

  const entries = result.entries || [];
  if (entries.length > 0) {
    console.log(`\n${c.bold}Summary Changes${c.reset}`);
    for (const entry of entries.slice(0, 20)) {
      console.log(`  ${entry.cid}`);
      console.log(`    old: ${entry.old_summary}`);
      console.log(`    new: ${entry.new_summary}`);
    }
  }

  if (!apply) {
    console.log(`\n${c.dim}Dry run only. Re-run with --apply to persist these summaries.${c.reset}`);
  }
}

async function cmdReviewQueue(args: string[]) {
  let limit = 25;
  const includeStale = args.includes('--include-stale');
  let scope: string | undefined;
  let sources: string | undefined;
  let excludeSources: string | undefined;
  let since: string | undefined;
  const pilotMode = args.includes('--pilot-mode');
  let policies: string | undefined;
  let actions: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--limit' && args[i + 1]) limit = parseInt(args[++i], 10);
    else if (args[i] === '--scope' && args[i + 1]) scope = args[++i];
    else if (args[i] === '--sources' && args[i + 1]) sources = args[++i];
    else if (args[i] === '--exclude-sources' && args[i + 1]) excludeSources = args[++i];
    else if (args[i] === '--since' && args[i + 1]) since = args[++i];
    else if (args[i] === '--policies' && args[i + 1]) policies = args[++i];
    else if (args[i] === '--actions' && args[i + 1]) actions = args[++i];
  }

  const params = new URLSearchParams();
  params.set('limit', String(limit));
  if (includeStale) params.set('include_stale', 'true');
  if (scope) params.set('scope', scope);
  if (sources) params.set('sources', sources);
  if (excludeSources) params.set('exclude_sources', excludeSources);
  if (since) params.set('since', since);
  if (pilotMode) params.set('pilot_mode', 'true');
  if (policies) params.set('policies', policies);
  if (actions) params.set('actions', actions);

  const report = await get(`/api/review-queue?${params}`);
  const items = report.items || [];

  console.log(`\n${c.bold}Review Queue${c.reset}\n`);
  console.log(`  Scanned: ${report.scanned}`);
  console.log(`  Items:   ${items.length}`);

  if (items.length === 0) {
    console.log(`\n${c.green}No review items right now.${c.reset}`);
    return;
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    console.log(`\n${c.bold}${String(i + 1).padStart(2)}.${c.reset} ${formatNode(item.node).trimEnd()}`);
    console.log(`     ${c.dim}priority: ${item.priority} | severity: ${item.severity} | action: ${item.recommended_action} | policy: ${item.curation_policy} | trust: ${item.node.trust} | source: ${item.node.source}${c.reset}`);
    if (item.policy_rationale) {
      console.log(`     ${c.dim}why policy: ${item.policy_rationale}${c.reset}`);
    }
    if (item.action_rationale) {
      console.log(`     ${c.dim}why action: ${item.action_rationale}${c.reset}`);
    }
    if (item.reasons && item.reasons.length > 0) {
      console.log(`     ${c.dim}reasons: ${item.reasons.join('; ')}${c.reset}`);
    }
  }
}

async function cmdReviewAction(args: string[]) {
  const target = args[0];
  const action = args[1];
  if (!target || !action) {
    console.log(`Usage: ctx review <cid> <promote|stale|supersede|demote|expire> [--reason text] [--author X] [--superseded-by CID]`);
    return;
  }

  let author = process.env.SCL_AUTHOR || process.env.USER || 'unknown';
  let reason: string | undefined;
  let supersededBy: string | undefined;

  for (let i = 2; i < args.length; i++) {
    if (args[i] === '--author' && args[i + 1]) author = args[++i];
    else if (args[i] === '--superseded-by' && args[i + 1]) supersededBy = args[++i];
    else if (args[i] === '--reason' && args[i + 1]) {
      const parts: string[] = [];
      i++;
      while (i < args.length && !args[i].startsWith('--')) {
        parts.push(args[i]);
        i++;
      }
      i--;
      reason = parts.join(' ');
    }
  }

  const result = await post('/api/review-queue/action', {
    target,
    action,
    author,
    reason,
    superseded_by: supersededBy,
  });

  if (!result.ok) {
    console.log(`${c.red}Failed:${c.reset} ${result.message}`);
    return;
  }

  console.log(`${c.green}Updated:${c.reset} ${target}`);
  console.log(`  ${c.dim}${result.message}${c.reset}`);
}

// --- Main ---
function usage() {
  console.log(`
${c.bold}ctx${c.reset} — Shared Context Layer CLI

${c.bold}Usage:${c.reset}
  ctx query <text> [--scope tag] [--limit N]   Search context semantically
                                               Add --mode durable to hide raw commit artifacts by default
  ctx status [scope...]                         Active work + recent decisions
  ctx conflicts [scope...]                      Unresolved contradictions
  ctx log [--limit N] [--scope tag] [--kind K]  Recent entries chronologically
  ctx namespaces [list|add|rm]                  List or manage namespaces
  ctx governance-summary                        Show namespace and access-level distribution
  ctx governance-audit                          Show policy gaps and access-governance issues
  ctx retention-summary                         Show expiry and old-stale retention signals
  ctx audit-report [--days N]                   Show recent audit activity by operation and engineer
  ctx aliases [add|rm|list]                     Manage scope aliases
  ctx signals [--limit N] [--scope tag]         Voting signal analysis
  ctx observe <note>                            Record a human observation
  ctx pilot-observation <category> <note>       Record a structured pilot observation
  ctx ingest-artifact <path> [--author X] [--scope tag1,tag2] [--kind K] [--tier T] [--namespace N] [--access LEVEL] [--dry-run]
                                               Ingest a spec, roadmap, ADR, or plan as an artifact_file record
  ctx ingest-pr-description <path> [--author X] [--scope tag1,tag2] [--kind K] [--tier T] [--namespace N] [--access LEVEL] [--dry-run]
                                               Ingest a PR description or change-intent document as pr_description
  ctx ingest-review-thread <path> [--author X] [--scope tag1,tag2] [--kind K] [--tier T] [--namespace N] [--access LEVEL] [--dry-run]
                                               Ingest a review-thread summary or export as pr_review
  ctx scan-artifacts [--root DIR] [--limit N]   Discover likely artifact files in a repo
  ctx ingest-artifacts [--root DIR] [--limit N] [--author X] [--apply]
                                               Preview or bulk-ingest repo artifact files
  ctx session-summary <path> [--author X] [--scope tag1,tag2] [--kind K] [--tier T] [--namespace N] [--access LEVEL] [--record]
                                               Preview or record a reviewed session-end summary as agent_session
  ctx watch-artifacts [--root DIR] [--limit N] [--interval S] [--author X] [--apply]
                                               Watch likely artifact files and preview or ingest changes
  ctx doctor                                    Run health and telemetry checks
  ctx pilot-report                              Show pilot-oriented health and curation summary
  ctx pilot-checklist                           Show operator checks for the current pilot state
  ctx pilot-history [--limit N]                 Show recent pilot evidence and weekly reports
  ctx pilot-metrics                             Show pilot evidence totals and recent activity metrics
  ctx pilot-trends                              Show short-window pilot activity and backlog trends
  ctx team-pilot-summary                        Show concise overall status for the current team pilot
  ctx pilot-hotspots                            Show where pilot noise and review pressure are concentrated
  ctx pilot-cleanup-candidates                  Show concrete active entries driving cleanup pressure
  ctx pilot-operator-digest                     Show a compact operator view combining status, hotspots, and cleanup candidates
  ctx pilot-signals                             Show structured pilot signal counts and recent observations
  ctx pilot-retrospective [--scope tag] [--author X] [--record]
                                               Generate an end-of-pilot retrospective and optionally record it into SCL
  ctx pilot-weekly-report [--week W] [--scope tag] [--author X] [--record]
                                                Generate a weekly pilot report and optionally record it into SCL
  ctx hygiene                                   Show data hygiene and likely test-data signals
  ctx cleanup-test-data [--apply] [--author=X]  Preview or stale likely test/demo entries
  ctx cleanup-stale-prone [--apply] [--author=X]
                                                Preview or stale active entries classified as stale-prone
  ctx promote-candidates [--scope tag1,tag2] [--limit N] [--apply] [--author=X]
                                                Preview or promote entries classified as promotable
  ctx resummarize-artifacts [--apply] [--source git_commit] [--limit N] [--include-stale]
                                                Preview or update normalized summaries for stored artifacts
  ctx review-queue [--limit N] [--include-stale] [--scope tag1,tag2] [--sources a,b] [--exclude-sources a,b] [--since ISO_DATE] [--pilot-mode] [--policies a,b] [--actions a,b]
                                                Show low-confidence or artifact-heavy entries needing review
  ctx review <cid> <action> [--reason text] [--author X] [--superseded-by CID]
                                                Apply a curation action to one review item

${c.bold}Environment:${c.reset}
  SCL_URL   Server URL (default: http://127.0.0.1:3100)
`);
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const rest = args.slice(1);

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    usage();
    return;
  }

  try {
    switch (cmd) {
      case 'query': case 'q': case 'search':
        await cmdQuery(rest);
        break;
      case 'status': case 's':
        await cmdStatus(rest);
        break;
      case 'conflicts': case 'c':
        await cmdConflicts(rest);
        break;
      case 'log': case 'l':
        await cmdLog(rest);
        break;
      case 'namespaces':
        await cmdNamespacesManage(rest);
        break;
      case 'governance-summary':
        await cmdGovernanceSummary();
        break;
      case 'governance-audit':
        await cmdGovernanceAudit();
        break;
      case 'retention-summary':
        await cmdRetentionSummary();
        break;
      case 'audit-report':
        await cmdAuditReport(rest);
        break;
      case 'aliases': case 'alias': case 'a':
        await cmdAliases(rest);
        break;
      case 'signals': case 'sig':
        await cmdSignals(rest);
        break;
      case 'observe': case 'o': case 'note':
        await cmdObserve(rest);
        break;
      case 'pilot-observation':
        await cmdPilotObservation(rest);
        break;
      case 'ingest-artifact':
        await cmdIngestArtifact(rest);
        break;
      case 'ingest-pr-description':
        await cmdIngestPrDescription(rest);
        break;
      case 'ingest-review-thread':
        await cmdIngestReviewThread(rest);
        break;
      case 'scan-artifacts':
        await cmdScanArtifacts(rest);
        break;
      case 'ingest-artifacts':
        await cmdIngestArtifacts(rest);
        break;
      case 'session-summary':
        await cmdSessionSummary(rest);
        break;
      case 'watch-artifacts':
        await cmdWatchArtifacts(rest);
        break;
      case 'doctor':
        await cmdDoctor();
        break;
      case 'pilot-report':
        await cmdPilotReport();
        break;
      case 'pilot-checklist':
        await cmdPilotChecklist();
        break;
      case 'pilot-history':
        await cmdPilotHistory(rest);
        break;
      case 'pilot-metrics':
        await cmdPilotMetrics();
        break;
      case 'pilot-trends':
        await cmdPilotTrends();
        break;
      case 'team-pilot-summary':
        await cmdTeamPilotSummary();
        break;
      case 'pilot-hotspots':
        await cmdPilotHotspots();
        break;
      case 'pilot-cleanup-candidates':
        await cmdPilotCleanupCandidates();
        break;
      case 'pilot-operator-digest':
        await cmdPilotOperatorDigest();
        break;
      case 'pilot-signals':
        await cmdPilotSignals();
        break;
      case 'pilot-retrospective':
        await cmdPilotRetrospective(rest);
        break;
      case 'pilot-weekly-report':
        await cmdPilotWeeklyReport(rest);
        break;
      case 'hygiene':
        await cmdHygiene();
        break;
      case 'cleanup-test-data':
        await cmdCleanupTestData(rest);
        break;
      case 'cleanup-stale-prone':
        await cmdCleanupStaleProne(rest);
        break;
      case 'promote-candidates':
        await cmdPromoteCandidates(rest);
        break;
      case 'resummarize-artifacts':
        await cmdResummarizeArtifacts(rest);
        break;
      case 'review-queue':
        await cmdReviewQueue(rest);
        break;
      case 'review':
        await cmdReviewAction(rest);
        break;
      default:
        console.error(`${c.red}Unknown command: ${cmd}${c.reset}`);
        usage();
        process.exit(1);
    }
  } catch (err) {
    const msg = (err as Error).message;
    if (msg.includes('ECONNREFUSED') || msg.includes('fetch failed')) {
      console.error(`${c.red}Cannot connect to SCL server at ${BASE_URL}${c.reset}`);
      console.error(`${c.dim}Is it running? Start with: cd shared-context-layer && npm run dev${c.reset}`);
    } else {
      console.error(`${c.red}Error: ${msg}${c.reset}`);
    }
    process.exit(1);
  }
}

main();
