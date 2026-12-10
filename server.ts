/**
 * "Troubleshooting" — SERVER HALF (`server.ts`) of a standalone SDK 1.1 runtime plugin.
 *
 * Bundled to `dist/server.mjs` at install time and imported ONLY by the host's runtime server loader, and only while the
 * plugin is enabled. The import rules of the runtime server bundler are strict on purpose: this file may import ONLY
 * `zod` (no `node:*`, no app modules, no npm packages, no dynamic `import()`, no `require`).
 *
 * What the host provides (SDK 1.1 runtime server contract):
 *  - `ctx.db.query(text, params)` — parameterized SQL against THIS plugin's private schema. The host sets `search_path` to
 *    `plg_troubleshooting_<hash>` inside a transaction that holds the plugin's lifecycle row, so migrations and every query
 *    below use UNQUALIFIED table names (`troubleshooting_workspaces`, never `public.*`), and one statement per call.
 *  - `ctx.db.transaction(work)` — several statements, all or nothing.
 *  - `ctx.actor` (`{ userId, securityLevel, displayName }`, established by the host — NEVER by request input).
 *  - `ctx.params` / `ctx.query` / `ctx.body` / `ctx.method` / `ctx.path`, and `ctx.host` (read-only host data, incl.
 *    `host.legacy.readTroubleshooting()` for the one-time import of the host's personal troubleshooting module).
 *
 * PRIVACY MODEL: every workspace and every entry read/write below is filtered by `ctx.actor.userId`. A workspace that
 * belongs to another user is indistinguishable from a missing one (`404 not_found`), and an entry can only be added to or
 * removed from a workspace the actor owns — the ownership check runs BEFORE the entry statement.
 *
 * Failures always answer a fixed `{ error: '<code>' }`: no SQL text, no driver message, no row dump, no secrets.
 */
import { z } from 'zod';

/* -------------------------------------------------------------------------- */
/* Host-provided context (documented shape, narrowed defensively)             */
/* -------------------------------------------------------------------------- */

type SqlExecutor = {
    query<Row extends Record<string, unknown> = Record<string, unknown>>(
        text: string,
        params?: readonly unknown[],
    ): Promise<Row[]>;
};

type SqlDatabase = SqlExecutor & {
    transaction?: <T>(work: (tx: SqlExecutor) => Promise<T>) => Promise<T>;
};

/** The host-established actor: `{ userId, securityLevel, displayName }`. */
type Actor = { userId?: string; id?: string; displayName?: string; securityLevel?: string } | null | undefined;

type PluginHost = {
    /** Read-only legacy export of the host's personal troubleshooting module, scoped to the signed-in user. */
    legacy?: { readTroubleshooting?: () => Promise<unknown> };
};

type RouteContext = {
    readonly pluginId?: string;
    readonly method?: string;
    readonly path?: string;
    readonly params?: Record<string, string | undefined>;
    readonly query?: Record<string, string | undefined>;
    readonly body?: unknown;
    readonly actor?: Actor;
    readonly db?: SqlDatabase;
    readonly host?: PluginHost;
};

/** A handler answers plain JSON (200) or `{ status, body }`. */
const ok = (body: unknown, status = 200) => ({ status, body });
const fail = (status: number, code: string) => ({ status, body: { error: code } });

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** `ctx` is typed `unknown` by the host, so every field is narrowed instead of assumed. */
const asContext = (value: unknown): RouteContext => (isRecord(value) ? (value as RouteContext) : {});

/** The acting user as the host established it — never from request input. `null` means: unauthenticated, refuse. */
const actorUserId = (actor: Actor): string | null => {
    const id = actor?.userId ?? actor?.id;
    return typeof id === 'string' && id.length > 0 && id.length <= 128 ? id : null;
};

/** Ids are opaque TEXT here (the host's legacy export uses UUIDs, new rows use `gen_random_uuid()::text`). */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const safeId = (value: unknown): string | null => (typeof value === 'string' && SAFE_ID.test(value) ? value : null);

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');

/** An ISO timestamp from the host export, or `null` when it is missing/unparseable (the column then defaults to now()). */
const timestamp = (value: unknown): string | null => {
    if (typeof value !== 'string') return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
};

