// SurrealDB schema definition for the Shared Context Layer
// Maps to SPEC-v1.md ContextNode schema

export const SCHEMA = `

-- Namespace and database
DEFINE NAMESPACE IF NOT EXISTS scl;
USE NS scl;
DEFINE DATABASE IF NOT EXISTS context;
USE DB context;

-- ContextNode table
DEFINE TABLE IF NOT EXISTS context_node SCHEMAFULL;

-- Identity
DEFINE FIELD IF NOT EXISTS cid ON context_node TYPE string;
DEFINE INDEX IF NOT EXISTS idx_cid ON context_node FIELDS cid UNIQUE;

-- Content
DEFINE FIELD IF NOT EXISTS content ON context_node TYPE string;
DEFINE FIELD IF NOT EXISTS summary ON context_node TYPE string;
DEFINE FIELD IF NOT EXISTS embedding ON context_node TYPE array<float>;

-- Classification
DEFINE FIELD IF NOT EXISTS tier ON context_node TYPE string
  ASSERT $value IN ['L0', 'L1', 'L2', 'L3'];
DEFINE FIELD IF NOT EXISTS trust ON context_node TYPE string
  ASSERT $value IN ['authoritative', 'consensus', 'individual', 'tentative', 'stale'];
DEFINE FIELD IF NOT EXISTS kind ON context_node TYPE string
  ASSERT $value IN ['architecture', 'decision', 'convention', 'active_work', 'insight', 'gotcha', 'procedure'];

-- Provenance
DEFINE FIELD IF NOT EXISTS author ON context_node TYPE string;
DEFINE FIELD IF NOT EXISTS source ON context_node TYPE string
  ASSERT $value IN ['agent_session', 'git_commit', 'pr_description', 'pr_review', 'manual', 'artifact_file'];
DEFINE FIELD IF NOT EXISTS occurred_at ON context_node TYPE datetime;
DEFINE FIELD IF NOT EXISTS ingested_at ON context_node TYPE datetime;

-- Metadata
DEFINE FIELD IF NOT EXISTS scope ON context_node TYPE array<string>;
DEFINE FIELD IF NOT EXISTS namespace ON context_node TYPE string DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS expiry ON context_node TYPE option<datetime>;
DEFINE FIELD IF NOT EXISTS access_level ON context_node TYPE string
  DEFAULT 'internal'
  ASSERT $value IN ['public', 'internal', 'confidential', 'restricted'];

-- Procedure metadata (optional; used when kind = 'procedure')
DEFINE FIELD IF NOT EXISTS when_to_use ON context_node TYPE option<string>;
DEFINE FIELD IF NOT EXISTS steps ON context_node TYPE option<string>;
DEFINE FIELD IF NOT EXISTS failure_modes ON context_node TYPE option<string>;
DEFINE FIELD IF NOT EXISTS evidence_cids ON context_node TYPE array<string> DEFAULT [];
DEFINE FIELD IF NOT EXISTS success_count ON context_node TYPE int DEFAULT 0;
DEFINE FIELD IF NOT EXISTS fail_count ON context_node TYPE int DEFAULT 0;

-- Indexes for common queries
DEFINE INDEX IF NOT EXISTS idx_tier ON context_node FIELDS tier;
DEFINE INDEX IF NOT EXISTS idx_trust ON context_node FIELDS trust;
DEFINE INDEX IF NOT EXISTS idx_kind ON context_node FIELDS kind;
DEFINE INDEX IF NOT EXISTS idx_scope ON context_node FIELDS scope;
DEFINE INDEX IF NOT EXISTS idx_namespace ON context_node FIELDS namespace;
DEFINE INDEX IF NOT EXISTS idx_occurred ON context_node FIELDS occurred_at;

-- DAG relationship edges
DEFINE TABLE IF NOT EXISTS parent_of SCHEMAFULL TYPE RELATION FROM context_node TO context_node;
DEFINE TABLE IF NOT EXISTS supersedes SCHEMAFULL TYPE RELATION FROM context_node TO context_node;
DEFINE TABLE IF NOT EXISTS related_to SCHEMAFULL TYPE RELATION FROM context_node TO context_node;
DEFINE TABLE IF NOT EXISTS caused_by SCHEMAFULL TYPE RELATION FROM context_node TO context_node;
DEFINE TABLE IF NOT EXISTS conflicts_with SCHEMAFULL TYPE RELATION FROM context_node TO context_node;
DEFINE FIELD IF NOT EXISTS similarity ON conflicts_with TYPE option<float>;
DEFINE FIELD IF NOT EXISTS is_duplicate ON conflicts_with TYPE option<bool>;
DEFINE FIELD IF NOT EXISTS detected_at ON conflicts_with TYPE option<datetime>;

-- Scope aliases (learned + seeded)
DEFINE TABLE IF NOT EXISTS scope_alias SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS alias ON scope_alias TYPE string;
DEFINE FIELD IF NOT EXISTS canonical ON scope_alias TYPE string;
DEFINE FIELD IF NOT EXISTS source ON scope_alias TYPE string
  ASSERT $value IN ['seed', 'manual', 'learned'];
DEFINE FIELD IF NOT EXISTS confidence ON scope_alias TYPE float DEFAULT 1.0;
DEFINE FIELD IF NOT EXISTS usage_count ON scope_alias TYPE int DEFAULT 0;
DEFINE FIELD IF NOT EXISTS created_at ON scope_alias TYPE datetime;
DEFINE INDEX IF NOT EXISTS idx_alias ON scope_alias FIELDS alias UNIQUE;
DEFINE INDEX IF NOT EXISTS idx_canonical ON scope_alias FIELDS canonical;

-- Namespace registry
DEFINE TABLE IF NOT EXISTS namespace_registry SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS namespace ON namespace_registry TYPE string;
DEFINE FIELD IF NOT EXISTS description ON namespace_registry TYPE option<string>;
DEFINE FIELD IF NOT EXISTS owner ON namespace_registry TYPE option<string>;
DEFINE FIELD IF NOT EXISTS default_access ON namespace_registry TYPE option<string>
  ASSERT $value = NONE OR $value IN ['public', 'internal', 'confidential', 'restricted'];
DEFINE FIELD IF NOT EXISTS max_access ON namespace_registry TYPE option<string>
  ASSERT $value = NONE OR $value IN ['public', 'internal', 'confidential', 'restricted'];
DEFINE FIELD IF NOT EXISTS created_at ON namespace_registry TYPE datetime;
DEFINE INDEX IF NOT EXISTS idx_namespace_registry ON namespace_registry FIELDS namespace UNIQUE;

-- Scope co-occurrence tracking (for alias learning)
DEFINE TABLE IF NOT EXISTS scope_cooccurrence SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS scope_a ON scope_cooccurrence TYPE string;
DEFINE FIELD IF NOT EXISTS scope_b ON scope_cooccurrence TYPE string;
DEFINE FIELD IF NOT EXISTS count ON scope_cooccurrence TYPE int DEFAULT 1;
DEFINE FIELD IF NOT EXISTS last_seen ON scope_cooccurrence TYPE datetime;
DEFINE INDEX IF NOT EXISTS idx_cooccur_pair ON scope_cooccurrence FIELDS scope_a, scope_b UNIQUE;

-- Context view tracking (for voting signal analysis)
-- Records which context nodes were served to which sessions.
-- An "implicit endorsement" = node was viewed but not superseded/staled.
DEFINE TABLE IF NOT EXISTS context_view SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS node_cid ON context_view TYPE string;
DEFINE FIELD IF NOT EXISTS agent ON context_view TYPE string;
DEFINE FIELD IF NOT EXISTS session_id ON context_view TYPE string;
DEFINE FIELD IF NOT EXISTS viewed_at ON context_view TYPE datetime;
DEFINE FIELD IF NOT EXISTS action_taken ON context_view TYPE option<string>;
DEFINE INDEX IF NOT EXISTS idx_view_node ON context_view FIELDS node_cid;
DEFINE INDEX IF NOT EXISTS idx_view_agent ON context_view FIELDS agent;
DEFINE INDEX IF NOT EXISTS idx_view_session ON context_view FIELDS session_id;

-- Audit log table
DEFINE TABLE IF NOT EXISTS audit_log SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS timestamp ON audit_log TYPE datetime;
DEFINE FIELD IF NOT EXISTS operation ON audit_log TYPE string;
DEFINE FIELD IF NOT EXISTS agent_id ON audit_log TYPE string;
DEFINE FIELD IF NOT EXISTS engineer ON audit_log TYPE string;
DEFINE FIELD IF NOT EXISTS query ON audit_log TYPE option<string>;
DEFINE FIELD IF NOT EXISTS results_count ON audit_log TYPE option<int>;
DEFINE FIELD IF NOT EXISTS scopes_accessed ON audit_log TYPE option<array<string>>;
DEFINE FIELD IF NOT EXISTS response_time_ms ON audit_log TYPE option<int>;
DEFINE INDEX IF NOT EXISTS idx_audit_ts ON audit_log FIELDS timestamp;
DEFINE INDEX IF NOT EXISTS idx_audit_engineer ON audit_log FIELDS engineer;

`;

