import { useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import { Check, Film, LoaderCircle, Upload, X } from "lucide-react";
import {
  abortUploadSession,
  ApiError,
  completeDirectSignedUpload,
  completeUploadSession,
  createVideo,
  formatBytes,
  presignUploadParts,
  startUploadSession,
  uploadDirectSignedWithProgress,
  uploadPartWithProgress,
  type UploadedPart,
  type Video,
  type VideoVisibility,
} from "../lib/api";

interface UploadModalProps {
  open: boolean;
  onClose: () => void;
  onUploaded: (video: Video) => void;
}

type Stage = "form" | "creating" | "uploading" | "finishing" | "done" | "error";

const VISIBILITY_OPTIONS: { value: VideoVisibility; label: string }[] = [
  { value: "private", label: "Private" },
  { value: "unlisted", label: "Unlisted" },
  { value: "public", label: "Public" },
];

export function UploadModal({ open, onClose, onUploaded }: UploadModalProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeSessionRef = useRef<{ videoId: string; uploadId: string } | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<VideoVisibility>("private");
  const [consent, setConsent] = useState(false);
  const [stage, setStage] = useState<Stage>("form");
  const [progressBytes, setProgressBytes] = useState(0);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const busy = stage === "creating" || stage === "uploading" || stage === "finishing";
  const pct =
    file && file.size > 0
      ? Math.min(100, Math.round((progressBytes / file.size) * 100))
      : 0;

  function pickFile(next: File | null) {
    if (!next) return;
    setFile(next);
    setError(null);
    if (!title.trim()) {
      const cleanName = next.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
      setTitle(cleanName);
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    pickFile(e.target.files?.[0] ?? null);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (busy) return;
    pickFile(e.dataTransfer.files?.[0] ?? null);
  }

  function resetAndClose() {
    setFile(null);
    setTitle("");
    setDescription("");
    setVisibility("private");
    setConsent(false);
    setStage("form");
    setProgressBytes(0);
    setError(null);
    activeSessionRef.current = null;
    abortRef.current = null;
    onClose();
  }

  async function handleCancelUpload() {
    abortRef.current?.abort();
    const session = activeSessionRef.current;
    if (session) {
      await abortUploadSession(session.videoId, session.uploadId).catch(() => undefined);
      activeSessionRef.current = null;
    }
    setStage("form");
    setProgressBytes(0);
    setError("Upload cancelled");
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    if (!file) {
      setError("Choose a video file to upload");
      return;
    }
    if (!title.trim()) {
      setError("Add a title for this lecture");
      return;
    }
    if (!consent) {
      setError("Confirm you have permission to share this recording");
      return;
    }

    const contentType = file.type || "video/mp4";
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      setStage("creating");
      const video = await createVideo({
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        visibility,
        consentConfirmed: true,
      });

      const session = await startUploadSession(video.id, {
        expectedSizeBytes: file.size,
        contentType,
        initialPartCount: 10,
      });

      activeSessionRef.current = { videoId: video.id, uploadId: session.uploadId };
      setStage("uploading");

      const idempotencyKey =
        typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

      if (session.strategy === "direct_signed") {
        if (!session.uploadUrl || !session.fields) {
          throw new Error("Missing upload destination from server");
        }
        const uploaded = await uploadDirectSignedWithProgress({
          url: session.uploadUrl,
          fields: session.fields,
          file,
          signal: controller.signal,
          onProgress: (loaded) => setProgressBytes(loaded),
        });
        setProgressBytes(file.size);
        setStage("finishing");
        await completeDirectSignedUpload(video.id, session.uploadId, idempotencyKey, uploaded);
      } else {
        if (!session.partSizeBytes || !session.totalParts) {
          throw new Error("Incomplete upload session details");
        }

        const urlMap = new Map<number, string>();
        for (const p of session.parts ?? []) {
          urlMap.set(p.partNumber, p.url);
        }

        const uploadedParts: UploadedPart[] = [];
        let completedBytes = 0;

        for (let partNumber = 1; partNumber <= session.totalParts; partNumber++) {
          if (!urlMap.has(partNumber)) {
            const batchEnd = Math.min(session.totalParts, partNumber + 9);
            const numbers: number[] = [];
            for (let n = partNumber; n <= batchEnd; n++) numbers.push(n);
            const fresh = await presignUploadParts(video.id, session.uploadId, numbers);
            for (const item of fresh) urlMap.set(item.partNumber, item.url);
          }

          const url = urlMap.get(partNumber);
          if (!url) throw new Error("Missing upload address for part " + partNumber);

          const start = (partNumber - 1) * session.partSizeBytes;
          const end = Math.min(file.size, start + session.partSizeBytes);
          const chunk = file.slice(start, end);

          const etag = await uploadPartWithProgress({
            url,
            chunk,
            contentType,
            signal: controller.signal,
            onProgress: (loaded) => {
              setProgressBytes(completedBytes + loaded);
            },
          });

          completedBytes += chunk.size;
          setProgressBytes(completedBytes);
          uploadedParts.push({ partNumber, etag });
        }

        setStage("finishing");
        await completeUploadSession(video.id, session.uploadId, uploadedParts, idempotencyKey);
      }

      activeSessionRef.current = null;
      setStage("done");
      onUploaded({ ...video, status: "processing" });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      setStage("error");
      if (err instanceof ApiError) {
        setError(err.message);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError("Upload didn't finish. Please try again");
      }
    }
  }

  return (
    <div
      className="animate-fade fixed inset-0 z-40 flex items-center justify-center bg-black/35 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
    >
      <div className="surface-clay animate-rise w-full max-w-[540px] rounded-[24px] p-6 sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <h2
              id="upload-modal-title"
              className="text-[20px] leading-[1.2] font-medium tracking-[-0.015em] text-ink"
            >
              Upload lecture
            </h2>
            <p className="text-[13px] text-ink-secondary">
              Send a recording straight to storage and queue it for viewing
            </p>
          </div>
          <button
            type="button"
            onClick={busy ? undefined : resetAndClose}
            disabled={busy}
            aria-label="Close upload dialog"
            className="focus-ring flex h-8 w-8 items-center justify-center rounded-[8px] text-ink-muted transition-colors duration-150 hover:text-ink disabled:opacity-40"
          >
            <X size={18} strokeWidth={1.5} />
          </button>
        </div>

        {stage === "done" ? (
          <div className="mt-6 space-y-6">
            <div className="surface-well flex items-center gap-3 rounded-[14px] p-4">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ok-soft text-ok">
                <Check size={18} strokeWidth={1.75} />
              </div>
              <div className="min-w-0">
                <p className="truncate text-[15px] font-medium text-ink">{title}</p>
                <p className="text-[13px] text-ink-secondary">
                  Upload complete. Now queued to prepare for streaming
                </p>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={resetAndClose}
                className="btn-primary focus-ring h-10 rounded-[10px] px-5 text-[14px] font-medium"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {/* Dropzone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                if (!busy) setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              onClick={() => !busy && inputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && !busy) {
                  e.preventDefault();
                  inputRef.current?.click();
                }
              }}
              className={`surface-well focus-ring flex cursor-pointer items-center gap-4 rounded-[14px] border border-dashed p-4 transition-colors duration-150 ${
                dragging ? "border-accent bg-accent-soft" : "border-transparent"
              } ${busy ? "cursor-default opacity-80" : ""}`}
            >
              <input
                ref={inputRef}
                type="file"
                accept="video/*"
                onChange={handleFileChange}
                className="hidden"
                disabled={busy}
              />
              <div className="surface-thumb flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] text-ink-secondary">
                {file ? (
                  <Film size={18} strokeWidth={1.5} />
                ) : (
                  <Upload size={18} strokeWidth={1.5} />
                )}
              </div>
              <div className="min-w-0 flex-1">
                {file ? (
                  <>
                    <p className="truncate text-[14px] font-medium text-ink">{file.name}</p>
                    <p className="font-mono text-[12px] tabular-nums text-ink-secondary">
                      {formatBytes(file.size)}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-[14px] font-medium text-ink">Choose a video file</p>
                    <p className="text-[12px] text-ink-secondary">
                      Drop a recording here or click to browse
                    </p>
                  </>
                )}
              </div>
            </div>

            {/* Title */}
            <div className="space-y-1.5">
              <label htmlFor="upload-title" className="block text-[13px] font-medium text-ink">
                Title
              </label>
              <input
                id="upload-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Week 5 — Graph Algorithms"
                disabled={busy}
                className="field-input"
              />
            </div>

            {/* Description */}
            <div className="space-y-1.5">
              <label htmlFor="upload-desc" className="block text-[13px] font-medium text-ink">
                Description
              </label>
              <textarea
                id="upload-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional notes for viewers"
                disabled={busy}
                className="field-input field-textarea"
              />
            </div>

            {/* Visibility segmented control */}
            <div className="space-y-1.5">
              <span className="block text-[13px] font-medium text-ink">Visibility</span>
              <div className="surface-well grid grid-cols-3 gap-1 rounded-[12px] p-1">
                {VISIBILITY_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={busy}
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

            {/* Permission checkbox */}
            <label className="flex cursor-pointer items-start gap-2.5 text-[13px] leading-[18px] text-ink-secondary">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                disabled={busy}
                className="mt-0.5 h-4 w-4 rounded accent-[var(--accent)]"
              />
              <span>I have permission to share this recording</span>
            </label>

            {/* Real upload progress */}
            {busy && file && (
              <div className="surface-well space-y-2 rounded-[12px] p-3.5">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-medium text-ink">
                    {stage === "creating"
                      ? "Preparing upload"
                      : stage === "finishing"
                        ? "Confirming file"
                        : "Uploading recording"}
                  </span>
                  <span className="font-mono tabular-nums text-ink-secondary">
                    {stage === "uploading"
                      ? `${pct}% · ${formatBytes(progressBytes)}`
                      : ""}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                  <div
                    className="h-full rounded-full bg-accent transition-[width] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
                    style={{
                      width:
                        stage === "creating"
                          ? "8%"
                          : stage === "finishing"
                            ? "100%"
                            : `${pct}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-[12px] bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger"
              >
                {error}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              {busy ? (
                <button
                  type="button"
                  onClick={() => void handleCancelUpload()}
                  className="btn-secondary focus-ring h-10 rounded-[10px] px-4 text-[14px] font-medium"
                >
                  Cancel upload
                </button>
              ) : (
                <button
                  type="button"
                  onClick={resetAndClose}
                  className="btn-secondary focus-ring h-10 rounded-[10px] px-4 text-[14px] font-medium"
                >
                  Cancel
                </button>
              )}

              <button
                type="submit"
                disabled={busy}
                className="btn-primary focus-ring flex h-10 items-center gap-2 rounded-[10px] px-5 text-[14px] font-medium"
              >
                {busy && <LoaderCircle size={15} strokeWidth={1.75} className="animate-spin" />}
                <span>{busy ? "Uploading" : "Upload"}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
