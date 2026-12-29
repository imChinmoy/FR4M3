import { useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  ChevronRight,
  Clock,
  Film,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import {
  formatDuration,
  getVideoProcessing,
  type ProcessingStatus,
  type Video,
  type VideoStatus,
} from "../lib/api";

interface ActivityViewProps {
  videos: Video[];
  loading: boolean;
  onRefresh: () => void;
  onSelectVideo: (video: Video) => void;
}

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

export function ActivityView({
  videos,
  loading,
  onRefresh,
  onSelectVideo,
}: ActivityViewProps) {
  const [details, setDetails] = useState<Record<string, ProcessingStatus>>({});
  const [fetching, setFetching] = useState(false);

  async function loadDetails() {
    if (videos.length === 0) {
      setDetails({});
      return;
    }
    setFetching(true);
    try {
      const entries = await Promise.all(
        videos.slice(0, 15).map(async (v) => {
          try {
            const data = await getVideoProcessing(v.id);
            return [v.id, data] as const;
          } catch {
            return null;
          }
        }),
      );
      const next: Record<string, ProcessingStatus> = {};
      for (const entry of entries) {
        if (entry) next[entry[0]] = entry[1];
      }
      setDetails(next);
    } finally {
      setFetching(false);
    }
  }

  useEffect(() => {
    void loadDetails();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videos.length]);

  const counts = {
    uploading: videos.filter((v) => v.status === "uploading").length,
    processing: videos.filter((v) => v.status === "processing").length,
    published: videos.filter((v) => v.status === "published").length,
    failed: videos.filter((v) => v.status === "failed").length,
  };

  return (
    <div className="animate-rise grid grid-cols-12 gap-6">
      <div className="col-span-12 flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.025em] text-ink sm:text-[34px]">
            Activity
          </h1>
          <p className="text-[14px] text-ink-secondary">
            Live readiness across your recorded lectures
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            onRefresh();
            void loadDetails();
          }}
          disabled={loading || fetching}
          className="btn-secondary focus-ring flex h-9 items-center gap-2 rounded-[12px] px-3.5 text-[13px] font-medium"
        >
          <RefreshCw
            size={14}
            strokeWidth={1.5}
            className={loading || fetching ? "animate-spin" : ""}
          />
          <span>Refresh</span>
        </button>
      </div>

      {/* 4 compact stage counts */}
      <div className="col-span-12 grid grid-cols-12 gap-4">
        {[
          { label: "Uploading", value: counts.uploading, dot: "bg-warn" },
          { label: "Preparing", value: counts.processing, dot: "bg-accent" },
          { label: "Ready", value: counts.published, dot: "bg-ok" },
          { label: "Needs attention", value: counts.failed, dot: "bg-danger" },
        ].map((item) => (
          <div
            key={item.label}
            className="surface-clay col-span-6 rounded-[18px] p-5 lg:col-span-3"
          >
            <div className="flex items-center gap-2 text-[13px] text-ink-secondary">
              <span className={`h-2 w-2 rounded-full ${item.dot}`} />
              <span>{item.label}</span>
            </div>
            <p className="mt-2.5 font-mono text-[28px] leading-none font-medium tabular-nums text-ink">
              {loading ? "—" : item.value}
            </p>
          </div>
        ))}
      </div>

      {/* Pipeline timeline list */}
      <section className="surface-clay col-span-12 overflow-hidden rounded-[22px]">
        <div className="divider-hairline flex items-center justify-between border-b px-6 py-4">
          <div className="flex items-center gap-2">
            <Activity size={15} strokeWidth={1.5} className="text-ink-muted" />
            <h2 className="text-[15px] font-medium text-ink">Readiness queue</h2>
          </div>
          <span className="font-mono text-[12px] tabular-nums text-ink-muted">
            {videos.length} tracked
          </span>
        </div>

        {loading ? (
          <div className="flex min-h-[240px] items-center justify-center gap-2 text-[14px] text-ink-secondary">
            <LoaderCircle size={16} strokeWidth={1.5} className="animate-spin" />
            <span>Loading activity</span>
          </div>
        ) : videos.length === 0 ? (
          <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 px-6 py-12 text-center">
            <div className="surface-well flex h-12 w-12 items-center justify-center rounded-[14px] text-ink-muted">
              <Clock size={20} strokeWidth={1.5} />
            </div>
            <div className="space-y-1">
              <p className="text-[15px] font-medium text-ink">No recent activity</p>
              <p className="max-w-sm text-[13px] leading-[19px] text-ink-secondary">
                Upload a lecture to watch its progress from upload through ready to stream.
              </p>
            </div>
          </div>
        ) : (
          <ul>
            {videos.map((video, idx) => {
              const info = details[video.id];
              const status = info?.videoStatus ?? video.status;
              const meta = statusMeta(status);
              const latestJob = info?.jobs[0];
              const renditions = info?.renditions ?? [];

              return (
                <li
                  key={video.id}
                  className={idx > 0 ? "divider-hairline border-t" : ""}
                >
                  <button
                    type="button"
                    onClick={() => onSelectVideo(video)}
                    className="row-hover focus-ring flex w-full flex-wrap items-center justify-between gap-4 px-6 py-4 text-left transition-colors duration-150"
                  >
                    <div className="flex min-w-0 items-center gap-3.5">
                      <div className="surface-well flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] text-ink-secondary">
                        {status === "published" ? (
                          <CheckCircle2 size={17} strokeWidth={1.5} className="text-ok" />
                        ) : status === "processing" ? (
                          <LoaderCircle
                            size={17}
                            strokeWidth={1.5}
                            className="animate-spin text-accent"
                          />
                        ) : (
                          <Film size={17} strokeWidth={1.5} />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-[15px] font-medium text-ink">
                          {video.title}
                        </p>
                        <p className="text-[13px] text-ink-secondary">
                          {latestJob
                            ? `Attempt ${latestJob.attempts} of ${latestJob.maxAttempts}`
                            : status === "uploading"
                              ? "Waiting for upload completion"
                              : "Ready to inspect"}
                          {info?.durationSeconds != null && (
                            <>
                              {" · "}
                              <span className="font-mono tabular-nums">
                                {formatDuration(info.durationSeconds)}
                              </span>
                            </>
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      {renditions.length > 0 && (
                        <div className="hidden items-center gap-1.5 sm:flex">
                          {renditions.map((r) => (
                            <span
                              key={r.rendition}
                              className="surface-badge rounded-[6px] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-ink-secondary"
                            >
                              {r.height}p
                            </span>
                          ))}
                        </div>
                      )}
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
    </div>
  );
}
