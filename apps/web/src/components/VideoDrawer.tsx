import { useEffect, useState, type FormEvent } from "react";
import { Check, Film, LoaderCircle, Play, RefreshCw, Trash2, X } from "lucide-react";
import {
  ApiError,
  deleteVideo,
  formatDuration,
  getVideoProcessing,
  updateVideo,
  type AuthUser,
  type ProcessingStatus,
  type Video,
  type VideoStatus,
  type VideoVisibility,
} from "../lib/api";

interface VideoDrawerProps {
  video: Video | null;
  currentUser: AuthUser;
  onClose: () => void;
  onUpdated: (video: Video) => void;
}

const VISIBILITY_OPTIONS: { value: VideoVisibility; label: string }[] = [
  { value: "private", label: "Private" },
  { value: "unlisted", label: "Unlisted" },
  { value: "public", label: "Public" },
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

export function VideoDrawer({ video, currentUser, onClose, onUpdated }: VideoDrawerProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<VideoVisibility>("private");
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [processing, setProcessing] = useState<ProcessingStatus | null>(null);
  const [loadingProc, setLoadingProc] = useState(false);

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function fetchProcessing(currentVideo: Video, syncParent = true) {
    setLoadingProc(true);
    try {
      const data = await getVideoProcessing(currentVideo.id);
      setProcessing(data);
      if (
        syncParent &&
        (data.videoStatus !== currentVideo.status ||
          data.durationSeconds !== currentVideo.durationSeconds ||
          data.publishedVersion !== currentVideo.publishedVersion)
      ) {
        onUpdated({
          ...currentVideo,
          status: data.videoStatus,
          durationSeconds: data.durationSeconds,
          publishedVersion: data.publishedVersion,
        });
      }
    } catch {
      // Keep last known processing snapshot.
    } finally {
      setLoadingProc(false);
    }
  }

  useEffect(() => {
    if (!video) {
      setProcessing(null);
      return;
    }
    setTitle(video.title);
    setDescription(video.description ?? "");
    setVisibility(video.visibility);
    setSaveNote(null);
    setError(null);
    setConfirmDelete(false);
    void fetchProcessing(video, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video?.id]);

  // Auto-poll live readiness while uploading or preparing
  useEffect(() => {
    if (!video) return;
    const status = processing?.videoStatus ?? video.status;
    if (status !== "uploading" && status !== "processing") return;

    const timer = window.setInterval(() => {
      void fetchProcessing(video, true);
    }, 4000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video?.id, processing?.videoStatus, video?.status]);

  if (!video) return null;

  const liveStatus = processing?.videoStatus ?? video.status;
  const liveDuration = processing?.durationSeconds ?? video.durationSeconds;
  const canEdit = currentUser.role === "admin" || currentUser.id === video.ownerId;
  const canDelete = canEdit && (liveStatus === "published" || liveStatus === "failed");
  const meta = statusMeta(liveStatus);
  const renditions = processing?.renditions ?? [];

  const uploadedDone = liveStatus !== "uploading";
  const preparingDone = liveStatus === "published";
  const isPreparing = liveStatus === "processing";

  async function handleSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!video) return;
    setError(null);
    setSaveNote(null);

    if (!title.trim()) {
      setError("Title cannot be empty");
      return;
    }

    setSaving(true);
    try {
      const updated = await updateVideo(video.id, {
        title: title.trim(),
        description: description.trim() ? description.trim() : null,
        visibility,
      });
      onUpdated(updated);
      setSaveNote("Changes saved");
      window.setTimeout(() => setSaveNote(null), 2400);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save changes");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!video) return;
    setDeleting(true);
    setError(null);
    try {
      const updated = await deleteVideo(video.id);
      onUpdated(updated);
      setConfirmDelete(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't remove lecture");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div
      className="animate-fade fixed inset-0 z-40 flex justify-end bg-black/30 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Lecture details"
        className="surface-clay animate-drawer divider-hairline flex h-full w-full max-w-[460px] flex-col overflow-y-auto border-l p-6"
      >
        {/* Header */}
        <div className="divider-hairline flex items-start justify-between gap-4 border-b pb-5">
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 text-[12px] text-ink-secondary">
              <span className={`h-2 w-2 rounded-full ${meta.dotClass}`} />
              <span>{meta.label}</span>
              <span>·</span>
              <span className="tabular-nums">{formatDate(video.createdAt)}</span>
            </div>
            <h2 className="truncate text-[20px] leading-[1.2] font-medium tracking-[-0.015em] text-ink">
              {video.title}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close lecture details"
            className="focus-ring flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] text-ink-muted transition-colors duration-150 hover:text-ink"
          >
            <X size={18} strokeWidth={1.5} />
          </button>
        </div>

        {/* Screening preview frame */}
        <section className="divider-hairline border-b py-5">
          <div className="rounded-[16px] bg-[#141416] p-3 shadow-[0_14px_30px_rgba(0,0,0,0.22),inset_0_1px_0_rgba(255,255,255,0.08)]">
            <div className="relative flex aspect-[16/9] flex-col justify-between overflow-hidden rounded-[10px] border border-white/10 bg-[#1b1b1f] p-4">
              <span className="pointer-events-none absolute top-2.5 left-2.5 h-2.5 w-2.5 rounded-tl-[2px] border-t border-l border-white/25" />
              <span className="pointer-events-none absolute top-2.5 right-2.5 h-2.5 w-2.5 rounded-tr-[2px] border-t border-r border-white/25" />
              <span className="pointer-events-none absolute bottom-2.5 left-2.5 h-2.5 w-2.5 rounded-bl-[2px] border-b border-l border-white/25" />
              <span className="pointer-events-none absolute right-2.5 bottom-2.5 h-2.5 w-2.5 rounded-br-[2px] border-r border-b border-white/25" />

              <div className="flex items-center justify-between text-[11px] text-white/60">
                <span className="inline-flex items-center gap-1.5">
                  <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                  {meta.label}
                </span>
                <span className="font-mono tabular-nums text-white/55">
                  {formatDuration(liveDuration)}
                </span>
              </div>

              <div className="flex flex-col items-center justify-center gap-2 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white/90">
                  {liveStatus === "published" ? (
                    <Play size={15} strokeWidth={1.5} className="translate-x-[1px]" />
                  ) : isPreparing ? (
                    <LoaderCircle size={16} strokeWidth={1.5} className="animate-spin" />
                  ) : (
                    <Film size={16} strokeWidth={1.5} />
                  )}
                </div>
                <p className="max-w-[240px] text-[12px] leading-[17px] text-white/65">
                  {liveStatus === "published"
                    ? "Ready for streaming once playback links are connected"
                    : liveStatus === "processing"
                      ? "Preparing qualities for every screen"
                      : liveStatus === "failed"
                        ? "Something stopped processing this lecture"
                        : "Waiting for the recording upload"}
                </p>
              </div>

              <div className="flex items-center justify-between">
                <div className="flex flex-wrap gap-1.5">
                  {renditions.map((r) => (
                    <span
                      key={r.rendition}
                      className="rounded-[4px] border border-white/15 bg-white/8 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-white/75"
                    >
                      {r.height}p
                    </span>
                  ))}
                </div>
                {(liveStatus === "uploading" || liveStatus === "processing") && (
                  <span className="text-[10px] text-white/45">Auto-updating</span>
                )}
              </div>
            </div>
          </div>

          {/* 3-step live readiness stepper */}
          <div className="mt-4 grid grid-cols-3 gap-2">
            {[
              { label: "Uploaded", done: uploadedDone, active: liveStatus === "uploading" },
              { label: "Preparing", done: preparingDone, active: isPreparing },
              { label: "Ready", done: preparingDone, active: false },
            ].map((step) => (
              <div
                key={step.label}
                className="surface-well flex items-center justify-between rounded-[10px] px-3 py-2"
              >
                <span
                  className={`text-[12px] font-medium ${
                    step.done || step.active ? "text-ink" : "text-ink-muted"
                  }`}
                >
                  {step.label}
                </span>
                {step.done ? (
                  <Check size={13} strokeWidth={1.75} className="text-ok" />
                ) : step.active ? (
                  <LoaderCircle size={13} strokeWidth={1.5} className="animate-spin text-accent" />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-ink-muted/40" />
                )}
              </div>
            ))}
          </div>

          {/* Manual refresh + job details */}
          <div className="mt-4 flex items-center justify-between">
            <span className="text-[12px] text-ink-secondary">
              {processing?.jobs.length
                ? `Attempt ${processing.jobs[0]?.attempts ?? 0} of ${processing.jobs[0]?.maxAttempts ?? 3}`
                : "No jobs yet"}
            </span>
            <button
              type="button"
              onClick={() => void fetchProcessing(video, true)}
              disabled={loadingProc}
              className="focus-ring inline-flex items-center gap-1.5 rounded-[6px] px-2 py-1 text-[12px] text-ink-secondary transition-colors hover:text-ink"
            >
              <RefreshCw
                size={12}
                strokeWidth={1.5}
                className={loadingProc ? "animate-spin" : ""}
              />
              <span>Refresh status</span>
            </button>
          </div>
        </section>

        {/* Edit metadata */}
        <form onSubmit={handleSave} className="flex flex-1 flex-col gap-4 py-5">
          <div className="space-y-1.5">
            <label htmlFor="detail-title" className="block text-[13px] font-medium text-ink">
              Title
            </label>
            <input
              id="detail-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={!canEdit || saving}
              className="field-input"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="detail-desc" className="block text-[13px] font-medium text-ink">
              Description
            </label>
            <textarea
              id="detail-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={!canEdit || saving}
              placeholder="Optional lecture notes"
              className="field-input field-textarea"
            />
          </div>

          <div className="space-y-1.5">
            <span className="block text-[13px] font-medium text-ink">Visibility</span>
            <div className="surface-well grid grid-cols-3 gap-1 rounded-[12px] p-1">
              {VISIBILITY_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  disabled={!canEdit || saving}
                  onClick={() => setVisibility(opt.value)}
                  className={`focus-ring h-8 rounded-[8px] text-[13px] font-medium transition-[background-color,color,box-shadow] duration-150 ${
                    visibility === opt.value
                      ? "surface-thumb text-ink"
                      : "text-ink-secondary hover:text-ink"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-[12px] bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger"
            >
              {error}
            </div>
          )}

          {saveNote && (
            <p className="flex items-center gap-1.5 text-[13px] text-ok">
              <Check size={14} strokeWidth={1.75} />
              <span>{saveNote}</span>
            </p>
          )}

          {canEdit && (
            <button
              type="submit"
              disabled={saving}
              className="btn-primary focus-ring flex h-10 w-full items-center justify-center gap-2 rounded-[10px] text-[14px] font-medium"
            >
              {saving && <LoaderCircle size={15} strokeWidth={1.75} className="animate-spin" />}
              <span>{saving ? "Saving" : "Save changes"}</span>
            </button>
          )}

          <div className="divider-hairline mt-auto border-t pt-5">
            <div className="space-y-2">
              <p className="text-[12px] text-ink-muted">
                Lecture ID: <span className="font-mono">{video.id}</span>
              </p>

              {canDelete && !confirmDelete && (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="btn-danger focus-ring flex h-9 items-center gap-2 rounded-[10px] px-3.5 text-[13px] font-medium"
                >
                  <Trash2 size={14} strokeWidth={1.5} />
                  <span>Remove lecture</span>
                </button>
              )}

              {canDelete && confirmDelete && (
                <div className="surface-well space-y-3 rounded-[12px] p-3.5">
                  <p className="text-[13px] text-ink">
                    Remove this lecture from your library?
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleDelete()}
                      disabled={deleting}
                      className="btn-danger focus-ring flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[13px] font-medium"
                    >
                      {deleting && (
                        <LoaderCircle size={13} strokeWidth={1.75} className="animate-spin" />
                      )}
                      <span>Confirm remove</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      disabled={deleting}
                      className="btn-secondary focus-ring h-8 rounded-[8px] px-3 text-[13px] font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {canEdit && !canDelete && (
                <p className="text-[12px] text-ink-muted">
                  Lectures can be removed once they are ready or need attention.
                </p>
              )}
            </div>
          </div>
        </form>
      </aside>
    </div>
  );
}
