/**
 * "Troubleshooting" — CLIENT HALF (`index.tsx`) of a standalone SDK 1.1 runtime plugin.
 *
 * Bundled to `dist/client.mjs` at install time and imported in the browser from
 * `/api/plugins/plugin.troubleshooting/assets/client.mjs`. The installer rewrites `react` and `react/jsx-runtime` to shims,
 * so these components share the host's single React instance — but the bundle may import ONLY `react` and its own relative
 * files: no app modules, no `node:*`, no npm packages (so no icon library — the icons below are inline SVG).
 *
 * Two contributions:
 *  - `pages`: the full-screen troubleshooting page mounted at `/p/plugin.troubleshooting` (`{ subpath, apiBase }`);
 *  - `dashboardWidgets`: a compact summary card on the dashboard.
 *
 * Every data call is a same-origin `fetch` against `/api/p/plugin.troubleshooting/...` — this plugin's own `server.ts`,
 * behind the host's permission gate. No host table is read or written from here.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

/* -------------------------------------------------------------------------- */
/* Shapes                                                                     */
/* -------------------------------------------------------------------------- */

type WorkspaceStatus = 'active' | 'resolved' | 'archived';
type StatusFilter = WorkspaceStatus | 'all';
type EntryOutcome = 'note' | 'trying' | 'worked' | 'partial' | 'failed';
type EntryKind = 'note' | 'status_change';

type Workspace = {
    id: string;
    title: string;
    issue: string;
    environment: string;
    resolution: string;
    status: WorkspaceStatus;
    created_at: string;
    updated_at: string;
    resolved_at: string | null;
    entry_count: number;
};

type Entry = {
    id: string;
    workspace_id: string;
    kind: EntryKind;
    outcome: EntryOutcome;
    content: string;
    created_at: string;
    updated_at: string;
};

/** Both host-supplied props are optional so a hand-mounted component still works in a standalone bundle. */
type PageProps = { subpath?: string; apiBase?: string };
type WidgetProps = { accountDisplayName?: string };

const DEFAULT_API_BASE = '/api/p/plugin.troubleshooting';
const PAGE_HREF = '/p/plugin.troubleshooting';

const MAX_TITLE = 200;
const MAX_TEXT = 10000;
const MAX_CONTENT = 10000;

const STATUSES: readonly WorkspaceStatus[] = ['active', 'resolved', 'archived'];
const OUTCOMES: readonly EntryOutcome[] = ['note', 'trying', 'worked', 'partial', 'failed'];

const FILTERS: readonly { id: StatusFilter; label: string }[] = [
    { id: 'active', label: 'Active' },
    { id: 'resolved', label: 'Resolved' },
    { id: 'archived', label: 'Archived' },
    { id: 'all', label: 'All' },
];

/* -------------------------------------------------------------------------- */
/* Look & feel                                                                */
/* -------------------------------------------------------------------------- */

const STATUS_META: Readonly<Record<WorkspaceStatus, { label: string; pill: string; dot: string }>> = Object.freeze({
    active: {
        label: 'Active',
        pill: 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300',
        dot: 'bg-blue-500',
    },
    resolved: {
        label: 'Resolved',
        pill: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
        dot: 'bg-emerald-500',
    },
    archived: {
        label: 'Archived',
        pill: 'border-zinc-300 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400',
        dot: 'bg-zinc-400',
    },
});

const OUTCOME_META: Readonly<Record<EntryOutcome, { label: string; hint: string; badge: string; rail: string }>> = Object.freeze({
    note: {
        label: 'Note',
        hint: 'Context or observation',
        badge: 'border-zinc-300 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300',
        rail: 'bg-zinc-400',
    },
    trying: {
        label: 'Trying',
        hint: 'Something in progress',
        badge: 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300',
        rail: 'bg-blue-500',
    },
    worked: {
        label: 'Worked',
        hint: 'Solved the problem',
        badge: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
        rail: 'bg-emerald-500',
    },
    partial: {
        label: 'Partial',
        hint: 'Some improvement',
        badge: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
        rail: 'bg-amber-500',
    },
    failed: {
        label: 'Failed',
        hint: 'Did not work',
        badge: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
        rail: 'bg-red-500',
    },
});

/* -------------------------------------------------------------------------- */
/* Inline SVG icons (no icon package may be imported)                         */
/* -------------------------------------------------------------------------- */

const Svg = ({ children, className = 'h-4 w-4' }: { children: ReactNode; className?: string }) => (
    <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
        focusable="false"
    >
        {children}
    </svg>
);

const WrenchIcon = ({ className }: { className?: string }) => (
    <Svg className={className}>
        <path d="M14.7 6.3a4 4 0 1 0 5 5L21 21l-9.9-9.3a4 4 0 0 1-5-5" />
        <path d="M14.7 6.3 17 4l3 3-2.3 2.3" />
    </Svg>
);

