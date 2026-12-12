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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
        pill: 'border-blue-900 bg-blue-950/60 text-blue-300',
        dot: 'bg-blue-500',
    },
    resolved: {
        label: 'Resolved',
        pill: 'border-emerald-900 bg-emerald-950/60 text-emerald-300',
        dot: 'bg-emerald-500',
    },
    archived: {
        label: 'Archived',
        pill: 'border-zinc-700 bg-zinc-800 text-zinc-300',
        dot: 'bg-zinc-400',
    },
});

const OUTCOME_META: Readonly<Record<EntryOutcome, { label: string; hint: string; badge: string; rail: string }>> = Object.freeze({
    note: {
        label: 'Note',
        hint: 'Context or observation',
        badge: 'border-zinc-700 bg-zinc-800 text-zinc-300',
        rail: 'bg-zinc-400',
    },
    trying: {
        label: 'Trying',
        hint: 'Something in progress',
        badge: 'border-blue-900 bg-blue-950/60 text-blue-300',
        rail: 'bg-blue-500',
    },
    worked: {
        label: 'Worked',
        hint: 'Solved the problem',
        badge: 'border-emerald-900 bg-emerald-950/60 text-emerald-300',
        rail: 'bg-emerald-500',
    },
    partial: {
        label: 'Partial',
        hint: 'Some improvement',
        badge: 'border-amber-900/70 bg-amber-950/40 text-amber-300',
        rail: 'bg-amber-500',
    },
    failed: {
        label: 'Failed',
        hint: 'Did not work',
        badge: 'border-red-900 bg-red-950/40 text-red-300',
        rail: 'bg-red-500',
    },
});

/* -------------------------------------------------------------------------- */
/* Inline SVG icons (no icon package may be imported)                         */
/* -------------------------------------------------------------------------- */

const Svg = ({ children, className = 'h-4 w-4' }: { children: ReactNode; className?: string }) => (
    <svg
        width={16}
        height={16}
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

const SearchIcon = ({ className }: { className?: string }) => (
    <Svg className={className}>
        <circle cx="11" cy="11" r="6.5" />
        <path d="m16 16 4.5 4.5" />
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
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs font-bold uppercase tracking-wide ${meta.pill}`}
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
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-bold uppercase tracking-wide ${meta.badge}`}
        >
            {meta.label}
        </span>
    );
};