export const SCHEMA_UPDATES = [
  `DEFINE FIELD OVERWRITE tier ON context_node TYPE string
    ASSERT $value IN ['L0', 'L1', 'L2', 'L3']`,
  `DEFINE FIELD OVERWRITE trust ON context_node TYPE string
    ASSERT $value IN ['authoritative', 'consensus', 'individual', 'tentative', 'stale']`,
  `DEFINE FIELD OVERWRITE kind ON context_node TYPE string
    ASSERT $value IN ['architecture', 'decision', 'convention', 'active_work', 'insight', 'gotcha', 'procedure']`,
  `DEFINE FIELD OVERWRITE source ON context_node TYPE string
    ASSERT $value IN ['agent_session', 'git_commit', 'pr_description', 'pr_review', 'manual', 'artifact_file']`,
  `DEFINE FIELD OVERWRITE access_level ON context_node TYPE string
    DEFAULT 'internal'
    ASSERT $value IN ['public', 'internal', 'confidential', 'restricted']`,
  `DEFINE FIELD OVERWRITE namespace ON context_node TYPE string
    DEFAULT 'default'`,
  // Procedure metadata migration (IF NOT EXISTS for existing DBs)
  `DEFINE FIELD IF NOT EXISTS when_to_use ON context_node TYPE option<string>`,
  `DEFINE FIELD IF NOT EXISTS steps ON context_node TYPE option<string>`,
  `DEFINE FIELD IF NOT EXISTS failure_modes ON context_node TYPE option<string>`,
  `DEFINE FIELD IF NOT EXISTS evidence_cids ON context_node TYPE array<string> DEFAULT []`,
  `DEFINE FIELD IF NOT EXISTS success_count ON context_node TYPE int DEFAULT 0`,
  `DEFINE FIELD IF NOT EXISTS fail_count ON context_node TYPE int DEFAULT 0`,
];