/* -------------------------------------------------------------------------- */
/* Allowlists                                                                 */
/* -------------------------------------------------------------------------- */

const STATUSES = ['active', 'resolved', 'archived'] as const;
type WorkspaceStatus = (typeof STATUSES)[number];

const OUTCOMES = ['note', 'trying', 'worked', 'partial', 'failed'] as const;
type EntryOutcome = (typeof OUTCOMES)[number];

const KINDS = ['note', 'status_change'] as const;
type EntryKind = (typeof KINDS)[number];

/** `all` is a read-only view; it is never written to a row. */
const FILTERS = ['active', 'resolved', 'archived', 'all'] as const;
type WorkspaceFilter = (typeof FILTERS)[number];

const asStatus = (value: unknown): WorkspaceStatus | null =>
    typeof value === 'string' && (STATUSES as readonly string[]).includes(value) ? (value as WorkspaceStatus) : null;

const asOutcome = (value: unknown): EntryOutcome | null =>
    typeof value === 'string' && (OUTCOMES as readonly string[]).includes(value) ? (value as EntryOutcome) : null;

const asKind = (value: unknown): EntryKind =>
    typeof value === 'string' && value === 'status_change' ? 'status_change' : 'note';

const asFilter = (value: unknown): WorkspaceFilter | null =>
    typeof value === 'string' && (FILTERS as readonly string[]).includes(value) ? (value as WorkspaceFilter) : null;

/* -------------------------------------------------------------------------- */
/* Column projections (never `SELECT *`)                                      */
/* -------------------------------------------------------------------------- */

/** Timestamps are rendered as UTC ISO-8601 strings so the bundle and the UI agree on the format. */
const iso = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

const WORKSPACE_COLUMNS = `w.id::text AS id, w.title, w.issue, w.environment, w.resolution, w.status,
    ${iso('w.created_at')} AS created_at, ${iso('w.updated_at')} AS updated_at, ${iso('w.resolved_at')} AS resolved_at,
    (SELECT count(*)::int FROM troubleshooting_entries e WHERE e.workspace_id = w.id) AS entry_count`;

const ENTRY_COLUMNS = `e.id::text AS id, e.workspace_id::text AS workspace_id, e.kind, e.outcome, e.content,
    ${iso('e.created_at')} AS created_at, ${iso('e.updated_at')} AS updated_at`;

/* -------------------------------------------------------------------------- */
/* Request shapes                                                             */
/* -------------------------------------------------------------------------- */

const MAX_TITLE = 200;
const MAX_TEXT = 10000;
const MAX_CONTENT = 10000;
/** Bounded so one import can never hold the plugin's transaction for long. */
const MAX_IMPORT_WORKSPACES = 1000;
const MAX_IMPORT_ENTRIES = 10000;
const IMPORT_BATCH = 100;

const createWorkspaceSchema = z.object({
    title: z.string().trim().min(1).max(MAX_TITLE),
    issue: z.string().max(MAX_TEXT).optional(),
    environment: z.string().max(MAX_TEXT).optional(),
    resolution: z.string().max(MAX_TEXT).optional(),
}).strict();

const updateWorkspaceSchema = z.object({
    title: z.string().trim().min(1).max(MAX_TITLE).optional(),
    issue: z.string().max(MAX_TEXT).optional(),
    environment: z.string().max(MAX_TEXT).optional(),
    resolution: z.string().max(MAX_TEXT).optional(),
    status: z.enum(STATUSES).optional(),
}).strict();

const createEntrySchema = z.object({
    content: z.string().trim().min(1).max(MAX_CONTENT),
    outcome: z.enum(OUTCOMES).optional(),
}).strict();

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** `ctx.db.transaction` when the host offers it, otherwise the same statements run on the plain executor. */
const inTransaction = async <T>(database: SqlDatabase, work: (tx: SqlExecutor) => Promise<T>): Promise<T> =>
    (typeof database.transaction === 'function' ? database.transaction(work) : work(database));

