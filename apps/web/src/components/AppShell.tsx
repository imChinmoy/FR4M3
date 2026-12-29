import { useEffect, useState } from "react";
import {
  Activity,
  Check,
  ChevronRight,
  Film,
  LayoutGrid,
  List,
  LoaderCircle,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shield,
  User,
  Users,
} from "lucide-react";
import {
  ApiError,
  formatDuration,
  getReadiness,
  listVideos,
  logoutAccount,
  refreshSession,
  roleLabel,
  type AuthUser,
  type ReadinessResponse,
  type Video,
  type VideoStatus,
} from "../lib/api";
import { ActivityView } from "./ActivityView";
import { ConfirmSignOutModal } from "./ConfirmSignOutModal";
import { FrameMark } from "./FrameMark";
import { PeopleView } from "./PeopleView";
import { ThemeToggle } from "./ThemeToggle";
import { UploadModal } from "./UploadModal";
import { UserMenu } from "./UserMenu";
import { VideoDrawer } from "./VideoDrawer";

type Tab = "library" | "activity" | "people" | "account";
type ViewMode = "grid" | "list";
type StatusFilter = "all" | "published" | "processing" | "uploading" | "failed";

interface AppShellProps {
  user: AuthUser;
  onUserUpdated: (user: AuthUser) => void;
  onSignedOut: () => void;
}

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "published", label: "Ready" },
  { value: "processing", label: "Preparing" },
  { value: "uploading", label: "Uploading" },
  { value: "failed", label: "Attention" },
];

function statusMeta(status: VideoStatus): { label: string; dotClass: string } {
  switch (status) {
    case "published":
      return { label: "Ready", dotClass: "bg-ok" };
    case "processing":
      return { label: "Preparing", dotClass: "bg-accent" };
    case "uploading":
      return { label: "Uploading", dotClass: "bg-warn" };
    case "failed":
      return { label: "Needs attention", dotClass: "bg-danger" };
    case "deleting":
      return { label: "Removing", dotClass: "bg-ink-muted" };
    default:
      return { label: "Removed", dotClass: "bg-ink-muted" };
  }
}

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(iso));
}

function roleDescription(role: AuthUser["role"]): string {
  switch (role) {
    case "admin":
      return "You can manage people, update roles, and oversee every lecture.";
    case "uploader":
      return "You can upload lectures, edit details, and track processing.";
    default:
      return "You can browse and watch shared lectures. An admin can enable uploads for your account.";
  }
}