const PlusIcon = ({ className }: { className?: string }) => (
    <Svg className={className}>
        <path d="M12 5v14M5 12h14" />
    </Svg>
);

const TrashIcon = ({ className }: { className?: string }) => (
    <Svg className={className}>
        <path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13" />
        <path d="M10 11v6M14 11v6" />
    </Svg>
);

const DownloadIcon = ({ className }: { className?: string }) => (
    <Svg className={className}>
        <path d="M12 4v11M8 11l4 4 4-4" />
        <path d="M4 19h16" />
    </Svg>
);

const CheckIcon = ({ className }: { className?: string }) => (
    <Svg className={className}>
        <path d="m5 13 4 4L19 7" />
    </Svg>
);

const DotIcon = ({ className }: { className?: string }) => (
    <Svg className={className}>
        <circle cx="12" cy="12" r="4" />
    </Svg>
);

const ChevronIcon = ({ className }: { className?: string }) => (
    <Svg className={className}>
        <path d="m9 6 6 6-6 6" />
    </Svg>
);

const AlertIcon = ({ className }: { className?: string }) => (
    <Svg className={className}>
        <path d="M12 4 3 20h18L12 4Z" />
        <path d="M12 10v4M12 17h.01" />
    </Svg>
);

/* -------------------------------------------------------------------------- */
/* Defensive parsing + fetch helpers                                          */
/* -------------------------------------------------------------------------- */

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const asString = (value: unknown): string => (typeof value === 'string' ? value : '');

const asStatus = (value: unknown): WorkspaceStatus =>
    (typeof value === 'string' && (STATUSES as readonly string[]).includes(value) ? (value as WorkspaceStatus) : 'active');

const asOutcome = (value: unknown): EntryOutcome =>
    (typeof value === 'string' && (OUTCOMES as readonly string[]).includes(value) ? (value as EntryOutcome) : 'note');

const parseWorkspace = (value: unknown): Workspace | null => {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.title !== 'string') return null;
    return {
        id: value.id,
        title: value.title,
        issue: asString(value.issue),
        environment: asString(value.environment),
        resolution: asString(value.resolution),
        status: asStatus(value.status),
        created_at: asString(value.created_at),
        updated_at: asString(value.updated_at),
        resolved_at: typeof value.resolved_at === 'string' ? value.resolved_at : null,
        entry_count: typeof value.entry_count === 'number' && Number.isFinite(value.entry_count) ? value.entry_count : 0,
    };
};

const parseEntry = (value: unknown): Entry | null => {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.content !== 'string') return null;
    return {
        id: value.id,
        workspace_id: asString(value.workspace_id),
        kind: value.kind === 'status_change' ? 'status_change' : 'note',
        outcome: asOutcome(value.outcome),
        content: value.content,
        created_at: asString(value.created_at),
        updated_at: asString(value.updated_at),
    };
};

const parseList = (body: unknown): { items: Workspace[]; filter: StatusFilter | null; error: string | null } => {
    if (!isRecord(body)) return { items: [], filter: null, error: 'unavailable' };
    const error = typeof body.error === 'string' ? body.error : null;
    const items = Array.isArray(body.items)
        ? body.items.map(parseWorkspace).filter((item): item is Workspace => item !== null)
        : [];
    const filter = body.filter === 'all' ? 'all' : typeof body.filter === 'string' ? asStatus(body.filter) : null;
    return { items, filter, error };
};

const parseDetail = (body: unknown): { item: Workspace | null; entries: Entry[]; error: string | null } => {
    if (!isRecord(body)) return { item: null, entries: [], error: 'unavailable' };
    return {
        item: parseWorkspace(body.item),
        entries: Array.isArray(body.entries)
            ? body.entries.map(parseEntry).filter((entry): entry is Entry => entry !== null)
            : [],
        error: typeof body.error === 'string' ? body.error : null,
    };
};

/** Same-origin JSON call with `credentials: 'same-origin'`; the session cookie is what authorises the request. */
const call = async (url: string, init?: RequestInit): Promise<Record<string, unknown>> => {
    const response = await fetch(url, {
        ...init,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
            accept: 'application/json',
            ...(init?.body ? { 'content-type': 'application/json' } : {}),
            ...init?.headers,
        },
    });
    const body = await response.json().catch(() => null);
    return isRecord(body) ? body : {};
};

const ERROR_COPY: Readonly<Record<string, string>> = Object.freeze({
    unavailable: 'The troubleshooting database is unavailable right now.',
    invalid_request: 'That request was rejected. Check the fields and try again.',
    not_found: 'That workspace is no longer available. Refresh the list.',
    forbidden: 'You do not have permission to change troubleshooting workspaces.',
    unauthenticated: 'Your session expired. Sign in again to continue.',
    legacy_unavailable: 'Legacy troubleshooting data could not be read.',
    plugin_handler_error: 'The plugin failed to handle that request.',
});