/** Ownership is the ONLY authorisation this plugin has: no row of another user is ever reachable. */
const workspaceIsOwned = async (tx: SqlExecutor, workspaceId: string, userId: string): Promise<boolean> => {
    const rows = await tx.query(
        'SELECT w.id::text AS id FROM troubleshooting_workspaces w WHERE w.id = $1 AND w.user_id = $2 LIMIT 1',
        [workspaceId, userId],
    );
    return rows.length > 0;
};

const findWorkspace = async (tx: SqlExecutor, workspaceId: string, userId: string) => {
    const rows = await tx.query(
        `SELECT ${WORKSPACE_COLUMNS} FROM troubleshooting_workspaces w WHERE w.id = $1 AND w.user_id = $2 LIMIT 1`,
        [workspaceId, userId],
    );
    return rows[0] ?? null;
};

/* -------------------------------------------------------------------------- */
/* Routes (ids match `apiRoutes[].id` in sidecar.plugin.json, exactly)         */
/* -------------------------------------------------------------------------- */

/** GET workspaces — the actor's own workspaces, newest first. `?status=` is `active`/`resolved`/`archived`/`all`. */
const listWorkspaces = async (raw: unknown) => {
    const ctx = asContext(raw);
    const database = ctx.db;
    if (!database) return fail(503, 'unavailable');
    const userId = actorUserId(ctx.actor);
    if (!userId) return fail(401, 'unauthenticated');

    const filter: WorkspaceFilter = asFilter(ctx.query?.status) ?? 'active';

    try {
        const rows = filter === 'all'
            ? await database.query(
                `SELECT ${WORKSPACE_COLUMNS} FROM troubleshooting_workspaces w
                  WHERE w.user_id = $1 ORDER BY w.updated_at DESC LIMIT 200`,
                [userId],
            )
            : await database.query(
                `SELECT ${WORKSPACE_COLUMNS} FROM troubleshooting_workspaces w
                  WHERE w.user_id = $1 AND w.status = $2 ORDER BY w.updated_at DESC LIMIT 200`,
                [userId, filter],
            );
        return ok({ items: rows, filter });
    } catch {
        return fail(503, 'unavailable');
    }
};

/** POST workspaces — create one workspace for the acting user. */
const createWorkspace = async (raw: unknown) => {
    const ctx = asContext(raw);
    const database = ctx.db;
    if (!database) return fail(503, 'unavailable');
    const userId = actorUserId(ctx.actor);
    if (!userId) return fail(401, 'unauthenticated');

    const parsed = createWorkspaceSchema.safeParse(ctx.body);
    if (!parsed.success) return fail(400, 'invalid_request');

    try {
        return await inTransaction(database, async tx => {
            const inserted = await tx.query(
                `INSERT INTO troubleshooting_workspaces (id, user_id, title, issue, environment, resolution, status)
                 VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, 'active')
                 RETURNING id::text AS id`,
                [userId, parsed.data.title, parsed.data.issue ?? '', parsed.data.environment ?? '', parsed.data.resolution ?? ''],
            );
            const createdId = safeId(inserted[0]?.id);
            const item = createdId ? await findWorkspace(tx, createdId, userId) : null;
            return item ? ok({ item }, 201) : fail(503, 'unavailable');
        });
    } catch {
        return fail(503, 'unavailable');
    }
};

/** GET workspaces/:id — one owned workspace plus its investigation log, oldest entry first (chronological). */
const getWorkspace = async (raw: unknown) => {
    const ctx = asContext(raw);
    const database = ctx.db;
    if (!database) return fail(503, 'unavailable');
    const userId = actorUserId(ctx.actor);
    if (!userId) return fail(401, 'unauthenticated');

    const id = safeId(ctx.params?.id);
    if (!id) return fail(400, 'invalid_request');

    try {
        return await inTransaction(database, async tx => {
            const item = await findWorkspace(tx, id, userId);
            // Another user's workspace answers exactly like a missing one.
            if (!item) return fail(404, 'not_found');
            const entries = await tx.query(
                `SELECT ${ENTRY_COLUMNS}
                   FROM troubleshooting_entries e
                   JOIN troubleshooting_workspaces w ON w.id = e.workspace_id
                  WHERE w.id = $1 AND w.user_id = $2
                  ORDER BY e.created_at ASC, e.id ASC LIMIT 500`,
                [id, userId],
            );
            return ok({ item, entries });
        });
    } catch {
        return fail(503, 'unavailable');
    }
};