export function AppShell({ user, onUserUpdated, onSignedOut }: AppShellProps) {
  const [tab, setTab] = useState<Tab>("library");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [videos, setVideos] = useState<Video[]>([]);
  const [loadingVideos, setLoadingVideos] = useState(true);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<ReadinessResponse | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [selectedVideo, setSelectedVideo] = useState<Video | null>(null);
  const [query, setQuery] = useState("");

  const canUpload = user.role === "uploader" || user.role === "admin";

  async function loadWorkspace() {
    setLoadingVideos(true);
    setVideoError(null);
    try {
      const [items, health] = await Promise.all([
        listVideos(50),
        getReadiness().catch(() => null),
      ]);
      setVideos(items);
      if (health) setReadiness(health);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSignedOut();
        return;
      }
      setVideoError("Couldn't load your library right now");
    } finally {
      setLoadingVideos(false);
    }
  }

  useEffect(() => {
    void loadWorkspace();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleRefreshSession() {
    setRefreshing(true);
    setRefreshNote(null);
    try {
      const updated = await refreshSession();
      onUserUpdated(updated);
      setRefreshNote("Session refreshed");
      window.setTimeout(() => setRefreshNote(null), 2400);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSignedOut();
        return;
      }
      setRefreshNote("Couldn't refresh session");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleConfirmSignOut() {
    setSigningOut(true);
    try {
      await logoutAccount();
    } catch {
      // Clear local session state even if network hiccups.
    } finally {
      setSigningOut(false);
      setConfirmSignOut(false);
      onSignedOut();
    }
  }

  function handleVideoCreated(created: Video) {
    setVideos((prev) => [created, ...prev.filter((v) => v.id !== created.id)]);
  }

  function handleVideoUpdated(updated: Video) {
    setVideos((prev) => prev.map((v) => (v.id === updated.id ? updated : v)));
    setSelectedVideo(updated);
  }

  const readyCount = videos.filter((v) => v.status === "published").length;
  const activeCount = videos.filter(
    (v) => v.status === "uploading" || v.status === "processing",
  ).length;
  const normalizedQuery = query.trim().toLowerCase();

  const visibleVideos = videos.filter((v) => {
    if (statusFilter !== "all" && v.status !== statusFilter) return false;
    if (!normalizedQuery) return true;
    return (
      v.title.toLowerCase().includes(normalizedQuery) ||
      v.visibility.toLowerCase().includes(normalizedQuery)
    );
  });

  // Gently poll library while any recording is uploading or preparing
  useEffect(() => {
    if (activeCount === 0) return;
    const timer = window.setInterval(() => {
      void listVideos(50)
        .then((items) => setVideos(items))
        .catch(() => undefined);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [activeCount]);

  const navItems: { id: Tab; label: string; icon: typeof Film; show: boolean }[] = [
    { id: "library", label: "Library", icon: Film, show: true },
    { id: "activity", label: "Activity", icon: Activity, show: true },
    { id: "people", label: "People", icon: Users, show: user.role === "admin" },
    { id: "account", label: "Account", icon: User, show: true },
  ];

  return (
    <div className="min-h-screen">
      {/* Floating liquid-glass navbar dock */}
      <div className="sticky top-0 z-30 px-3 pt-3 sm:px-6 sm:pt-4 lg:px-8">
        <header className="surface-nav-dock mx-auto flex h-[60px] max-w-[1400px] items-center justify-between gap-3 rounded-[20px] px-3 sm:px-4">
          {/* Left: Logo + nav */}
          <div className="flex min-w-0 items-center gap-3 sm:gap-5">
            <button
              type="button"
              onClick={() => setTab("library")}
              className="focus-ring flex shrink-0 items-center gap-2.5 rounded-[10px] py-1 pr-1.5"
            >
              <FrameMark size={30} />
              <span className="text-[16px] font-semibold tracking-[-0.02em] text-ink">
                FR4M3
              </span>
            </button>

            <nav
              aria-label="Workspace navigation"
              className="surface-well flex items-center gap-1 rounded-[12px] p-1"
            >
              {navItems
                .filter((item) => item.show)
                .map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTab(item.id)}
                      className={`focus-ring flex h-8 items-center gap-1.5 rounded-[8px] px-2.5 text-[13px] font-medium transition-[background-color,color,box-shadow] duration-150 sm:px-3 ${
                        active
                          ? "surface-thumb text-ink"
                          : "text-ink-secondary hover:text-ink"
                      }`}
                    >
                      <Icon size={15} strokeWidth={1.6} />
                      <span className="hidden md:inline">{item.label}</span>
                      {item.id === "activity" && activeCount > 0 && (
                        <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                      )}
                    </button>
                  );
                })}
            </nav>
          </div>

          {/* Right: Mini profile trigger + theme switch + red-hover sign out */}
          <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
            <UserMenu
              user={user}
              refreshing={refreshing}
              onRefreshSession={() => void handleRefreshSession()}
              onOpenAccount={() => setTab("account")}
              onOpenPeople={() => setTab("people")}
              onRequestSignOut={() => setConfirmSignOut(true)}
            />

            <ThemeToggle />

            <button
              type="button"
              onClick={() => setConfirmSignOut(true)}
              disabled={signingOut}
              className="btn-signout focus-ring flex h-9 items-center gap-2 rounded-full px-3 text-[13px] font-medium"
            >
              <LogOut size={14} strokeWidth={1.6} />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>
      </div>

      {/* Main 12-column content area */}
      <main className="mx-auto max-w-[1400px] px-4 pt-7 pb-12 sm:px-6 lg:px-8">
        {tab === "library" ? (
          <div className="animate-rise grid grid-cols-12 gap-6">
            {/* Page header row */}
            <div className="col-span-12 flex flex-wrap items-end justify-between gap-4">
              <div className="space-y-1">
                <h1 className="text-[28px] leading-[1.12] font-medium tracking-[-0.025em] text-ink sm:text-[34px]">
                  Library
                </h1>
                <p className="text-[14px] text-ink-secondary">
                  Recorded lectures available to your account
                </p>
              </div>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void loadWorkspace()}
                  disabled={loadingVideos}
                  className="btn-secondary focus-ring flex h-9 items-center gap-2 rounded-[12px] px-3.5 text-[13px] font-medium"
                >
                  <RefreshCw
                    size={14}
                    strokeWidth={1.5}
                    className={loadingVideos ? "animate-spin" : ""}
                  />
                  <span>Refresh</span>
                </button>

                {canUpload && videos.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setUploadOpen(true)}
                    className="btn-primary focus-ring flex h-9 items-center gap-1.5 rounded-[12px] px-3.5 text-[13px] font-medium"
                  >
                    <Plus size={15} strokeWidth={1.75} />
                    <span>Upload lecture</span>
                  </button>
                )}
              </div>
            </div>

            {/* Compact stat cards (numbers only) */}
            <div className="col-span-12 grid grid-cols-12 gap-4">
              <div className="surface-clay col-span-6 rounded-[18px] p-5 md:col-span-4">
                <p className="text-[13px] text-ink-secondary">Lectures</p>
                <p className="mt-2 font-mono text-[28px] leading-none font-medium tabular-nums text-ink">
                  {loadingVideos ? "—" : videos.length}
                </p>
              </div>
              <div className="surface-clay col-span-6 rounded-[18px] p-5 md:col-span-4">
                <p className="text-[13px] text-ink-secondary">Ready</p>
                <p className="mt-2 font-mono text-[28px] leading-none font-medium tabular-nums text-ink">
                  {loadingVideos ? "—" : readyCount}
                </p>
              </div>
              <div className="surface-clay col-span-12 rounded-[18px] p-5 md:col-span-4">
                <p className="text-[13px] text-ink-secondary">In progress</p>
                <p className="mt-2 font-mono text-[28px] leading-none font-medium tabular-nums text-ink">
                  {loadingVideos ? "—" : activeCount}
                </p>
              </div>
            </div>

            {/* Primary 8 columns: Recordings card with filters, search, and grid/list toggle */}
            <section className="surface-clay col-span-12 overflow-hidden rounded-[22px] lg:col-span-8">
              <div className="divider-hairline flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4 sm:px-6">
                <div className="flex items-center gap-3">
                  <h2 className="text-[15px] font-medium text-ink">Recordings</h2>
                  <span className="font-mono text-[12px] tabular-nums text-ink-muted">
                    {visibleVideos.length}
                    {normalizedQuery || statusFilter !== "all" ? ` of ${videos.length}` : " total"}
                  </span>
                </div>

                {videos.length > 0 && (
                  <div className="flex w-full items-center gap-2 sm:w-auto">
                    <div className="relative flex-1 sm:w-[200px]">
                      <Search
                        size={14}
                        strokeWidth={1.5}
                        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted"
                      />
                      <input
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search"
                        aria-label="Search recordings"
                        className="field-input h-9 rounded-[10px] pl-8 text-[13px]"
                      />
                    </div>

                    <div
                      role="group"
                      aria-label="Layout mode"
                      className="surface-well inline-flex shrink-0 items-center gap-0.5 rounded-[10px] p-1"
                    >
                      <button
                        type="button"
                        aria-label="Grid view"
                        aria-pressed={viewMode === "grid"}
                        onClick={() => setViewMode("grid")}
                        className={`focus-ring flex h-7 w-7 items-center justify-center rounded-[6px] transition-[background-color,color,box-shadow] duration-150 ${
                          viewMode === "grid"
                            ? "surface-thumb text-ink"
                            : "text-ink-muted hover:text-ink"
                        }`}
                      >
                        <LayoutGrid size={14} strokeWidth={1.6} />
                      </button>
                      <button
                        type="button"
                        aria-label="List view"
                        aria-pressed={viewMode === "list"}
                        onClick={() => setViewMode("list")}
                        className={`focus-ring flex h-7 w-7 items-center justify-center rounded-[6px] transition-[background-color,color,box-shadow] duration-150 ${
                          viewMode === "list"
                            ? "surface-thumb text-ink"
                            : "text-ink-muted hover:text-ink"
                        }`}
                      >
                        <List size={14} strokeWidth={1.6} />
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {videos.length > 0 && (
                <div className="divider-hairline flex flex-wrap items-center gap-1.5 border-b px-5 py-3 sm:px-6">
                  {STATUS_FILTERS.map((f) => {
                    const active = statusFilter === f.value;
                    return (
                      <button
                        key={f.value}
                        type="button"
                        onClick={() => setStatusFilter(f.value)}
                        className={`focus-ring h-7 rounded-full px-3 text-[12px] font-medium transition-[background-color,color,border-color,box-shadow] duration-150 ${
                          active
                            ? "surface-thumb text-ink"
                            : "text-ink-secondary hover:text-ink"
                        }`}
                      >
                        {f.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {loadingVideos ? (
                <div className="flex min-h-[240px] items-center justify-center gap-2 text-[14px] text-ink-secondary">
                  <LoaderCircle size={16} strokeWidth={1.5} className="animate-spin" />
                  <span>Loading library</span>
                </div>
              ) : videoError ? (
                <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 px-6 text-center">
                  <p className="text-[14px] text-danger">{videoError}</p>
                  <button
                    type="button"
                    onClick={() => void loadWorkspace()}
                    className="btn-secondary focus-ring h-9 rounded-[10px] px-4 text-[13px] font-medium"
                  >
                    Try again
                  </button>
                </div>
              ) : videos.length === 0 ? (
                <div className="flex min-h-[280px] flex-col items-center justify-center gap-4 px-6 py-12 text-center">
                  <div className="surface-well flex h-12 w-12 items-center justify-center rounded-[14px] text-ink-muted">
                    <Film size={20} strokeWidth={1.5} />
                  </div>
                  <div className="space-y-1">
                    <p className="text-[15px] font-medium text-ink">No lectures yet</p>
                    <p className="max-w-sm text-[13px] leading-[19px] text-ink-secondary">
                      {canUpload
                        ? "Upload your first recording to prepare it for viewing."
                        : "Once recordings are shared, they will appear here with their readiness status."}
                    </p>
                  </div>
                  {canUpload && (
                    <button
                      type="button"
                      onClick={() => setUploadOpen(true)}
                      className="btn-primary focus-ring flex h-9 items-center gap-1.5 rounded-[12px] px-4 text-[13px] font-medium"
                    >
                      <Plus size={15} strokeWidth={1.75} />
                      <span>Upload lecture</span>
                    </button>
                  )}
                </div>
              ) : visibleVideos.length === 0 ? (
                <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 px-6 text-center">
                  <p className="text-[14px] font-medium text-ink">No matching lectures</p>
                  <p className="text-[13px] text-ink-secondary">
                    Try clearing your search or choosing another status filter.
                  </p>
                </div>
              ) : viewMode === "grid" ? (
                <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 sm:p-6">
                  {visibleVideos.map((video) => {
                    const meta = statusMeta(video.status);
                    return (
                      <button
                        key={video.id}
                        type="button"
                        onClick={() => setSelectedVideo(video)}
                        className="surface-well focus-ring group flex flex-col overflow-hidden rounded-[16px] p-2.5 text-left transition-[transform,border-color,box-shadow] duration-150 hover:border-[var(--hairline-strong)] active:scale-[0.99]"
                      >
                        <div className="relative flex aspect-[16/9] w-full flex-col justify-between overflow-hidden rounded-[10px] border border-white/10 bg-[#18181b] p-3">
                          <span className="pointer-events-none absolute top-2 left-2 h-2 w-2 rounded-tl-[2px] border-t border-l border-white/25" />
                          <span className="pointer-events-none absolute top-2 right-2 h-2 w-2 rounded-tr-[2px] border-t border-r border-white/25" />
                          <span className="pointer-events-none absolute bottom-2 left-2 h-2 w-2 rounded-bl-[2px] border-b border-l border-white/25" />
                          <span className="pointer-events-none absolute right-2 bottom-2 h-2 w-2 rounded-br-[2px] border-r border-b border-white/25" />

                          <div className="flex items-center justify-between text-[11px] text-white/65">
                            <span className="inline-flex items-center gap-1.5">
                              <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                              {meta.label}
                            </span>
                            {video.durationSeconds != null && (
                              <span className="font-mono tabular-nums text-white/60">
                                {formatDuration(video.durationSeconds)}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center justify-center">
                            <div className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-white/10 text-white transition-transform duration-200 group-hover:scale-105">
                              {video.status === "published" ? (
                                <Play size={14} strokeWidth={1.6} className="translate-x-[1px]" />
                              ) : video.status === "processing" ? (
                                <LoaderCircle size={14} strokeWidth={1.6} className="animate-spin" />
                              ) : (
                                <Film size={14} strokeWidth={1.6} />
                              )}
                            </div>
                          </div>

                          <span className="text-[10px] text-white/45">
                            {video.visibility.charAt(0).toUpperCase() + video.visibility.slice(1)}
                          </span>
                        </div>

                        <div className="px-1.5 pt-3 pb-1">
                          <p className="truncate text-[14px] font-medium text-ink">
                            {video.title}
                          </p>
                          <p className="mt-0.5 text-[12px] tabular-nums text-ink-secondary">
                            {formatDate(video.createdAt)}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <ul>
                  {visibleVideos.map((video, index) => {
                    const meta = statusMeta(video.status);
                    return (
                      <li
                        key={video.id}
                        className={index > 0 ? "divider-hairline border-t" : ""}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedVideo(video)}
                          className="row-hover focus-ring flex w-full items-center justify-between gap-4 px-6 py-4 text-left transition-colors duration-150"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <p className="truncate text-[15px] font-medium text-ink">
                              {video.title}
                            </p>
                            <p className="text-[13px] text-ink-secondary">
                              {video.visibility.charAt(0).toUpperCase() + video.visibility.slice(1)}{" "}
                              · <span className="tabular-nums">{formatDate(video.createdAt)}</span>
                            </p>
                          </div>

                          <div className="flex shrink-0 items-center gap-3">
                            <span className="flex items-center gap-2 text-[13px] text-ink-secondary">
                              <span className={`h-2 w-2 rounded-full ${meta.dotClass}`} />
                              <span>{meta.label}</span>
                            </span>
                            <ChevronRight size={15} strokeWidth={1.5} className="text-ink-muted" />
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* Right 4 columns: Account summary + service status */}
            <aside className="col-span-12 space-y-6 lg:col-span-4">
              <div className="surface-glass-clay rounded-[22px] p-6">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="text-[13px] text-ink-secondary">Signed in as</p>
                    <p className="truncate text-[15px] font-medium text-ink">{user.email}</p>
                  </div>
                  <span className="surface-badge rounded-full px-2.5 py-1 text-[12px] font-medium text-ink">
                    {roleLabel(user.role)}
                  </span>
                </div>

                <p className="mt-4 text-[13px] leading-[19px] text-ink-secondary">
                  {roleDescription(user.role)}
                </p>

                <div className="mt-5 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleRefreshSession()}
                    disabled={refreshing}
                    className="btn-secondary focus-ring flex h-9 flex-1 items-center justify-center gap-2 rounded-[12px] px-3 text-[13px] font-medium"
                  >
                    {refreshing ? (
                      <LoaderCircle size={14} strokeWidth={1.5} className="animate-spin" />
                    ) : (
                      <RefreshCw size={14} strokeWidth={1.5} />
                    )}
                    <span>Refresh session</span>
                  </button>
                </div>

                {refreshNote && (
                  <p className="mt-3 flex items-center gap-1.5 text-[12px] text-ok">
                    <Check size={14} strokeWidth={1.75} />
                    <span>{refreshNote}</span>
                  </p>
                )}
              </div>

              <div className="surface-clay rounded-[22px] p-6">
                <h2 className="text-[15px] font-medium text-ink">Service status</h2>
                <ul className="mt-4 space-y-3 text-[13px]">
                  <li className="flex items-center justify-between">
                    <span className="text-ink-secondary">Database</span>
                    <span className="flex items-center gap-2 text-ink">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          readiness?.checks.postgres === "ok" ? "bg-ok" : "bg-ink-muted"
                        }`}
                      />
                      {readiness?.checks.postgres === "ok" ? "Online" : "Checking"}
                    </span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-ink-secondary">Queue</span>
                    <span className="flex items-center gap-2 text-ink">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          readiness?.checks.rabbitmq === "ok" ? "bg-ok" : "bg-ink-muted"
                        }`}
                      />
                      {readiness?.checks.rabbitmq === "ok" ? "Online" : "Checking"}
                    </span>
                  </li>
                </ul>
              </div>
            </aside>
          </div>
        ) : tab === "activity" ? (
          <ActivityView
            videos={videos}
            loading={loadingVideos}
            onRefresh={() => void loadWorkspace()}
            onSelectVideo={(v) => setSelectedVideo(v)}
          />
        ) : tab === "people" && user.role === "admin" ? (
          <PeopleView currentUser={user} onUnauthorized={onSignedOut} />
        ) : (
          <div className="animate-rise grid grid-cols-12 gap-6">
            <div className="col-span-12 space-y-1">
              <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.025em] text-ink sm:text-[34px]">
                Account
              </h1>
              <p className="text-[14px] text-ink-secondary">
                Your profile, access level, and current session
              </p>
            </div>

            <section className="surface-clay col-span-12 rounded-[22px] p-6 sm:p-8 lg:col-span-8">
              <dl>
                <div className="grid grid-cols-12 gap-4 pb-4">
                  <dt className="col-span-4 text-[13px] text-ink-secondary">Email</dt>
                  <dd className="col-span-8 text-[15px] font-medium text-ink">{user.email}</dd>
                </div>
                <div className="divider-hairline grid grid-cols-12 gap-4 border-t py-4">
                  <dt className="col-span-4 text-[13px] text-ink-secondary">Access</dt>
                  <dd className="col-span-8 space-y-1">
                    <span className="inline-flex items-center gap-1.5 text-[15px] font-medium text-ink">
                      <Shield size={15} strokeWidth={1.5} className="text-ink-muted" />
                      {roleLabel(user.role)}
                    </span>
                    <p className="text-[13px] text-ink-secondary">{roleDescription(user.role)}</p>
                  </dd>
                </div>
                <div className="divider-hairline grid grid-cols-12 gap-4 border-t py-4">
                  <dt className="col-span-4 text-[13px] text-ink-secondary">Joined</dt>
                  <dd className="col-span-8 text-[15px] tabular-nums text-ink">
                    {formatDate(user.createdAt)}
                  </dd>
                </div>
                <div className="divider-hairline grid grid-cols-12 gap-4 border-t pt-4">
                  <dt className="col-span-4 text-[13px] text-ink-secondary">Account ID</dt>
                  <dd className="col-span-8 truncate font-mono text-[13px] text-ink-secondary">
                    {user.id}
                  </dd>
                </div>
              </dl>

              <div className="divider-hairline mt-8 flex flex-wrap items-center gap-3 border-t pt-6">
                <button
                  type="button"
                  onClick={() => void handleRefreshSession()}
                  disabled={refreshing}
                  className="btn-secondary focus-ring flex h-10 items-center gap-2 rounded-[12px] px-4 text-[14px] font-medium"
                >
                  {refreshing ? (
                    <LoaderCircle size={15} strokeWidth={1.5} className="animate-spin" />
                  ) : (
                    <RefreshCw size={15} strokeWidth={1.5} />
                  )}
                  <span>Refresh session</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmSignOut(true)}
                  disabled={signingOut}
                  className="btn-signout focus-ring flex h-10 items-center gap-2 rounded-[12px] px-4 text-[14px] font-medium"
                >
                  <LogOut size={15} strokeWidth={1.5} />
                  <span>Sign out</span>
                </button>
                {refreshNote && (
                  <span className="flex items-center gap-1.5 text-[13px] text-ok">
                    <Check size={14} strokeWidth={1.75} />
                    <span>{refreshNote}</span>
                  </span>
                )}
              </div>
            </section>

            <aside className="surface-glass-clay col-span-12 h-fit rounded-[22px] p-6 lg:col-span-4">
              <h2 className="text-[15px] font-medium text-ink">Service status</h2>
              <ul className="mt-4 space-y-3 text-[13px]">
                <li className="flex items-center justify-between">
                  <span className="text-ink-secondary">Database</span>
                  <span className="flex items-center gap-2 text-ink">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        readiness?.checks.postgres === "ok" ? "bg-ok" : "bg-ink-muted"
                      }`}
                    />
                    {readiness?.checks.postgres === "ok" ? "Online" : "Checking"}
                  </span>
                </li>
                <li className="flex items-center justify-between">
                  <span className="text-ink-secondary">Queue</span>
                  <span className="flex items-center gap-2 text-ink">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        readiness?.checks.rabbitmq === "ok" ? "bg-ok" : "bg-ink-muted"
                      }`}
                    />
                    {readiness?.checks.rabbitmq === "ok" ? "Online" : "Checking"}
                  </span>
                </li>
              </ul>
            </aside>
          </div>
        )}
      </main>

      <UploadModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onUploaded={handleVideoCreated}
      />

      <VideoDrawer
        video={selectedVideo}
        currentUser={user}
        onClose={() => setSelectedVideo(null)}
        onUpdated={handleVideoUpdated}
      />

      <ConfirmSignOutModal
        open={confirmSignOut}
        email={user.email}
        signingOut={signingOut}
        onCancel={() => setConfirmSignOut(false)}
        onConfirm={() => void handleConfirmSignOut()}
      />
    </div>
  );
}