const errorCopy = (code: string | null): string | null => (code ? ERROR_COPY[code] ?? 'The request failed. Try again.' : null);

/** Stable, human-friendly timestamps; an unparseable value renders as an empty string instead of "Invalid Date". */
const formatWhen = (value: string): string => {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return '';
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(parsed));
};

const formatDay = (value: string): string => {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return '';
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(parsed));
};

/* -------------------------------------------------------------------------- */
/* Small presentational pieces                                                */
/* -------------------------------------------------------------------------- */

const StatusPill = ({ status }: { status: WorkspaceStatus }) => {
    const meta = STATUS_META[status];
    return (
        <span
            data-troubleshooting-status={status}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.pill}`}
        >
            <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} aria-hidden="true" />
            {meta.label}
        </span>
    );
};

const OutcomeBadge = ({ outcome }: { outcome: EntryOutcome }) => {
    const meta = OUTCOME_META[outcome];
    return (
        <span
            data-troubleshooting-outcome={outcome}
            title={meta.hint}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.badge}`}
        >
            {meta.label}
        </span>
    );
};

const FieldLabel = ({ htmlFor, children }: { htmlFor: string; children: ReactNode }) => (
    <label htmlFor={htmlFor} className="app-section-label">
        {children}
    </label>
);

const ErrorNote = ({ message, onDismiss }: { message: string; onDismiss: () => void }) => (
    <p
        role="alert"
        data-troubleshooting-error
        className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-xs leading-5 text-red-700 dark:text-red-300"
    >
        <AlertIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span className="flex-1">{message}</span>
        <button type="button" onClick={onDismiss} className="shrink-0 font-medium underline underline-offset-2">
            Dismiss
        </button>
    </p>
);

/* -------------------------------------------------------------------------- */
/* pages — full-screen troubleshooting page                                   */
/* -------------------------------------------------------------------------- */