/** PATCH workspaces/:id — fields and/or status. A status change is logged as a `status_change` entry. */
const updateWorkspace = async (raw: unknown) => {
    const ctx = asContext(raw);
    const database = ctx.db;
    if (!database) return fail(503, 'unavailable');
    const userId = actorUserId(ctx.actor);
    if (!userId) return fail(401, 'unauthenticated');

    const id = safeId(ctx.params?.id);
    if (!id) return fail(400, 'invalid_request');

    const parsed = updateWorkspaceSchema.safeParse(ctx.body);
    if (!parsed.success) return fail(400, 'invalid_request');
    const patch = parsed.data;
    if (patch.title === undefined && patch.issue === undefined && patch.environment === undefined
        && patch.resolution === undefined && patch.status === undefined) {
        return fail(400, 'invalid_request');
    }

    try {
        return await inTransaction(database, async tx => {
            const current = await tx.query(
                'SELECT w.status FROM troubleshooting_workspaces w WHERE w.id = $1 AND w.user_id = $2 LIMIT 1',
                [id, userId],
            );
            if (!current[0]) return fail(404, 'not_found');
            const previous = asStatus(current[0].status) ?? 'active';

            await tx.query(
                `UPDATE troubleshooting_workspaces
                    SET title = COALESCE($3, title),
                        issue = COALESCE($4, issue),
                        environment = COALESCE($5, environment),
                        resolution = COALESCE($6, resolution),
                        status = COALESCE($7, status),
                        resolved_at = CASE WHEN $7::text IS NULL THEN resolved_at
                                           WHEN $7 = 'resolved' THEN COALESCE(resolved_at, now())
                                           ELSE NULL END,
                        updated_at = now()
                  WHERE id = $1 AND user_id = $2`,
                [
                    id,
                    userId,
                    patch.title ?? null,
                    patch.issue ?? null,
                    patch.environment ?? null,
                    patch.resolution ?? null,
                    patch.status ?? null,
                ],
            );

            if (patch.status !== undefined && patch.status !== previous) {
                await tx.query(
                    `INSERT INTO troubleshooting_entries (id, workspace_id, kind, outcome, content)
                     VALUES (gen_random_uuid()::text, $1, 'status_change', 'note', $2)`,
                    [id, `Status changed from ${previous} to ${patch.status}.`],
                );
            }

            const item = await findWorkspace(tx, id, userId);
            return item ? ok({ item }) : fail(503, 'unavailable');
        });
    } catch {
        return fail(503, 'unavailable');
    }
};

/** DELETE workspaces/:id — its entries go with it (`ON DELETE CASCADE`). */
const deleteWorkspace = async (raw: unknown) => {
    const ctx = asContext(raw);
    const database = ctx.db;
    if (!database) return fail(503, 'unavailable');
    const userId = actorUserId(ctx.actor);
    if (!userId) return fail(401, 'unauthenticated');

    const id = safeId(ctx.params?.id);
    if (!id) return fail(400, 'invalid_request');

    try {
        const rows = await database.query(
            'DELETE FROM troubleshooting_workspaces WHERE id = $1 AND user_id = $2 RETURNING id::text AS id',
            [id, userId],
        );
        return rows[0] ? ok({ deleted: String(rows[0].id ?? id) }) : fail(404, 'not_found');
    } catch {
        return fail(503, 'unavailable');
    }
};

