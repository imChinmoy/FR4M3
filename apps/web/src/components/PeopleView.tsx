import { useEffect, useState } from "react";
import { Check, LoaderCircle, RefreshCw, Users } from "lucide-react";
import {
  ApiError,
  listUsers,
  updateUserRole,
  type AuthUser,
  type UserRole,
} from "../lib/api";

interface PeopleViewProps {
  currentUser: AuthUser;
  onUnauthorized: () => void;
}

type RoleFilter = "all" | UserRole;

const FILTERS: { value: RoleFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "viewer", label: "Viewers" },
  { value: "uploader", label: "Creators" },
  { value: "admin", label: "Admins" },
];

const ROLE_OPTIONS: { value: UserRole; label: string }[] = [
  { value: "viewer", label: "Viewer" },
  { value: "uploader", label: "Creator" },
  { value: "admin", label: "Admin" },
];

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(iso));
}

export function PeopleView({ currentUser, onUnauthorized }: PeopleViewProps) {
  const [filter, setFilter] = useState<RoleFilter>("all");
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);

  async function load(roleFilter: RoleFilter, cursor?: string) {
    if (cursor) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setError(null);

    try {
      const res = await listUsers({
        limit: 50,
        ...(roleFilter !== "all" ? { role: roleFilter } : {}),
        ...(cursor ? { cursor } : {}),
      });
      setUsers((prev) => (cursor ? [...prev, ...res.users] : res.users));
      setNextCursor(res.nextCursor);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(err instanceof ApiError ? err.message : "Couldn't load people right now");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    void load(filter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);

  async function handleRoleChange(target: AuthUser, nextRole: UserRole) {
    if (target.role === nextRole) return;
    if (target.id === currentUser.id && nextRole !== "admin") return;

    setSavingId(target.id);
    setSavedId(null);
    setError(null);

    try {
      const updated = await updateUserRole(target.id, nextRole);
      setUsers((prev) => {
        const mapped = prev.map((u) => (u.id === updated.id ? updated : u));
        return filter === "all" ? mapped : mapped.filter((u) => u.role === filter);
      });
      setSavedId(updated.id);
      window.setTimeout(() => {
        setSavedId((prev) => (prev === updated.id ? null : prev));
      }, 2200);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(err instanceof ApiError ? err.message : "Couldn't update access");
    } finally {
      setSavingId(null);
    }
  }

  const creatorCount = users.filter((u) => u.role === "uploader").length;
  const adminCount = users.filter((u) => u.role === "admin").length;

  return (
    <div className="animate-rise grid grid-cols-12 gap-6">
      {/* Header row */}
      <div className="col-span-12 flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.02em] text-ink sm:text-[32px]">
            People
          </h1>
          <p className="text-[14px] text-ink-secondary">
            Manage who can view, upload, and oversee lectures
          </p>
        </div>

        <button
          type="button"
          onClick={() => void load(filter)}
          disabled={loading}
          className="btn-secondary focus-ring flex h-9 items-center gap-2 rounded-[10px] px-3.5 text-[13px] font-medium"
        >
          <RefreshCw
            size={14}
            strokeWidth={1.5}
            className={loading ? "animate-spin" : ""}
          />
          <span>Refresh</span>
        </button>
      </div>

      {/* Compact stats row */}
      <div className="col-span-12 grid grid-cols-12 gap-4">
        <div className="surface-clay col-span-6 rounded-[16px] p-5 md:col-span-4">
          <p className="text-[13px] text-ink-secondary">Shown</p>
          <p className="mt-2 font-mono text-[28px] leading-none font-medium tabular-nums text-ink">
            {loading ? "—" : users.length}
          </p>
        </div>
        <div className="surface-clay col-span-6 rounded-[16px] p-5 md:col-span-4">
          <p className="text-[13px] text-ink-secondary">Creators</p>
          <p className="mt-2 font-mono text-[28px] leading-none font-medium tabular-nums text-ink">
            {loading ? "—" : creatorCount}
          </p>
        </div>
        <div className="surface-clay col-span-12 rounded-[16px] p-5 md:col-span-4">
          <p className="text-[13px] text-ink-secondary">Admins</p>
          <p className="mt-2 font-mono text-[28px] leading-none font-medium tabular-nums text-ink">
            {loading ? "—" : adminCount}
          </p>
        </div>
      </div>

      {/* Main 12-column directory card */}
      <section className="surface-clay col-span-12 overflow-hidden rounded-[22px]">
        <div className="divider-hairline flex flex-wrap items-center justify-between gap-4 border-b px-6 py-4">
          <div
            role="tablist"
            aria-label="Filter people by access level"
            className="surface-well inline-flex flex-wrap items-center gap-1 rounded-[10px] p-1"
          >
            {FILTERS.map((item) => (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={filter === item.value}
                onClick={() => setFilter(item.value)}
                className={`focus-ring h-8 rounded-[6px] px-3 text-[13px] font-medium transition-[background-color,color,box-shadow] duration-150 ${
                  filter === item.value
                    ? "surface-thumb text-ink"
                    : "text-ink-secondary hover:text-ink"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <p className="text-[12px] text-ink-muted">
            Access updates apply the next time a person refreshes their session
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="divider-hairline border-b bg-danger-soft px-6 py-3 text-[13px] text-danger"
          >
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex min-h-[240px] items-center justify-center gap-2 text-[14px] text-ink-secondary">
            <LoaderCircle size={16} strokeWidth={1.5} className="animate-spin" />
            <span>Loading people</span>
          </div>
        ) : users.length === 0 ? (
          <div className="flex min-h-[220px] flex-col items-center justify-center gap-3 px-6 py-10 text-center">
            <div className="surface-well flex h-11 w-11 items-center justify-center rounded-[12px] text-ink-muted">
              <Users size={18} strokeWidth={1.5} />
            </div>
            <div className="space-y-1">
              <p className="text-[15px] font-medium text-ink">No matching accounts</p>
              <p className="text-[13px] text-ink-secondary">
                Try another filter to see everyone else in your workspace.
              </p>
            </div>
          </div>
        ) : (
          <ul>
            {users.map((person, index) => {
              const isSelf = person.id === currentUser.id;
              const isSaving = savingId === person.id;
              const isSaved = savedId === person.id;

              return (
                <li
                  key={person.id}
                  className={`flex flex-wrap items-center justify-between gap-4 px-6 py-4 ${
                    index > 0 ? "divider-hairline border-t" : ""
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-[15px] font-medium text-ink">{person.email}</p>
                      {isSelf && (
                        <span className="surface-badge rounded-[6px] px-1.5 py-0.5 text-[11px] font-medium text-ink-secondary">
                          You
                        </span>
                      )}
                    </div>
                    <p className="text-[13px] tabular-nums text-ink-secondary">
                      Joined {formatDate(person.createdAt)}
                    </p>
                  </div>

                  <div className="flex items-center gap-3">
                    {isSaving && (
                      <LoaderCircle
                        size={14}
                        strokeWidth={1.5}
                        className="animate-spin text-ink-muted"
                      />
                    )}
                    {isSaved && !isSaving && (
                      <span className="flex items-center gap-1 text-[12px] text-ok">
                        <Check size={13} strokeWidth={1.75} />
                        <span>Saved</span>
                      </span>
                    )}

                    <div
                      role="group"
                      aria-label={`Access level for ${person.email}`}
                      className="surface-well inline-flex items-center gap-1 rounded-[10px] p-1"
                    >
                      {ROLE_OPTIONS.map((opt) => {
                        const active = person.role === opt.value;
                        const lockSelf = isSelf && opt.value !== "admin";
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            disabled={isSaving || lockSelf}
                            title={
                              lockSelf
                                ? "You cannot remove your own admin access"
                                : undefined
                            }
                            onClick={() => void handleRoleChange(person, opt.value)}
                            className={`focus-ring h-7 rounded-[6px] px-2.5 text-[12px] font-medium transition-[background-color,color,box-shadow,opacity] duration-150 ${
                              active
                                ? "surface-thumb text-ink"
                                : lockSelf
                                  ? "cursor-not-allowed text-ink-muted opacity-45"
                                  : "text-ink-secondary hover:text-ink"
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {nextCursor && (
          <div className="divider-hairline flex justify-center border-t px-6 py-4">
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void load(filter, nextCursor)}
              className="btn-secondary focus-ring flex h-9 items-center gap-2 rounded-[10px] px-4 text-[13px] font-medium"
            >
              {loadingMore && (
                <LoaderCircle size={14} strokeWidth={1.5} className="animate-spin" />
              )}
              <span>Load more</span>
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
