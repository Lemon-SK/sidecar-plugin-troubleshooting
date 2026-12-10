# Sidecar plugin — "Troubleshooting" (`plugin.troubleshooting`)

A standalone **SDK 1.1 runtime plugin**: no app rebuild, no restart, no registry entry. Install the folder and Sidecar
bundles both halves itself.

It gives you personal troubleshooting workspaces: one workspace per problem, with the problem, the environment, a
resolution, a status (`active` / `resolved` / `archived`) and a **timestamped investigation log** of everything you tried —
each entry tagged with an outcome (`note`, `trying`, `worked`, `partial`, `failed`).

| File | Purpose |
| --- | --- |
| `sidecar.plugin.json` | The declarative manifest: id, version, `sidecarCompat`, `permissions`, `storage`, `pages`, `apiRoutes` and the declarative `extensions` (`nav`, `dashboardWidgets`). |
| `index.tsx` | The CLIENT half, bundled to `dist/client.mjs` at install time: the full-screen page (`troubleshooting-home`) and the dashboard widget (`troubleshooting-summary`). Imports **only `react`** — icons are inline SVG. |
| `server.ts` | The SERVER half, bundled to `dist/server.mjs`: the eight `apiRoutes` handlers plus the `troubleshooting-context` AI context provider. Imports **only `zod`**. |
| `migrations/0001_init.sql` | The plugin's schema, applied by the host inside the plugin's own private schema (`plg_troubleshooting_<hash>`) — unqualified names only. |

## Install

1. Sign in as an administrator and open **Settings → Modules**.
2. **Install Plugin → Local folder**, pointing at this directory. The manifest `id` identifies the plugin; the folder name
   does not have to match it.
3. Both halves are compiled (`index.tsx` → `dist/client.mjs`, `server.ts` → `dist/server.mjs`), `migrations/*.sql` is
   validated, and the plugin is seeded **disabled**. Nothing executes at install time.
4. Enable it in the plugin's lifecycle card. The tables are created by `0001_init.sql` the first time the plugin's database
   is opened.
5. Open **Troubleshooting** in the navigation, or go straight to `/p/plugin.troubleshooting`.

## Permissions and privacy

`permissions: ["read", "write_personal"]`. The manifest is review metadata (it is not a sandbox); the real gates are:

- every `apiRoutes` entry declares `requiresPermission` — `read` for the two GETs, `write_personal` for every write;
- every workspace and entry query is filtered by `ctx.actor.userId`, which is established by the host from the session
  cookie, never from request input;
- a workspace owned by somebody else answers exactly like a missing one — `404 not_found`, never `403`;
- an entry can only be read, added or deleted **after** the workspace ownership check, inside the same transaction.

## HTTP API — `/api/p/plugin.troubleshooting/...`

| Route | Method | Permission | Purpose |
| --- | --- | --- | --- |
| `workspaces?status=active\|resolved\|archived\|all` | GET | `read` | The caller's workspaces, newest first (`filter` echoes what was applied). |
| `workspaces` | POST | `write_personal` | `{ title, issue?, environment?, resolution? }` → `201 { item }`. |
| `workspaces/:id` | GET | `read` | `{ item, entries }` — entries in chronological order. |
| `workspaces/:id` | PATCH | `write_personal` | Any of `title`, `issue`, `environment`, `resolution`, `status`. A status change also logs a `status_change` entry and maintains `resolved_at`. |
| `workspaces/:id` | DELETE | `write_personal` | Deletes the workspace; its entries cascade. |
| `workspaces/:id/entries` | POST | `write_personal` | `{ content, outcome? }` → `201 { item }`; touches the workspace `updated_at`. |
| `workspaces/:id/entries/:entryId` | DELETE | `write_personal` | Deletes one entry of an owned workspace. |
| `import-legacy` | POST | `write_personal` | One-time copy of the host's personal troubleshooting module → `{ importedWorkspaces, importedEntries }`. |

Failures answer a fixed `{ error: '<code>' }` (`invalid_request`, `not_found`, `unavailable`, `legacy_unavailable`,
`unauthenticated`) — never driver text, SQL or row dumps.

## Importing legacy data

`import-legacy` calls `ctx.host.legacy.readTroubleshooting()`, which the host has already scoped to `ctx.actor.userId`
(read-only: it never modifies the host's own tables). The export is normalised and written in batches:

- ids are kept, so the operation is **idempotent** (`ON CONFLICT (id) DO NOTHING`) and never overwrites a row you edited;
- the status allowlist is `active | resolved | archived`, the outcome allowlist is
  `note | trying | worked | partial | failed` — anything else falls back to `active` / `note`;
- entries whose workspace was not imported (or whose content is empty) are skipped, and the entry insert joins on
  `user_id` so a row can never be attached to another user's workspace;
- bounded to 1000 workspaces and 10000 entries, in batches of 100 rows per statement.

Run it more than once — the second run imports nothing and says so.

## AI context

`server.ts` exports `aiContextProviders` with `troubleshooting-context` (declared in
`extensionPoints.aiContextProviders`). It returns a bounded projection — the count and up to 15 active workspaces (id,
title, issue, environment, updated) — for the host-established actor only, and degrades to `{ available: false, reason }`
on any failure. A disabled plugin executes zero provider code.

## Data model (plugin's own schema)

```sql
troubleshooting_workspaces (id text pk, user_id text, title, issue, environment, resolution,
                            status, created_at, updated_at, resolved_at)
troubleshooting_entries    (id text pk, workspace_id → workspaces(id) on delete cascade,
                            kind, outcome, content, created_at, updated_at)
```

Indexes: `(user_id, updated_at DESC)` and `(workspace_id, created_at)`. Storage uses `ctx.db.query` with unqualified
table names, one statement per call, wrapped in `ctx.db.transaction` where several statements must agree.

## Change it

Edit the files in place and reinstall the folder; open pages pick up the new `bundleHash`. Bump `version` when behaviour
changes, and add a new migration (`0002_....sql`) instead of editing an applied one — the host refuses a changed applied
migration.

## Remove it

**Remove from disk** disables the plugin and deletes its folder, keeping its data by default. Check the delete-data option
and type `plugin.troubleshooting` (or `Troubleshooting`) to also drop the plugin's schema, records and migration ledger —
the server refuses any other answer. That is irreversible.

## Honest limits

- A plugin is trusted code: the server half runs in the Sidecar process with the application's own database role.
  `permissions` is review metadata, not a sandbox.
- The client bundle shares the host's React instance and may import only `react` and its own relative files.
- The UI uses the host's shared `app-*` class names; nothing here ships its own stylesheet.