export const TroubleshootingPage = ({ subpath, apiBase = DEFAULT_API_BASE }: PageProps) => {
    const base = typeof apiBase === 'string' && apiBase.startsWith('/api/p/') ? apiBase : DEFAULT_API_BASE;

    const [filter, setFilter] = useState<StatusFilter>('active');
    const [items, setItems] = useState<Workspace[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);

    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [detail, setDetail] = useState<Workspace | null>(null);
    const [entries, setEntries] = useState<Entry[]>([]);
    const [detailLoading, setDetailLoading] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);

    const [newTitle, setNewTitle] = useState('');
    const [draftTitle, setDraftTitle] = useState('');
    const [draftIssue, setDraftIssue] = useState('');
    const [draftEnvironment, setDraftEnvironment] = useState('');
    const [draftResolution, setDraftResolution] = useState('');

    const [entryContent, setEntryContent] = useState('');
    const [entryOutcome, setEntryOutcome] = useState<EntryOutcome>('trying');

    const [subpathLabel, setSubpathLabel] = useState('');

    /** Reloads the sidebar and returns what it now holds, so callers can decide whether to refresh the detail pane. */
    const loadList = useCallback(async (next: StatusFilter): Promise<Workspace[]> => {
        setLoading(true);
        setError(null);
        try {
            const body = await call(`${base}/workspaces?status=${encodeURIComponent(next)}`);
            const parsed = parseList(body);
            setItems(parsed.items);
            setError(errorCopy(parsed.error));
            if (parsed.filter) setFilter(parsed.filter);
            setSelectedId(current => (current && parsed.items.some(item => item.id === current) ? current : parsed.items[0]?.id ?? null));
            return parsed.items;
        } catch {
            setError(ERROR_COPY.unavailable);
            return [];
        } finally {
            setLoading(false);
        }
    }, [base]);

    const loadDetail = useCallback(async (id: string) => {
        setDetailLoading(true);
        try {
            const body = await call(`${base}/workspaces/${encodeURIComponent(id)}`);
            const parsed = parseDetail(body);
            if (parsed.error) {
                setError(errorCopy(parsed.error));
                if (parsed.error === 'not_found') {
                    setDetail(null);
                    setEntries([]);
                }
                return;
            }
            setDetail(parsed.item);
            setEntries(parsed.entries);
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setDetailLoading(false);
        }
    }, [base]);

    useEffect(() => {
        void loadList('active');
    }, [loadList]);

    useEffect(() => {
        if (!selectedId) {
            setDetail(null);
            setEntries([]);
            return;
        }
        setConfirmDelete(false);
        void loadDetail(selectedId);
    }, [selectedId, loadDetail]);

    // Drafts follow the server copy, so a save (or a different workspace) refreshes the fields.
    useEffect(() => {
        setDraftTitle(detail?.title ?? '');
        setDraftIssue(detail?.issue ?? '');
        setDraftEnvironment(detail?.environment ?? '');
        setDraftResolution(detail?.resolution ?? '');
        setEntryContent('');
        setEntryOutcome('trying');
    }, [detail]);

    // `subpath` is the host's normalized path below `/p/plugin.troubleshooting`; it is echoed for deep-link awareness.
    useEffect(() => {
        setSubpathLabel(typeof subpath === 'string' ? subpath : '');
    }, [subpath]);

    /** Refresh both panes; the detail is only reloaded while its workspace is still part of the visible filter. */
    const refresh = useCallback(async (id: string | null, next: StatusFilter = filter) => {
        const list = await loadList(next);
        if (id && list.some(item => item.id === id)) await loadDetail(id);
    }, [filter, loadDetail, loadList]);

    const chooseFilter = (next: StatusFilter) => {
        setFilter(next);
        void loadList(next);
    };

    const createWorkspace = async () => {
        const title = newTitle.trim().slice(0, MAX_TITLE);
        if (title.length === 0) return;
        setPending('create');
        setError(null);
        setNotice(null);
        try {
            const body = await call(`${base}/workspaces`, { method: 'POST', body: JSON.stringify({ title }) });
            if (typeof body.error === 'string') {
                setError(errorCopy(body.error));
                return;
            }
            const created = parseWorkspace(body.item);
            setNewTitle('');
            setFilter('active');
            await loadList('active');
            if (created) setSelectedId(created.id);
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setPending(null);
        }
    };

    const saveWorkspace = async () => {
        const id = detail?.id;
        if (!id) return;
        const title = draftTitle.trim().slice(0, MAX_TITLE);
        if (title.length === 0) {
            setError('A workspace needs a title.');
            return;
        }
        setPending('save');
        setError(null);
        setNotice(null);
        try {
            const body = await call(`${base}/workspaces/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                body: JSON.stringify({
                    title,
                    issue: draftIssue.slice(0, MAX_TEXT),
                    environment: draftEnvironment.slice(0, MAX_TEXT),
                    resolution: draftResolution.slice(0, MAX_TEXT),
                }),
            });
            if (typeof body.error === 'string') setError(errorCopy(body.error));
            else setNotice('Workspace saved.');
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setPending(null);
            await refresh(id);
        }
    };

    const changeStatus = async (status: WorkspaceStatus) => {
        const id = detail?.id;
        if (!id || detail?.status === status) return;
        setPending('status');
        setError(null);
        setNotice(null);
        try {
            const body = await call(`${base}/workspaces/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                body: JSON.stringify({ status }),
            });
            if (typeof body.error === 'string') setError(errorCopy(body.error));
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setPending(null);
            // A status change can move the workspace out of the current filter; follow it instead of dropping the selection.
            const next: StatusFilter = filter === 'all' || filter === status ? filter : status;
            if (next !== filter) setFilter(next);
            await refresh(id, next);
        }
    };

    const removeWorkspace = async () => {
        const id = detail?.id;
        if (!id) return;
        setPending('delete');
        setError(null);
        setNotice(null);
        try {
            const body = await call(`${base}/workspaces/${encodeURIComponent(id)}`, { method: 'DELETE' });
            if (typeof body.error === 'string') setError(errorCopy(body.error));
            else {
                setDetail(null);
                setEntries([]);
                setSelectedId(null);
                setNotice('Workspace deleted.');
            }
            setConfirmDelete(false);
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setPending(null);
            await loadList(filter);
        }
    };

    const addEntry = async () => {
        const id = detail?.id;
        const content = entryContent.trim().slice(0, MAX_CONTENT);
        if (!id || content.length === 0) return;
        setPending('entry');
        setError(null);
        setNotice(null);
        try {
            const body = await call(`${base}/workspaces/${encodeURIComponent(id)}/entries`, {
                method: 'POST',
                body: JSON.stringify({ content, outcome: entryOutcome }),
            });
            if (typeof body.error === 'string') setError(errorCopy(body.error));
            else {
                setEntryContent('');
                setEntryOutcome('trying');
            }
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setPending(null);
            await refresh(id);
        }
    };

    const removeEntry = async (entry: Entry) => {
        const id = detail?.id;
        if (!id) return;
        setPending(entry.id);
        setError(null);
        setNotice(null);
        try {
            const body = await call(
                `${base}/workspaces/${encodeURIComponent(id)}/entries/${encodeURIComponent(entry.id)}`,
                { method: 'DELETE' },
            );
            if (typeof body.error === 'string') setError(errorCopy(body.error));
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setPending(null);
            await refresh(id);
        }
    };

    const importLegacy = async () => {
        setPending('import');
        setError(null);
        setNotice(null);
        try {
            const body = await call(`${base}/import-legacy`, { method: 'POST' });
            if (typeof body.error === 'string') {
                setError(errorCopy(body.error));
                return;
            }
            const workspaces = typeof body.importedWorkspaces === 'number' ? body.importedWorkspaces : 0;
            const imported = typeof body.importedEntries === 'number' ? body.importedEntries : 0;
            setNotice(
                workspaces === 0 && imported === 0
                    ? 'Nothing new to import — legacy data is already here.'
                    : `Imported ${workspaces} workspace${workspaces === 1 ? '' : 's'} and ${imported} entr${imported === 1 ? 'y' : 'ies'}.`,
            );
            // Show everything that just arrived: legacy workspaces may be active, resolved or archived.
            const next: StatusFilter = workspaces > 0 ? 'all' : filter;
            if (next !== filter) setFilter(next);
            await refresh(selectedId, next);
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setPending(null);
        }
    };

    const emptyCopy = useMemo(() => {
        switch (filter) {
            case 'archived': return 'Nothing archived. Finished investigations end up here.';
            case 'resolved': return 'No resolved investigations yet.';
            case 'all': return 'No troubleshooting workspaces yet.';
            default: return 'No active workspaces. Create one, or import your legacy troubleshooting data.';
        }
    }, [filter]);

    return (
        <section
            className="app-panel flex flex-col gap-4 p-4 sm:p-5"
            data-plugin-extension="troubleshooting-home"
            data-troubleshooting-subpath={subpathLabel}
        >
            <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex flex-col gap-1">
                    <p className="app-eyebrow flex items-center gap-1.5">
                        <WrenchIcon className="h-3.5 w-3.5" />
                        Troubleshooting
                    </p>
                    <h2 className="app-title">Investigation workspaces</h2>
                    <p className="app-subtitle">
                        One workspace per problem, with a timestamped log of what you tried and what it did. Private to you and
                        stored in this plugin’s own schema.
                    </p>
                </div>
                <button
                    type="button"
                    onClick={() => { void importLegacy(); }}
                    disabled={pending === 'import'}
                    data-troubleshooting-import
                    className="app-secondary-button shrink-0 text-xs"
                    title="Copy your legacy troubleshooting workspaces into this plugin (safe to run more than once)"
                >
                    <DownloadIcon className="h-3.5 w-3.5" />
                    {pending === 'import' ? 'Importing…' : 'Import legacy data'}
                </button>
            </header>

            {error && <ErrorNote message={error} onDismiss={() => setError(null)} />}
            {notice && !error && (
                <p
                    data-troubleshooting-notice
                    className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 text-xs leading-5 text-emerald-700 dark:text-emerald-300"
                >
                    {notice}
                </p>
            )}

            <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]">
                {/* ----------------------------- sidebar ----------------------------- */}
                <aside className="flex min-w-0 flex-col gap-3">
                    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Workspace filter">
                        {FILTERS.map(entry => (
                            <button
                                key={entry.id}
                                type="button"
                                onClick={() => chooseFilter(entry.id)}
                                aria-pressed={filter === entry.id}
                                data-troubleshooting-filter={entry.id}
                                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                                    filter === entry.id
                                        ? 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                                        : 'border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800'
                                }`}
                            >
                                {entry.label}
                            </button>
                        ))}
                    </div>

                    <div className="flex flex-col gap-2">
                        <FieldLabel htmlFor="troubleshooting-new-title">New workspace</FieldLabel>
                        <div className="flex items-center gap-2">
                            <input
                                id="troubleshooting-new-title"
                                value={newTitle}
                                onChange={event => setNewTitle(event.target.value)}
                                onKeyDown={event => { if (event.key === 'Enter') void createWorkspace(); }}
                                maxLength={MAX_TITLE}
                                placeholder="What is broken?"
                                disabled={pending === 'create'}
                                className="app-control h-9 w-full min-w-0 px-3 text-sm"
                                data-troubleshooting-new-title
                            />
                            <button
                                type="button"
                                onClick={() => { void createWorkspace(); }}
                                disabled={pending === 'create' || newTitle.trim().length === 0}
                                className="app-primary-button shrink-0 text-xs"
                                data-troubleshooting-create
                            >
                                <PlusIcon className="h-3.5 w-3.5" />
                                {pending === 'create' ? 'Adding…' : 'Add'}
                            </button>
                        </div>
                    </div>

                    {loading ? (
                        <p className="text-xs leading-5 text-zinc-500" data-troubleshooting-loading>Loading workspaces…</p>
                    ) : items.length === 0 ? (
                        <p className="app-panel-muted px-3 py-4 text-xs leading-5 text-zinc-500" data-troubleshooting-empty>
                            {emptyCopy}
                        </p>
                    ) : (
                        <ul className="flex max-h-[32rem] flex-col gap-1.5 overflow-y-auto pr-1" data-troubleshooting-list>
                            {items.map(item => {
                                const active = item.id === selectedId;
                                return (
                                    <li key={item.id}>
                                        <button
                                            type="button"
                                            onClick={() => setSelectedId(item.id)}
                                            aria-current={active ? 'true' : undefined}
                                            data-troubleshooting-workspace-id={item.id}
                                            className={`flex w-full flex-col gap-1 rounded-xl border px-3 py-2 text-left transition ${
                                                active
                                                    ? 'border-blue-500/50 bg-blue-500/5'
                                                    : 'border-zinc-200 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900'
                                            }`}
                                        >
                                            <span className="flex items-start justify-between gap-2">
                                                <span className="min-w-0 truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                                                    {item.title}
                                                </span>
                                                <ChevronIcon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${active ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-400'}`} />
                                            </span>
                                            <span className="flex flex-wrap items-center gap-1.5">
                                                <StatusPill status={item.status} />
                                                <span className="text-[11px] text-zinc-500">
                                                    {item.entry_count === 1 ? '1 entry' : `${item.entry_count} entries`}
                                                    {item.updated_at ? ` · ${formatDay(item.updated_at)}` : ''}
                                                </span>
                                            </span>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </aside>

                {/* ------------------------------ detail ------------------------------ */}
                <div className="flex min-w-0 flex-col gap-4">
                    {!detail ? (
                        <div className="app-empty-state flex-col gap-2 px-6 py-10" data-troubleshooting-no-selection>
                            <WrenchIcon className="h-5 w-5" />
                            <p className="text-sm font-medium text-zinc-600 dark:text-zinc-400">Select a workspace</p>
                            <p className="max-w-sm text-xs leading-5">
                                Every workspace keeps the problem, the environment and a chronological log of everything you tried.
                            </p>
                        </div>
                    ) : (
                        <>
                            <section className="flex flex-col gap-3" aria-label="Workspace">
                                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                                    <div className="flex min-w-0 flex-col gap-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <h3 className="truncate text-base font-semibold text-zinc-900 dark:text-zinc-100" data-troubleshooting-title>
                                                {detail.title}
                                            </h3>
                                            <StatusPill status={detail.status} />
                                        </div>
                                        <p className="text-[11px] leading-5 text-zinc-500">
                                            Created {formatWhen(detail.created_at) || 'unknown'}
                                            {detail.updated_at ? ` · updated ${formatWhen(detail.updated_at)}` : ''}
                                            {detail.resolved_at ? ` · resolved ${formatWhen(detail.resolved_at)}` : ''}
                                        </p>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-2">
                                        {confirmDelete ? (
                                            <>
                                                <button
                                                    type="button"
                                                    onClick={() => { void removeWorkspace(); }}
                                                    disabled={pending === 'delete'}
                                                    className="app-danger-button text-xs"
                                                    data-troubleshooting-confirm-delete
                                                >
                                                    Delete for good
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => setConfirmDelete(false)}
                                                    className="app-secondary-button text-xs"
                                                >
                                                    Cancel
                                                </button>
                                            </>
                                        ) : (
                                            <button
                                                type="button"
                                                onClick={() => setConfirmDelete(true)}
                                                className="app-secondary-button text-xs"
                                                data-troubleshooting-delete
                                            >
                                                <TrashIcon className="h-3.5 w-3.5" />
                                                Delete
                                            </button>
                                        )}
                                    </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Workspace status">
                                    <span className="app-section-label mr-1">Status</span>
                                    {STATUSES.map(status => (
                                        <button
                                            key={status}
                                            type="button"
                                            onClick={() => { void changeStatus(status); }}
                                            disabled={pending === 'status' || detail.status === status}
                                            aria-pressed={detail.status === status}
                                            data-troubleshooting-set-status={status}
                                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-70 ${
                                                detail.status === status
                                                    ? STATUS_META[status].pill
                                                    : 'border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800'
                                            }`}
                                        >
                                            {detail.status === status && <CheckIcon className="h-3 w-3" />}
                                            {STATUS_META[status].label}
                                        </button>
                                    ))}
                                </div>

                                <div className="grid gap-3 sm:grid-cols-2">
                                    <div className="flex flex-col gap-1.5 sm:col-span-2">
                                        <FieldLabel htmlFor="troubleshooting-draft-title">Title</FieldLabel>
                                        <input
                                            id="troubleshooting-draft-title"
                                            value={draftTitle}
                                            onChange={event => setDraftTitle(event.target.value)}
                                            maxLength={MAX_TITLE}
                                            className="app-control h-9 w-full px-3 text-sm"
                                            data-troubleshooting-draft-title
                                        />
                                    </div>
                                    <div className="flex flex-col gap-1.5 sm:col-span-2">
                                        <FieldLabel htmlFor="troubleshooting-draft-issue">The problem</FieldLabel>
                                        <textarea
                                            id="troubleshooting-draft-issue"
                                            value={draftIssue}
                                            onChange={event => setDraftIssue(event.target.value)}
                                            maxLength={MAX_TEXT}
                                            rows={3}
                                            placeholder="What is failing, for whom, and since when?"
                                            className="app-control w-full px-3 py-2 text-sm leading-6"
                                            data-troubleshooting-draft-issue
                                        />
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                        <FieldLabel htmlFor="troubleshooting-draft-environment">Environment</FieldLabel>
                                        <textarea
                                            id="troubleshooting-draft-environment"
                                            value={draftEnvironment}
                                            onChange={event => setDraftEnvironment(event.target.value)}
                                            maxLength={MAX_TEXT}
                                            rows={3}
                                            placeholder="Device, OS, version, network…"
                                            className="app-control w-full px-3 py-2 text-sm leading-6"
                                            data-troubleshooting-draft-environment
                                        />
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                        <FieldLabel htmlFor="troubleshooting-draft-resolution">Resolution</FieldLabel>
                                        <textarea
                                            id="troubleshooting-draft-resolution"
                                            value={draftResolution}
                                            onChange={event => setDraftResolution(event.target.value)}
                                            maxLength={MAX_TEXT}
                                            rows={3}
                                            placeholder="What actually fixed it (fill in when you know)"
                                            className="app-control w-full px-3 py-2 text-sm leading-6"
                                            data-troubleshooting-draft-resolution
                                        />
                                    </div>
                                </div>

                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={() => { void saveWorkspace(); }}
                                        disabled={pending === 'save' || draftTitle.trim().length === 0}
                                        className="app-primary-button text-xs"
                                        data-troubleshooting-save
                                    >
                                        {pending === 'save' ? 'Saving…' : 'Save changes'}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setDraftTitle(detail.title);
                                            setDraftIssue(detail.issue);
                                            setDraftEnvironment(detail.environment);
                                            setDraftResolution(detail.resolution);
                                        }}
                                        disabled={pending === 'save'}
                                        className="app-secondary-button text-xs"
                                    >
                                        Reset fields
                                    </button>
                                </div>
                            </section>

                            {/* --------------------------- investigation log --------------------------- */}
                            <section className="flex flex-col gap-3 border-t border-zinc-200 pt-4 dark:border-zinc-800" aria-label="Investigation log">
                                <header className="flex items-center justify-between gap-2">
                                    <h4 className="app-section-label">Investigation log</h4>
                                    <span className="text-[11px] text-zinc-500">
                                        {entries.length === 1 ? '1 entry' : `${entries.length} entries`}
                                        {detailLoading ? ' · refreshing…' : ''}
                                    </span>
                                </header>

                                {entries.length === 0 ? (
                                    <p className="app-panel-muted px-3 py-4 text-xs leading-5 text-zinc-500" data-troubleshooting-log-empty>
                                        Nothing logged yet. Write down the first thing you tried — a failed attempt is worth as much as a
                                        successful one.
                                    </p>
                                ) : (
                                    <ol className="flex flex-col gap-2" data-troubleshooting-log>
                                        {entries.map(entry => {
                                            const meta = OUTCOME_META[entry.outcome];
                                            const isStatusChange = entry.kind === 'status_change';
                                            return (
                                                <li key={entry.id} className="flex gap-3" data-troubleshooting-entry-id={entry.id}>
                                                    <div className="flex flex-col items-center pt-1">
                                                        <span className={`h-2 w-2 shrink-0 rounded-full ${meta.rail}`} aria-hidden="true" />
                                                        <span className="mt-1 w-px flex-1 bg-zinc-200 dark:bg-zinc-800" aria-hidden="true" />
                                                    </div>
                                                    <div className="app-panel-muted min-w-0 flex-1 px-3 py-2">
                                                        <div className="flex flex-wrap items-center gap-1.5">
                                                            {isStatusChange ? (
                                                                <span className="inline-flex items-center gap-1 rounded-full border border-zinc-300 bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
                                                                    Status change
                                                                </span>
                                                            ) : (
                                                                <OutcomeBadge outcome={entry.outcome} />
                                                            )}
                                                            <span className="text-[11px] text-zinc-500">{formatWhen(entry.created_at)}</span>
                                                            {!isStatusChange && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => { void removeEntry(entry); }}
                                                                    disabled={pending === entry.id}
                                                                    title="Delete this entry"
                                                                    aria-label="Delete this entry"
                                                                    data-troubleshooting-delete-entry={entry.id}
                                                                    className="ml-auto rounded-md p-1 text-zinc-400 transition hover:bg-red-500/10 hover:text-red-600 disabled:opacity-50 dark:hover:text-red-400"
                                                                >
                                                                    <TrashIcon className="h-3.5 w-3.5" />
                                                                </button>
                                                            )}
                                                        </div>
                                                        <p className={`mt-1 whitespace-pre-wrap break-words text-sm leading-6 ${isStatusChange ? 'italic text-zinc-500' : 'text-zinc-800 dark:text-zinc-200'}`}>
                                                            {entry.content}
                                                        </p>
                                                    </div>
                                                </li>
                                            );
                                        })}
                                    </ol>
                                )}

                                <div className="flex flex-col gap-2">
                                    <FieldLabel htmlFor="troubleshooting-entry">Add an entry</FieldLabel>
                                    <textarea
                                        id="troubleshooting-entry"
                                        value={entryContent}
                                        onChange={event => setEntryContent(event.target.value)}
                                        maxLength={MAX_CONTENT}
                                        rows={3}
                                        placeholder="What did you try, and what happened?"
                                        className="app-control w-full px-3 py-2 text-sm leading-6"
                                        data-troubleshooting-entry-content
                                    />
                                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Entry outcome">
                                            {OUTCOMES.map(outcome => (
                                                <button
                                                    key={outcome}
                                                    type="button"
                                                    onClick={() => setEntryOutcome(outcome)}
                                                    aria-pressed={entryOutcome === outcome}
                                                    title={OUTCOME_META[outcome].hint}
                                                    data-troubleshooting-outcome-option={outcome}
                                                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                                                        entryOutcome === outcome
                                                            ? OUTCOME_META[outcome].badge
                                                            : 'border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800'
                                                    }`}
                                                >
                                                    <DotIcon className="h-3 w-3" />
                                                    {OUTCOME_META[outcome].label}
                                                </button>
                                            ))}
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => { void addEntry(); }}
                                            disabled={pending === 'entry' || entryContent.trim().length === 0}
                                            className="app-primary-button shrink-0 text-xs"
                                            data-troubleshooting-add-entry
                                        >
                                            <PlusIcon className="h-3.5 w-3.5" />
                                            {pending === 'entry' ? 'Adding…' : 'Add entry'}
                                        </button>
                                    </div>
                                </div>
                            </section>
                        </>
                    )}
                </div>
            </div>
        </section>
    );
};