/** POST workspaces/:id/entries — append one timestamped entry, after verifying the actor owns the workspace. */
const createEntry = async (raw: unknown) => {
    const ctx = asContext(raw);
    const database = ctx.db;
    if (!database) return fail(503, 'unavailable');
    const userId = actorUserId(ctx.actor);
    if (!userId) return fail(401, 'unauthenticated');

    const workspaceId = safeId(ctx.params?.id);
    if (!workspaceId) return fail(400, 'invalid_request');

    const parsed = createEntrySchema.safeParse(ctx.body);
    if (!parsed.success) return fail(400, 'invalid_request');
    const outcome: EntryOutcome = parsed.data.outcome ?? 'note';

    try {
        return await inTransaction(database, async tx => {
            if (!(await workspaceIsOwned(tx, workspaceId, userId))) return fail(404, 'not_found');

            const inserted = await tx.query(
                `INSERT INTO troubleshooting_entries (id, workspace_id, kind, outcome, content)
                 VALUES (gen_random_uuid()::text, $1, 'note', $2, $3)
                 RETURNING id::text AS id`,
                [workspaceId, outcome, parsed.data.content],
            );
            const entryId = safeId(inserted[0]?.id);
            if (!entryId) return fail(503, 'unavailable');

            // The workspace is the user's working surface: a new observation moves it back to the top of the list.
            await tx.query(
                'UPDATE troubleshooting_workspaces SET updated_at = now() WHERE id = $1 AND user_id = $2',
                [workspaceId, userId],
            );

            const rows = await tx.query(
                `SELECT ${ENTRY_COLUMNS}
                   FROM troubleshooting_entries e
                   JOIN troubleshooting_workspaces w ON w.id = e.workspace_id
                  WHERE e.id = $1 AND w.id = $2 AND w.user_id = $3
                  LIMIT 1`,
                [entryId, workspaceId, userId],
            );
            return rows[0] ? ok({ item: rows[0] }, 201) : fail(503, 'unavailable');
        });
    } catch {
        return fail(503, 'unavailable');
    }
};

/** DELETE workspaces/:id/entries/:entryId — verify the workspace is owned, then delete the entry inside it. */
const deleteEntry = async (raw: unknown) => {
    const ctx = asContext(raw);
    const database = ctx.db;
    if (!database) return fail(503, 'unavailable');
    const userId = actorUserId(ctx.actor);
    if (!userId) return fail(401, 'unauthenticated');

    const workspaceId = safeId(ctx.params?.id);
    const entryId = safeId(ctx.params?.entryId);
    if (!workspaceId || !entryId) return fail(400, 'invalid_request');

    try {
        return await inTransaction(database, async tx => {
            if (!(await workspaceIsOwned(tx, workspaceId, userId))) return fail(404, 'not_found');
            const rows = await tx.query(
                'DELETE FROM troubleshooting_entries WHERE id = $1 AND workspace_id = $2 RETURNING id::text AS id',
                [entryId, workspaceId],
            );
            return rows[0] ? ok({ deleted: String(rows[0].id ?? entryId) }) : fail(404, 'not_found');
        });
    } catch {
        return fail(503, 'unavailable');
    }
};

/* -------------------------------------------------------------------------- */
/* import-legacy                                                              */
/* -------------------------------------------------------------------------- */

type LegacyWorkspaceRow = {
    id: string;
    title: string;
    issue: string;
    environment: string;
    resolution: string;
    status: WorkspaceStatus;
    createdAt: string | null;
    updatedAt: string | null;
    resolvedAt: string | null;
};

type LegacyEntryRow = {
    id: string;
    workspaceId: string;
    kind: EntryKind;
    outcome: EntryOutcome;
    content: string;
    createdAt: string | null;
    updatedAt: string | null;
};

const legacyWorkspace = (value: unknown): LegacyWorkspaceRow | null => {
    if (!isRecord(value)) return null;
    const id = safeId(value.id);
    if (!id) return null;
    const title = text(value.title, MAX_TITLE).trim();
    return {
        id,
        title: title.length > 0 ? title : 'Untitled workspace',
        issue: text(value.issue, MAX_TEXT),
        environment: text(value.environment, MAX_TEXT),
        resolution: text(value.resolution, MAX_TEXT),
        status: asStatus(value.status) ?? 'active',
        createdAt: timestamp(value.createdAt),
        updatedAt: timestamp(value.updatedAt),
        resolvedAt: timestamp(value.resolvedAt),
    };
};