const FieldLabel = ({ htmlFor, children }: { htmlFor: string; children: ReactNode }) => (
    <label htmlFor={htmlFor} className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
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
    const [searchQuery, setSearchQuery] = useState('');
    const [stats, setStats] = useState({ total: 0, active: 0, resolved: 0 });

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

    const listRequest = useRef(0);
    const detailRequest = useRef(0);
    const viewer = typeof document !== 'undefined' && document.documentElement.dataset.securityLevel === 'viewer';

    /** Reloads the sidebar and returns what it now holds, so callers can decide whether to refresh the detail pane. */
    const loadList = useCallback(async (next: StatusFilter): Promise<Workspace[]> => {
        const request = ++listRequest.current;
        setLoading(true);
        setError(null);
        try {
            const body = await call(`${base}/workspaces?status=${encodeURIComponent(next)}`);
            const parsed = parseList(body);
            if (request !== listRequest.current) return [];
            if (parsed.error) {
                setError(errorCopy(parsed.error));
                return [];
            }
            setItems(parsed.items);
            if (parsed.filter) setFilter(parsed.filter);
            setSelectedId(current => (current && parsed.items.some(item => item.id === current) ? current : parsed.items[0]?.id ?? null));
            return parsed.items;
        } catch {
            if (request === listRequest.current) setError(ERROR_COPY.unavailable);
            return [];
        } finally {
            if (request === listRequest.current) setLoading(false);
        }
    }, [base]);

    const loadDetail = useCallback(async (id: string) => {
        const request = ++detailRequest.current;
        setError(null);
        setDetailLoading(true);
        try {
            const body = await call(`${base}/workspaces/${encodeURIComponent(id)}`);
            const parsed = parseDetail(body);
            if (request !== detailRequest.current) return;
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
            if (request === detailRequest.current) setError(ERROR_COPY.unavailable);
        } finally {
            if (request === detailRequest.current) setDetailLoading(false);
        }
    }, [base]);

    /** Counts for the stat strip come from the unfiltered list, so the strip never follows the sidebar filter. */
    const loadStats = useCallback(async () => {
        try {
            const parsed = parseList(await call(`${base}/workspaces?status=all`));
            if (parsed.error) return;
            setStats({
                total: parsed.items.length,
                active: parsed.items.filter(item => item.status === 'active').length,
                resolved: parsed.items.filter(item => item.status === 'resolved').length,
            });
        } catch {
            /* keep the last known numbers */
        }
    }, [base]);

    useEffect(() => {
        void loadList('active');
        void loadStats();
    }, [loadList, loadStats]);

    useEffect(() => {
        if (!selectedId) {
            ++detailRequest.current;
            setDetailLoading(false);
            setDetail(null);
            setEntries([]);
            return;
        }
        setConfirmDelete(false);
        void loadDetail(selectedId);
    }, [selectedId, loadDetail]);

    // Same-workspace refreshes can update the timeline without discarding either draft.
    const draftOwner = useRef<string | undefined>(undefined);
    useEffect(() => {
        if (draftOwner.current === detail?.id) return;
        draftOwner.current = detail?.id;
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
        void loadStats();
        if (id && list.some(item => item.id === id)) await loadDetail(id);
    }, [filter, loadDetail, loadList, loadStats]);

    const canLeave = () => !detail || (
        draftTitle === detail.title && draftIssue === detail.issue &&
        draftEnvironment === detail.environment && draftResolution === detail.resolution &&
        !entryContent.trim()
    ) || window.confirm('Discard unsaved changes to this workspace?');

    const chooseFilter = (next: StatusFilter) => {
        if (!canLeave()) return;
        setFilter(next);
        void loadList(next);
    };

    const createWorkspace = async () => {
        const title = newTitle.trim().slice(0, MAX_TITLE);
        if (title.length === 0 || !canLeave()) return;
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
            void loadStats();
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
            else {
                const saved = parseWorkspace(body.item);
                if (saved) {
                    setDraftTitle(saved.title);
                    setDraftIssue(saved.issue);
                    setDraftEnvironment(saved.environment);
                    setDraftResolution(saved.resolution);
                }
                setNotice('Workspace saved.');
                await refresh(id);
            }
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setPending(null);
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
            if (typeof body.error === 'string') {
                setError(errorCopy(body.error));
                return;
            }
            // A status change can move the workspace out of the current filter; follow it instead of dropping the selection.
            const next: StatusFilter = filter === 'all' || filter === status ? filter : status;
            if (next !== filter) setFilter(next);
            await refresh(id, next);
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setPending(null);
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
                await loadList(filter);
                void loadStats();
            }
            setConfirmDelete(false);
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setPending(null);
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
                await refresh(id);
            }
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setPending(null);
        }
    };

    const removeEntry = async (entry: Entry) => {
        const id = detail?.id;
        if (!id || !window.confirm('Delete this timeline entry?')) return;
        setPending(entry.id);
        setError(null);
        setNotice(null);
        try {
            const body = await call(
                `${base}/workspaces/${encodeURIComponent(id)}/entries/${encodeURIComponent(entry.id)}`,
                { method: 'DELETE' },
            );
            if (typeof body.error === 'string') setError(errorCopy(body.error));
            else await refresh(id);
        } catch {
            setError(ERROR_COPY.unavailable);
        } finally {
            setPending(null);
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
            default: return 'No active workspaces. Try another status.';
        }
    }, [filter]);

    const visibleItems = useMemo(() => {
        const needle = searchQuery.trim().toLowerCase();
        if (needle.length === 0) return items;
        return items.filter(item => item.title.toLowerCase().includes(needle) || item.issue.toLowerCase().includes(needle));
    }, [items, searchQuery]);

    return (
        <div className="app-page min-w-0 space-y-6" style={{ overflowWrap: 'anywhere' }} data-plugin-extension="troubleshooting-home" data-troubleshooting-subpath={subpathLabel}>
            {/* ------------------------------ action row ------------------------------ */}
            <div data-requires-write className="flex flex-col gap-2 flex-wrap sm:flex-row sm:items-center sm:justify-end">
                <label htmlFor="troubleshooting-new-title" className="sr-only">New workspace title</label>
                <input
                    id="troubleshooting-new-title"
                    value={newTitle}
                    onChange={event => setNewTitle(event.target.value)}
                    onKeyDown={event => { if (!event.nativeEvent.isComposing && event.key === 'Enter') void createWorkspace(); }}
                    maxLength={MAX_TITLE}
                    placeholder="What is broken?"
                    disabled={pending !== null}
                    className="app-control app-touch-target min-w-0 w-full px-3 text-sm sm:max-w-xs"
                    data-troubleshooting-new-title
                />
                <button
                    type="button"
                    onClick={() => { void createWorkspace(); }}
                    disabled={pending !== null || newTitle.trim().length === 0}
                    className="app-primary-button app-touch-target shrink-0"
                    data-requires-write
                    data-troubleshooting-create
                >
                    <PlusIcon className="h-3.5 w-3.5" />
                    {pending === 'create' ? 'Adding…' : 'New workspace'}
                </button>
                <button
                    type="button"
                    onClick={() => { void importLegacy(); }}
                    disabled={pending !== null}
                    data-requires-write
                    data-troubleshooting-import
                    className="app-secondary-button app-touch-target shrink-0"
                    title="Copy your legacy troubleshooting workspaces into this plugin (safe to run more than once)"
                >
                    <DownloadIcon className="h-3.5 w-3.5" />
                    {pending === 'import' ? 'Importing…' : 'Import legacy data'}
                </button>
            </div>

            {/* ------------------------------- stat strip ------------------------------ */}
            <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                <div className="app-panel p-2 sm:p-4">
                    <p className="text-xs font-semibold text-zinc-400">Total</p>
                    <p className="mt-2 text-2xl font-semibold text-white" data-troubleshooting-stat="total">{stats.total}</p>
                </div>
                <div className="app-panel p-2 sm:p-4">
                    <p className="text-xs font-semibold text-zinc-400">Active</p>
                    <p className="mt-2 text-2xl font-semibold text-blue-400" data-troubleshooting-stat="active">{stats.active}</p>
                </div>
                <div className="app-panel p-2 sm:p-4">
                    <p className="text-xs font-semibold text-zinc-400">Resolved</p>
                    <p className="mt-2 text-2xl font-semibold text-emerald-300" data-troubleshooting-stat="resolved">{stats.resolved}</p>
                </div>
            </div>

            {error && <ErrorNote message={error} onDismiss={() => setError(null)} />}
            {notice && !error && (
                <p
                    role="status" data-troubleshooting-notice
                    className="rounded-lg border border-emerald-900 bg-emerald-950/60 px-3 py-2 text-sm leading-5 text-emerald-300"
                >
                    {notice}
                </p>
            )}

            {/* ------------------------------ master/detail ----------------------------- */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[20rem_minmax(0,1fr)]">
                <aside className="app-panel min-w-0 self-start overflow-hidden lg:sticky lg:top-6">
                    <div className="space-y-3 border-b border-zinc-800 p-4">
                        <div className="relative">
                            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                            <input
                                type="search" value={searchQuery}
                                onChange={event => setSearchQuery(event.target.value)}
                                placeholder="Search workspaces..."
                                aria-label="Search troubleshooting workspaces"
                                className="app-control app-touch-target min-w-0 w-full pl-9 pr-3 text-sm"
                            />
                        </div>
                        <label htmlFor="troubleshooting-status-filter" className="sr-only">Status filter</label>
                        <select
                            id="troubleshooting-status-filter"
                            disabled={pending !== null || loading}
                            value={filter}
                            onChange={event => chooseFilter(event.target.value as StatusFilter)}
                            aria-label="Filter troubleshooting workspaces"
                            className="app-control app-touch-target min-w-0 w-full px-3 text-sm"
                        >
                            <option value="all" data-troubleshooting-filter="all">All statuses</option>
                            {FILTERS.filter(entry => entry.id !== 'all').map(entry => (
                                <option key={entry.id} value={entry.id} data-troubleshooting-filter={entry.id}>
                                    {entry.label}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className="overflow-y-auto p-2" style={{ maxHeight: 'min(32rem, 45vh)' }} role="region" aria-label="Workspace list">
                        {loading ? (
                            <p role="status" className="px-2 py-8 text-center text-xs leading-5 text-zinc-400" data-troubleshooting-loading>
                                Loading workspaces…
                            </p>
                        ) : error && !items.length ? (
                            <button type="button" className="app-secondary-button app-touch-target" onClick={() => void loadList(filter)}>Retry loading workspaces</button>
                        ) : visibleItems.length === 0 ? (
                            <div className="app-empty-state flex-col px-3 py-6" data-troubleshooting-empty>
                                <WrenchIcon className="mx-auto h-5 w-5 text-zinc-400" />
                                <p className="mt-3 text-sm font-medium text-zinc-400">No workspaces found</p>
                                <p className="mt-1 text-xs leading-5 text-zinc-400">{searchQuery.trim() ? 'Try another title or issue.' : emptyCopy}</p>
                            </div>
                        ) : (
                            <ul className="flex flex-col" data-troubleshooting-list>
                                {visibleItems.map(item => {
                                    const active = item.id === selectedId;
                                    return (
                                        <li key={item.id}>
                                            <button
                                                type="button"
                                                disabled={pending !== null}
                                                onClick={() => {
                                                    if (active && detail?.id !== item.id) void loadDetail(item.id);
                                                    else if (!active && canLeave()) setSelectedId(item.id);
                                                }}
                                                aria-current={active ? 'true' : undefined}
                                                data-troubleshooting-workspace-id={item.id}
                                                className={`mb-1 w-full rounded-lg border px-3 py-3 text-left transition-colors ${
                                                    active
                                                        ? 'border-zinc-700 bg-zinc-800/80'
                                                        : 'border-transparent hover:bg-zinc-900'
                                                }`}
                                            >
                                                <div className="flex items-start justify-between gap-2">
                                                    <span className="min-w-0 truncate text-sm font-semibold text-zinc-100">{item.title}</span>
                                                    <StatusPill status={item.status} />
                                                </div>
                                                {item.issue && (
                                                    <p className="mt-1.5 line-clamp-2 text-xs leading-5 text-zinc-400">{item.issue}</p>
                                                )}
                                                <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-xs text-zinc-400">
                                                    <span>{item.entry_count === 1 ? '1 entry' : `${item.entry_count} entries`}</span>
                                                    <span>{formatDay(item.updated_at)}</span>
                                                </div>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </div>
                </aside>

                <div className="min-w-0 space-y-5">
                    {!detail || detail.id !== selectedId ? (
                        <div className="app-empty-state p-5" role="status" data-troubleshooting-no-selection>
                            <div>
                                <WrenchIcon className="mx-auto h-6 w-6 text-zinc-400" />
                                <h2 className="mt-4 text-lg font-semibold text-zinc-200">{loading || detailLoading ? 'Loading workspace…' : selectedId ? 'Select the workspace again to retry' : 'Choose a workspace'}</h2>
                                <p className="mt-2 max-w-sm text-sm leading-6 text-zinc-400">
                                    Use a workspace to keep the problem, the environment and every attempt in one place.
                                </p>
                            </div>
                        </div>
                    ) : (
                        <>
                            <section className="app-panel overflow-hidden" aria-label="Workspace">
                                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 p-4">
                                    <div className="min-w-0">
                                        <p className="text-xs font-semibold uppercase tracking-wide text-zinc-400">Workspace details</p>
                                        <div className="mt-1 flex flex-wrap items-center gap-2">
                                            <h3 className="break-words text-base font-semibold text-white" data-troubleshooting-title>
                                                {detail.title}
                                            </h3>
                                            <StatusPill status={detail.status} />
                                        </div>
                                        <p className="mt-1 text-xs leading-4 text-zinc-400">
                                            Created {formatWhen(detail.created_at) || 'unknown'}
                                            {detail.updated_at ? ` · updated ${formatWhen(detail.updated_at)}` : ''}
                                            {detail.resolved_at ? ` · resolved ${formatWhen(detail.resolved_at)}` : ''}
                                        </p>
                                    </div>
                                    <div data-requires-write className="flex flex-wrap items-center gap-2">
                                        {confirmDelete ? (
                                            <>
                                                <button
                                                    type="button"
                                                    onClick={() => { void removeWorkspace(); }}
                                                    disabled={pending !== null}
                                                    className="app-danger-button app-touch-target"
                                                    data-requires-write
                                                    data-troubleshooting-confirm-delete
                                                >
                                                    Delete for good
                                                </button>
                                                <button
                                                    type="button"
                                                    autoFocus disabled={pending !== null} onClick={() => setConfirmDelete(false)}
                                                    className="app-secondary-button app-touch-target"
                                                >
                                                    Cancel
                                                </button>
                                            </>
                                        ) : (
                                            <button
                                                type="button"
                                                disabled={pending !== null} onClick={() => setConfirmDelete(true)}
                                                className="app-secondary-button app-touch-target"
                                                data-requires-write
                                                data-troubleshooting-delete
                                            >
                                                <TrashIcon className="h-3.5 w-3.5" />
                                                Delete
                                            </button>
                                        )}
                                    </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-800 px-5 py-4" data-requires-write role="group" aria-label="Workspace status">
                                    <span className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mr-1">Status</span>
                                    {STATUSES.map(status => (
                                        <button
                                            key={status}
                                            type="button"
                                            onClick={() => { void changeStatus(status); }}
                                            disabled={pending !== null || detail.status === status}
                                            aria-pressed={detail.status === status}
                                            data-requires-write
                                            data-troubleshooting-set-status={status}
                                            className={`app-touch-target inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold transition disabled:opacity-70 ${
                                                detail.status === status
                                                    ? STATUS_META[status].pill
                                                    : 'border-zinc-800 text-zinc-400 hover:bg-zinc-900'
                                            }`}
                                        >
                                            {detail.status === status && <CheckIcon className="h-3 w-3" />}
                                            {STATUS_META[status].label}
                                        </button>
                                    ))}
                                </div>

                                <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2">
                                    <div className="flex flex-col gap-1.5 sm:col-span-2">
                                        <FieldLabel htmlFor="troubleshooting-draft-title">Title</FieldLabel>
                                        <input
                                            id="troubleshooting-draft-title"
                                            readOnly={viewer || pending !== null}
                                            value={draftTitle}
                                            onChange={event => setDraftTitle(event.target.value)}
                                            maxLength={MAX_TITLE}
                                            className="app-control app-touch-target min-w-0 w-full px-3 text-sm"
                                            data-troubleshooting-draft-title
                                        />
                                    </div>
                                    <div className="flex flex-col gap-1.5 sm:col-span-2">
                                        <FieldLabel htmlFor="troubleshooting-draft-issue">The problem</FieldLabel>
                                        <textarea
                                            id="troubleshooting-draft-issue"
                                            readOnly={viewer || pending !== null}
                                            value={draftIssue}
                                            onChange={event => setDraftIssue(event.target.value)}
                                            maxLength={MAX_TEXT}
                                            rows={3}
                                            placeholder="What is failing, for whom, and since when?"
                                            className="app-control min-w-0 w-full resize-y px-3 py-2 text-sm leading-6"
                                            data-troubleshooting-draft-issue
                                        />
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                        <FieldLabel htmlFor="troubleshooting-draft-environment">Environment</FieldLabel>
                                        <textarea
                                            id="troubleshooting-draft-environment"
                                            readOnly={viewer || pending !== null}
                                            value={draftEnvironment}
                                            onChange={event => setDraftEnvironment(event.target.value)}
                                            maxLength={MAX_TEXT}
                                            rows={4}
                                            placeholder="Device, OS, version, network…"
                                            className="app-control min-w-0 w-full resize-y px-3 py-2 text-sm leading-6"
                                            data-troubleshooting-draft-environment
                                        />
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                        <FieldLabel htmlFor="troubleshooting-draft-resolution">Resolution</FieldLabel>
                                        <textarea
                                            id="troubleshooting-draft-resolution"
                                            readOnly={viewer || pending !== null}
                                            value={draftResolution}
                                            onChange={event => setDraftResolution(event.target.value)}
                                            maxLength={MAX_TEXT}
                                            rows={4}
                                            placeholder="What actually fixed it (fill in when you know)"
                                            className="app-control min-w-0 w-full resize-y px-3 py-2 text-sm leading-6"
                                            data-troubleshooting-draft-resolution
                                        />
                                    </div>
                                </div>

                                <div data-requires-write className="flex flex-wrap items-center gap-2 border-t border-zinc-800 px-5 py-4">
                                    <button
                                        type="button"
                                        onClick={() => { void saveWorkspace(); }}
                                        disabled={pending !== null || draftTitle.trim().length === 0}
                                        className="app-primary-button app-touch-target"
                                        data-requires-write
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
                                        disabled={pending !== null}
                                        className="app-secondary-button app-touch-target"
                                    >
                                        Reset fields
                                    </button>
                                    {detailLoading && <span className="text-xs text-zinc-400">Refreshing…</span>}
                                </div>
                            </section>

                            {/* --------------------------- investigation record --------------------------- */}
                            <section className="space-y-3" aria-label="Investigation log">
                                <div className="flex items-center justify-between gap-3">
                                    <div>
                                        <p className="text-xs font-semibold uppercase tracking-wide text-zinc-400">Investigation record</p>
                                        <h2 className="mt-1 text-xl font-semibold text-white">Timeline</h2>
                                    </div>
                                    <span className="rounded-full border border-zinc-800 bg-zinc-900/70 px-2 py-0.5 text-xs font-semibold text-zinc-400">
                                        {entries.length === 1 ? '1 entry' : `${entries.length} entries`}
                                    </span>
                                </div>

                                {entries.length === 0 ? (
                                    <div className="app-panel-muted p-5 text-center" data-troubleshooting-log-empty>
                                        <p className="text-sm font-medium text-zinc-300">No investigation entries yet</p>
                                        <p className="mt-1 text-xs leading-5 text-zinc-400">
                                            Add what you try as you work so the successful path is easy to reconstruct.
                                        </p>
                                    </div>
                                ) : (
                                    <ol className="space-y-3" data-troubleshooting-log>
                                        {entries.map((entry, index) => {
                                            const meta = OUTCOME_META[entry.outcome];
                                            const isStatusChange = entry.kind === 'status_change';
                                            const stepNumber = entries
                                                .slice(0, index + 1)
                                                .filter(candidate => candidate.kind !== 'status_change')
                                                .length;
                                            return (
                                                <li
                                                    key={entry.id}
                                                    data-troubleshooting-entry-id={entry.id}
                                                    className="app-panel relative overflow-hidden p-5"
                                                >
                                                    <span
                                                        className={`absolute inset-y-0 left-0 w-1 ${isStatusChange ? 'bg-zinc-400' : meta.rail}`}
                                                        aria-hidden="true"
                                                    />
                                                    <div className="flex flex-wrap items-start justify-between gap-3 pl-0.5">
                                                        <div className="flex flex-wrap items-center gap-2">
                                                            {isStatusChange ? (
                                                                <span className="rounded-full border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-zinc-300">
                                                                    Status change
                                                                </span>
                                                            ) : <OutcomeBadge outcome={entry.outcome} />}
                                                            {!isStatusChange && (
                                                                <span className="text-xs font-medium text-zinc-400">Step {stepNumber}</span>
                                                            )}
                                                            <span className="text-xs text-zinc-400">{formatWhen(entry.created_at)}</span>
                                                        </div>
                                                        {!isStatusChange && (
                                                            <button
                                                                type="button"
                                                                onClick={() => { void removeEntry(entry); }}
                                                                disabled={pending !== null}
                                                                title="Delete this entry"
                                                                aria-label="Delete this entry"
                                                                data-requires-write data-troubleshooting-delete-entry={entry.id}
                                                                className="app-touch-target flex w-11 items-center justify-center rounded-md text-zinc-400 transition hover:bg-zinc-800 hover:text-red-400 disabled:opacity-40"
                                                            >
                                                                <TrashIcon className="h-3.5 w-3.5" />
                                                            </button>
                                                        )}
                                                    </div>
                                                    <p
                                                        className={`mt-3 whitespace-pre-wrap break-words pl-0.5 text-sm leading-6 ${
                                                            isStatusChange ? 'italic text-zinc-400' : 'text-zinc-200'
                                                        }`}
                                                    >
                                                        {entry.content}
                                                    </p>
                                                </li>
                                            );
                                        })}
                                    </ol>
                                )}

                                <div data-requires-write className="app-panel overflow-hidden">
                                    <div className="border-b border-zinc-800 p-5">
                                        <p className="text-xs font-semibold uppercase tracking-wide text-zinc-400">Add to timeline</p>
                                        <h3 className="mt-1 text-base font-semibold text-zinc-100">What happened next?</h3>
                                    </div>
                                    <div className="space-y-4 p-5">
                                        <div className="flex flex-col gap-1.5">
                                            <FieldLabel htmlFor="troubleshooting-entry">Notes</FieldLabel>
                                            <textarea
                                                id="troubleshooting-entry"
                                                disabled={pending !== null} value={entryContent}
                                                onChange={event => setEntryContent(event.target.value)}
                                                maxLength={MAX_CONTENT}
                                                rows={4}
                                                placeholder="What did you try, and what happened?"
                                                className="app-control min-w-0 w-full resize-y px-3 py-2 text-sm leading-6"
                                                data-troubleshooting-entry-content
                                            />
                                        </div>
                                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Entry outcome">
                                                {OUTCOMES.map(outcome => (
                                                    <button
                                                        key={outcome}
                                                        type="button"
                                                        disabled={pending !== null} onClick={() => setEntryOutcome(outcome)}
                                                        aria-pressed={entryOutcome === outcome}
                                                        title={OUTCOME_META[outcome].hint}
                                                        data-troubleshooting-outcome-option={outcome}
                                                        className={`app-touch-target inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold transition ${
                                                            entryOutcome === outcome
                                                                ? OUTCOME_META[outcome].badge
                                                                : 'border-zinc-800 text-zinc-400 hover:bg-zinc-900'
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
                                                disabled={pending !== null || entryContent.trim().length === 0}
                                                className="app-primary-button app-touch-target shrink-0 text-xs"
                                                data-requires-write
                                                data-troubleshooting-add-entry
                                            >
                                                <PlusIcon className="h-3.5 w-3.5" />
                                                {pending === 'entry' ? 'Adding…' : 'Add entry'}
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            </section>
                        </>
                    )}
                </div>
            </div>
        </div>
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
        <section className="app-panel flex h-full min-w-0 flex-col gap-3 p-4" style={{ overflowWrap: 'anywhere' }} data-plugin-extension="troubleshooting-summary">
            <header className="flex flex-col gap-0.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-zinc-400 flex items-center gap-1.5">
                    <WrenchIcon className="h-3.5 w-3.5" />
                    Troubleshooting
                </p>
                <h3 className="text-base font-semibold">Active workspaces</h3>
            </header>
            {failed ? (
                <p role="alert" className="text-sm text-red-300">Troubleshooting is unavailable right now.</p>
            ) : count === null ? (
                <p role="status" className="text-sm leading-5 text-zinc-400" data-troubleshooting-summary-loading>Loading…</p>
            ) : (
                <>
                    <p role="status" className="text-sm leading-5 text-zinc-400" data-troubleshooting-summary-count={count}>
                        {count === 1 ? '1 active investigation' : `${count} active investigations`} for {who}.
                    </p>
                    {titles.length > 0 ? (
                        <ul className="flex flex-col gap-1">
                            {titles.map((title, index) => (
                                <li key={index} className="flex items-start gap-1.5 text-xs text-zinc-700 dark:text-zinc-300">
                                    <DotIcon className="mt-0.5 h-3 w-3 shrink-0 text-blue-500" />
                                    <span title={title} className="min-w-0 truncate">{title}</span>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="text-xs leading-5 text-zinc-400">Nothing active — nice and quiet.</p>
                    )}
                </>
            )}
            <a
                href={PAGE_HREF}
                className="app-touch-target mt-auto inline-flex items-center self-start text-sm font-medium text-blue-600 underline-offset-2 hover:underline dark:text-blue-400"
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