/* -------------------------------------------------------------------------- */
/* dashboardWidgets — compact summary card                                    */
/* -------------------------------------------------------------------------- */

export const TroubleshootingSummaryWidget = ({ accountDisplayName }: WidgetProps) => {
    const [titles, setTitles] = useState<string[]>([]);
    const [count, setCount] = useState<number | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let cancelled = false;
        void call(`${DEFAULT_API_BASE}/workspaces?status=active`)
            .then(body => {
                if (cancelled) return;
                const parsed = parseList(body);
                if (parsed.error) {
                    setFailed(true);
                    return;
                }
                setTitles(parsed.items.slice(0, 4).map(item => item.title));
                setCount(parsed.items.length);
            })
            .catch(() => { if (!cancelled) setFailed(true); });
        return () => { cancelled = true; };
    }, []);

    const who = typeof accountDisplayName === 'string' && accountDisplayName.trim().length > 0
        ? accountDisplayName.trim().slice(0, 80)
        : 'this workspace';

    return (
        <section className="app-panel flex h-full flex-col gap-2 p-4" data-plugin-extension="troubleshooting-summary">
            <header className="flex flex-col gap-0.5">
                <p className="app-eyebrow flex items-center gap-1.5">
                    <WrenchIcon className="h-3.5 w-3.5" />
                    Troubleshooting
                </p>
                <h3 className="app-title">Active workspaces</h3>
            </header>
            {failed ? (
                <p className="app-subtitle">Troubleshooting is unavailable right now.</p>
            ) : count === null ? (
                <p className="app-subtitle" data-troubleshooting-summary-loading>Loading…</p>
            ) : (
                <>
                    <p className="app-subtitle" data-troubleshooting-summary-count={count}>
                        {count === 1 ? '1 active investigation' : `${count} active investigations`} for {who}.
                    </p>
                    {titles.length > 0 ? (
                        <ul className="flex flex-col gap-1">
                            {titles.map(title => (
                                <li key={title} className="flex items-start gap-1.5 text-xs text-zinc-700 dark:text-zinc-300">
                                    <DotIcon className="mt-0.5 h-3 w-3 shrink-0 text-blue-500" />
                                    <span className="min-w-0 truncate">{title}</span>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="text-xs leading-5 text-zinc-500">Nothing active — nice and quiet.</p>
                    )}
                </>
            )}
            <a
                href={PAGE_HREF}
                className="mt-auto text-xs font-medium text-blue-600 underline-offset-2 hover:underline dark:text-blue-400"
            >
                Open troubleshooting
            </a>
        </section>
    );
};

/* -------------------------------------------------------------------------- */
/* Runtime bundle export                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The documented runtime bundle shape: `export default { extensions: { <kind>: [{ id, component }] } }`. Ids match
 * `sidecar.plugin.json` (`pages[].id`, `extensions.dashboardWidgets[].id`); the host resolves the component for the matched
 * id and mounts it inside its own error boundary.
 */
export const extensions = {
    pages: [{ id: 'troubleshooting-home', component: TroubleshootingPage }],
    dashboardWidgets: [{ id: 'troubleshooting-summary', component: TroubleshootingSummaryWidget }],
};

export default { extensions };