const legacyEntry = (value: unknown, workspaceIds: ReadonlySet<string>): LegacyEntryRow | null => {
    if (!isRecord(value)) return null;
    const id = safeId(value.id);
    const workspaceId = safeId(value.workspaceId);
    // An entry whose workspace was not imported has nothing to point at (the FK would refuse it anyway).
    if (!id || !workspaceId || !workspaceIds.has(workspaceId)) return null;
    const content = text(value.content, MAX_CONTENT);
    if (content.trim().length === 0) return null;
    return {
        id,
        workspaceId,
        kind: asKind(value.kind),
        outcome: asOutcome(value.outcome) ?? 'note',
        content,
        createdAt: timestamp(value.createdAt),
        updatedAt: timestamp(value.updatedAt),
    };
};

const chunk = <T>(items: readonly T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
    return out;
};

/**
 * POST import-legacy — a ONE-TIME copy of the host's personal troubleshooting module into this plugin's schema.
 *
 * Read-only on the host side (`ctx.host.legacy.readTroubleshooting()` is already scoped to `actor.userId`), idempotent on
 * ours: `ON CONFLICT (id) DO NOTHING`, so running it twice imports nothing the second time and never overwrites an edited row.
 */
const importLegacy = async (raw: unknown) => {
    const ctx = asContext(raw);
    const database = ctx.db;
    if (!database) return fail(503, 'unavailable');
    const userId = actorUserId(ctx.actor);
    if (!userId) return fail(401, 'unauthenticated');

    const legacy = ctx.host?.legacy;
    if (!legacy || typeof legacy.readTroubleshooting !== 'function') return fail(503, 'legacy_unavailable');

    let exported: unknown;
    try {
        exported = await legacy.readTroubleshooting();
    } catch {
        // `forbidden`, a disabled module or a database failure: one fixed reason, never the driver text.
        return fail(503, 'legacy_unavailable');
    }
    if (!isRecord(exported)) return fail(503, 'legacy_unavailable');

    const rawWorkspaces = Array.isArray(exported.workspaces) ? exported.workspaces.slice(0, MAX_IMPORT_WORKSPACES) : [];
    const workspaces = rawWorkspaces
        .map(legacyWorkspace)
        .filter((row): row is LegacyWorkspaceRow => row !== null);
    const workspaceIds = new Set(workspaces.map(row => row.id));

    const rawEntries = Array.isArray(exported.entries) ? exported.entries.slice(0, MAX_IMPORT_ENTRIES) : [];
    const entries = rawEntries
        .map(row => legacyEntry(row, workspaceIds))
        .filter((row): row is LegacyEntryRow => row !== null);

    try {
        return await inTransaction(database, async tx => {
            let importedWorkspaces = 0;
            for (const batch of chunk(workspaces, IMPORT_BATCH)) {
                const values: string[] = [];
                const params: unknown[] = [];
                for (const row of batch) {
                    const base = params.length;
                    values.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7},
                        COALESCE($${base + 8}::timestamptz, now()), COALESCE($${base + 9}::timestamptz, now()),
                        $${base + 10}::timestamptz)`);
                    params.push(
                        row.id, userId, row.title, row.issue, row.environment, row.resolution, row.status,
                        row.createdAt, row.updatedAt, row.resolvedAt,
                    );
                }
                const inserted = await tx.query(
                    `INSERT INTO troubleshooting_workspaces
                        (id, user_id, title, issue, environment, resolution, status, created_at, updated_at, resolved_at)
                     VALUES ${values.join(', ')}
                     ON CONFLICT (id) DO NOTHING
                     RETURNING id::text AS id`,
                    params,
                );
                importedWorkspaces += inserted.length;
            }

            let importedEntries = 0;
            for (const batch of chunk(entries, IMPORT_BATCH)) {
                const values: string[] = [];
                const params: unknown[] = [];
                for (const row of batch) {
                    const base = params.length;
                    values.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5},
                        COALESCE($${base + 6}::timestamptz, now()), COALESCE($${base + 7}::timestamptz, now()))`);
                    params.push(row.id, row.workspaceId, row.kind, row.outcome, row.content, row.createdAt, row.updatedAt);
                }
                // The owner id is the last parameter and is enforced by the JOIN, so an entry can only ever be attached to a
                // workspace this actor owns — even if the legacy export were to name someone else's workspace.
                const userIdParam = `$${params.length + 1}`;
                params.push(userId);
                const inserted = await tx.query(
                    `INSERT INTO troubleshooting_entries (id, workspace_id, kind, outcome, content, created_at, updated_at)
                     SELECT v.id, v.workspace_id, v.kind, v.outcome, v.content, v.created_at, v.updated_at
                       FROM (VALUES ${values.join(', ')}) AS v(id, workspace_id, kind, outcome, content, created_at, updated_at)
                       JOIN troubleshooting_workspaces w ON w.id = v.workspace_id AND w.user_id = ${userIdParam}
                     ON CONFLICT (id) DO NOTHING
                     RETURNING id::text AS id`,
                    params,
                );
                importedEntries += inserted.length;
            }

            return ok({ importedWorkspaces, importedEntries });
        });
    } catch {
        return fail(503, 'unavailable');
    }
};

