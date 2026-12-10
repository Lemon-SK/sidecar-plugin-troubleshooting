-- Troubleshooting plugin schema. Applied by the host INSIDE this plugin's private schema
-- (`plg_troubleshooting_<hash>`), so every name here is UNQUALIFIED: no `public.`, no `CREATE EXTENSION`,
-- no reference to Sidecar's own tables.
CREATE TABLE IF NOT EXISTS troubleshooting_workspaces (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    issue TEXT NOT NULL DEFAULT '',
    environment TEXT NOT NULL DEFAULT '',
    resolution TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS troubleshooting_entries (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES troubleshooting_workspaces(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'note',
    outcome TEXT NOT NULL DEFAULT 'note',
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS troubleshooting_workspaces_user_updated_idx
    ON troubleshooting_workspaces (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS troubleshooting_entries_workspace_created_idx
    ON troubleshooting_entries (workspace_id, created_at);
