#!/usr/bin/env node
// ctx — CLI for browsing Shared Context Layer outside agent sessions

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

// --- Commands ---

async function cmdQuery(args: string[]) {
  const query = args.join(' ');
  if (!query) {
    console.log(`Usage: ctx query <search text> [--scope tag1,tag2] [--limit N]`);
    return;
  }

  // Parse flags
  const opts: any = { query };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--scope' && args[i + 1]) {
      opts.scope = args[++i].split(',');
      opts.query = opts.query.replace(`--scope ${args[i]}`, '').trim();
    }
    if (args[i] === '--limit' && args[i + 1]) {
      opts.limit = parseInt(args[++i], 10);
      opts.query = opts.query.replace(`--limit ${args[i]}`, '').trim();
    }
  }
  // Clean up flags from query
  opts.query = opts.query.replace(/--scope\s+\S+/g, '').replace(/--limit\s+\S+/g, '').trim();

  const data = await post('/api/query', opts);
  if (!data.results || data.results.length === 0) {
    console.log(`${c.dim}No results found.${c.reset}`);
    return;
  }

  console.log(`\n${c.bold}Found ${data.results.length} result(s):${c.reset}\n`);
  for (let i = 0; i < data.results.length; i++) {
    console.log(formatNode(data.results[i], i));
  }
}

async function cmdStatus(args: string[]) {
  const scope = args.length > 0 ? `?scope=${args.join(',')}` : '';
  const data = await get(`/api/status${scope}`);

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
  let kind: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--limit' && args[i + 1]) limit = parseInt(args[++i], 10);
    else if (args[i] === '--scope' && args[i + 1]) scope = args[++i];
    else if (args[i] === '--kind' && args[i + 1]) kind = args[++i];
  }

  const params = new URLSearchParams();
  params.set('limit', String(limit));
  if (scope) params.set('scope', scope);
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
    scope: ['observations'],
    author: 'jason',
    source: 'manual',
  });

  console.log(`${c.green}Recorded${c.reset} ${c.dim}(${result.cid})${c.reset}`);
}

// --- Main ---
function usage() {
  console.log(`
${c.bold}ctx${c.reset} — Shared Context Layer CLI

${c.bold}Usage:${c.reset}
  ctx query <text> [--scope tag] [--limit N]   Search context semantically
  ctx status [scope...]                         Active work + recent decisions
  ctx conflicts [scope...]                      Unresolved contradictions
  ctx log [--limit N] [--scope tag] [--kind K]  Recent entries chronologically
  ctx aliases [add|rm|list]                     Manage scope aliases
  ctx signals [--limit N] [--scope tag]         Voting signal analysis
  ctx observe <note>                            Record a human observation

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
      case 'aliases': case 'alias': case 'a':
        await cmdAliases(rest);
        break;
      case 'signals': case 'sig':
        await cmdSignals(rest);
        break;
      case 'observe': case 'o': case 'note':
        await cmdObserve(rest);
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