/* -------------------------------------------------------------------------- */
/* AI context provider                                                        */
/* -------------------------------------------------------------------------- */

const troubleshootingContextProvider = {
    id: 'troubleshooting-context',
    label: 'Troubleshooting',
    scope: 'custom' as const,
    description: 'Count, titles and status of the active troubleshooting workspaces stored by the Troubleshooting plugin.',
    /** Validated by the host BEFORE `read` runs; this provider takes no input. */
    inputSchema: z.object({}).strict(),
    /**
     * A bounded, non-secret projection: a count and up to 15 titles of the caller's active workspaces. Authorisation comes
     * from the host-established actor only, and any failure degrades to a fixed reason instead of leaking driver text.
     */
    async read(actor: Actor, _input: unknown, ctx?: { db?: SqlDatabase }) {
        const userId = actorUserId(actor);
        if (!userId) return { data: { available: false, reason: 'unauthenticated' } };
        const database = ctx?.db;
        if (!database) return { data: { available: false, reason: 'unavailable' } };
        try {
            const rows = await database.query(
                `SELECT w.id::text AS id, w.title, w.issue, w.environment, ${iso('w.updated_at')} AS updated_at
                   FROM troubleshooting_workspaces w
                  WHERE w.user_id = $1 AND w.status = 'active'
                  ORDER BY w.updated_at DESC
                  LIMIT 15`,
                [userId],
            );
            const counted = await database.query(
                `SELECT count(*)::int AS active
                   FROM troubleshooting_workspaces w
                  WHERE w.user_id = $1 AND w.status = 'active'`,
                [userId],
            );
            return {
                data: {
                    available: true,
                    activeCount: Number(counted[0]?.active ?? 0),
                    workspaces: rows.map(row => ({
                        id: String(row.id ?? '').slice(0, 64),
                        title: String(row.title ?? '').slice(0, 200),
                        issue: String(row.issue ?? '').slice(0, 400),
                        environment: String(row.environment ?? '').slice(0, 200),
                        updatedAt: typeof row.updated_at === 'string' ? row.updated_at : '',
                    })).filter(row => row.title.length > 0),
                },
                sources: [{ type: 'plugin', label: 'Troubleshooting', ref: 'plugin.troubleshooting' }],
            };
        } catch {
            return { data: { available: false, reason: 'unavailable' } };
        }
    },
};

/* -------------------------------------------------------------------------- */
/* SDK 1.1 server entry                                                       */
/* -------------------------------------------------------------------------- */

/** Route ids MUST match `apiRoutes[].id`; method, path and permission come from the manifest only. */
export const routes = [
    { id: 'list-workspaces', handler: listWorkspaces },
    { id: 'create-workspace', handler: createWorkspace },
    { id: 'get-workspace', handler: getWorkspace },
    { id: 'update-workspace', handler: updateWorkspace },
    { id: 'delete-workspace', handler: deleteWorkspace },
    { id: 'create-entry', handler: createEntry },
    { id: 'delete-entry', handler: deleteEntry },
    { id: 'import-legacy', handler: importLegacy },
];

export const aiContextProviders = [troubleshootingContextProvider];

export default { routes, aiContextProviders };
