export type UserRole = "viewer" | "uploader" | "admin";

export interface AuthUser {
  id: string;
  email: string;
  role: UserRole;
  createdAt: string;
}

export type VideoStatus =
  | "uploading"
  | "processing"
  | "published"
  | "failed"
  | "deleting"
  | "deleted";

export type VideoVisibility = "public" | "unlisted" | "private";

export interface Video {
  id: string;
  ownerId: string;
  title: string;
  description: string | null;
  visibility: VideoVisibility;
  status: VideoStatus;
  durationSeconds: number | null;
  publishedVersion: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProcessingJob {
  id: string;
  type: string;
  rendition: string | null;
  version: number;
  status: "queued" | "running" | "retrying" | "succeeded" | "failed" | "cancelled";
  attempts: number;
  maxAttempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

export interface VideoRendition {
  rendition: string;
  version: number;
  width: number;
  height: number;
  bitrateKbps: number;
  segmentCount: number;
  sizeBytes: string;
  status: string;
}

export interface ProcessingStatus {
  videoId: string;
  videoStatus: VideoStatus;
  publishedVersion: number | null;
  durationSeconds: number | null;
  jobs: ProcessingJob[];
  renditions: VideoRendition[];
}

export interface PresignedPart {
  partNumber: number;
  url: string;
}

export interface UploadSessionResponse {
  uploadId: string;
  provider: string;
  strategy: "multipart" | "direct_signed";
  partSizeBytes?: number;
  totalParts?: number;
  expiresAt: string;
  parts?: PresignedPart[];
  uploadUrl?: string;
  fields?: Record<string, string>;
}

export interface UploadedPart {
  partNumber: number;
  etag: string;
}

export interface ReadinessResponse {
  status: "ok" | "degraded";
  checks: Record<string, "ok" | "unavailable">;
  traceId: string;
}

interface ErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    traceId?: string;
  };
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function friendlyMessage(code: string, fallback: string): string {
  switch (code) {
    case "AUTH_INVALID_CREDENTIALS":
      return "That email or password didn't match our records";
    case "EMAIL_ALREADY_EXISTS":
      return "An account with that email already exists";
    case "AUTH_REQUIRED":
      return "Sign in to continue";
    case "AUTH_TOKEN_EXPIRED":
      return "Your session expired. Please sign in again";
    case "AUTH_TOKEN_REUSED":
      return "Your session was closed for safety. Please sign in again";
    case "RATE_LIMITED":
      return "Too many attempts. Wait a moment and try again";
    case "VALIDATION_ERROR":
      return "Check your details and try again";
    case "FORBIDDEN":
      return "You don't have access to do that";
    case "UPLOAD_TOO_LARGE":
      return "This file is larger than the allowed upload limit";
    case "UPLOAD_ALREADY_ACTIVE":
      return "An upload is already in progress for this lecture";
    case "INVALID_STATE_TRANSITION":
      return "This lecture can't be removed while it is still uploading or being prepared";
    case "VIDEO_NOT_FOUND":
      return "This lecture could not be found";
    default:
      return fallback;
  }
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  retryOnAuth = false,
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: "include",
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const contentType = res.headers.get("content-type") ?? "";
  const data = contentType.includes("application/json")
    ? ((await res.json()) as unknown)
    : undefined;

  if (!res.ok) {
    const errBody = data as ErrorEnvelope | undefined;
    const code = errBody?.error?.code ?? "INTERNAL_ERROR";

    if (retryOnAuth && res.status === 401 && code === "AUTH_TOKEN_EXPIRED") {
      try {
        await refreshSession();
        return await request<T>(path, options, false);
      } catch {
        // Fall through and throw the original error.
      }
    }

    const rawMsg = errBody?.error?.message ?? "Something went wrong. Please try again";
    throw new ApiError(code, friendlyMessage(code, rawMsg), res.status);
  }

  return data as T;
}

export async function getReadiness(): Promise<ReadinessResponse> {
  return request<ReadinessResponse>("/health/ready");
}

export async function registerAccount(email: string, password: string): Promise<AuthUser> {
  const res = await request<{ user: AuthUser }>("/api/v1/auth/register", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  return res.user;
}

export async function loginAccount(email: string, password: string): Promise<AuthUser> {
  const res = await request<{ user: AuthUser }>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  return res.user;
}

export async function refreshSession(): Promise<AuthUser> {
  const res = await request<{ user: AuthUser }>("/api/v1/auth/refresh", {
    method: "POST",
  });
  return res.user;
}

export async function logoutAccount(): Promise<void> {
  await request<void>("/api/v1/auth/logout", {
    method: "POST",
  });
}

export async function getCurrentUser(): Promise<AuthUser> {
  const res = await request<{ user: AuthUser }>("/api/v1/auth/me", {}, true);
  return res.user;
}

export interface ListUsersResponse {
  users: AuthUser[];
  nextCursor: string | null;
}

export async function listUsers(params: {
  limit?: number;
  role?: UserRole;
  cursor?: string;
} = {}): Promise<ListUsersResponse> {
  const qs = new URLSearchParams();
  qs.set("limit", String(params.limit ?? 50));
  if (params.role) qs.set("role", params.role);
  if (params.cursor) qs.set("cursor", params.cursor);
  return request<ListUsersResponse>(`/api/v1/admin/users?${qs.toString()}`, {}, true);
}

export async function updateUserRole(userId: string, role: UserRole): Promise<AuthUser> {
  const res = await request<{ user: AuthUser }>(
    `/api/v1/admin/users/${userId}`,
    {
      method: "PATCH",
      body: JSON.stringify({ role }),
    },
    true,
  );
  return res.user;
}

export async function listVideos(limit = 50): Promise<Video[]> {
  const res = await request<{ videos: Video[]; nextCursor: string | null }>(
    `/api/v1/videos?limit=${limit}`,
    {},
    true,
  );
  return res.videos;
}

export async function createVideo(input: {
  title: string;
  description?: string;
  visibility: VideoVisibility;
  consentConfirmed: true;
}): Promise<Video> {
  const res = await request<{ video: Video }>(
    "/api/v1/videos",
    {
      method: "POST",
      body: JSON.stringify(input),
    },
    true,
  );
  return res.video;
}

export async function updateVideo(
  videoId: string,
  input: {
    title?: string;
    description?: string | null;
    visibility?: VideoVisibility;
  },
): Promise<Video> {
  const res = await request<{ video: Video }>(
    `/api/v1/videos/${videoId}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
    true,
  );
  return res.video;
}

export async function deleteVideo(videoId: string): Promise<Video> {
  const res = await request<{ video: Video }>(
    `/api/v1/videos/${videoId}`,
    { method: "DELETE" },
    true,
  );
  return res.video;
}

export async function getVideoProcessing(videoId: string): Promise<ProcessingStatus> {
  return request<ProcessingStatus>(`/api/v1/videos/${videoId}/processing`, {}, true);
}

export async function startUploadSession(
  videoId: string,
  input: { expectedSizeBytes: number; contentType: string; initialPartCount?: number },
): Promise<UploadSessionResponse> {
  return request<UploadSessionResponse>(
    `/api/v1/videos/${videoId}/uploads`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
    true,
  );
}

export async function presignUploadParts(
  videoId: string,
  uploadId: string,
  partNumbers: number[],
): Promise<PresignedPart[]> {
  const res = await request<{ uploadId: string; parts: PresignedPart[] }>(
    `/api/v1/videos/${videoId}/uploads/${uploadId}/parts/presign`,
    {
      method: "POST",
      body: JSON.stringify({ partNumbers }),
    },
    true,
  );
  return res.parts;
}

export async function completeUploadSession(
  videoId: string,
  uploadId: string,
  parts: UploadedPart[],
  idempotencyKey: string,
): Promise<{ uploadId: string; videoId: string; status: string; videoStatus: VideoStatus; jobId: string }> {
  return request(
    `/api/v1/videos/${videoId}/uploads/${uploadId}/complete`,
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ strategy: "multipart", parts }),
    },
    true,
  );
}

export async function completeDirectSignedUpload(
  videoId: string,
  uploadId: string,
  idempotencyKey: string,
  extra?: { assetRef?: string; version?: number | string },
): Promise<{ uploadId: string; videoId: string; status: string; videoStatus: VideoStatus; jobId: string }> {
  return request(
    `/api/v1/videos/${videoId}/uploads/${uploadId}/complete`,
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({
        strategy: "direct_signed",
        ...(extra?.assetRef ? { assetRef: extra.assetRef } : {}),
        ...(extra?.version !== undefined ? { version: extra.version } : {}),
      }),
    },
    true,
  );
}

/**
 * Direct browser-to-Cloudinary signed FormData POST with real progress reporting and abort support.
 */
export function uploadDirectSignedWithProgress(params: {
  url: string;
  fields: Record<string, string>;
  file: File;
  onProgress: (loadedBytes: number) => void;
  signal?: AbortSignal;
}): Promise<{ assetRef?: string; version?: number | string }> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(params.fields)) {
      form.append(k, v);
    }
    form.append("file", params.file);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", params.url, true);

    const onAbort = () => xhr.abort();
    params.signal?.addEventListener("abort", onAbort, { once: true });

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        params.onProgress(e.loaded);
      }
    };

    xhr.onload = () => {
      params.signal?.removeEventListener("abort", onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText) as {
            public_id?: string;
            version?: number | string;
          };
          resolve({
            ...(parsed.public_id ? { assetRef: parsed.public_id } : {}),
            ...(parsed.version !== undefined ? { version: parsed.version } : {}),
          });
        } catch {
          resolve({});
        }
      } else {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };

    xhr.onerror = () => {
      params.signal?.removeEventListener("abort", onAbort);
      reject(new Error("Couldn't upload file to storage"));
    };

    xhr.onabort = () => {
      params.signal?.removeEventListener("abort", onAbort);
      reject(new DOMException("Upload cancelled", "AbortError"));
    };

    xhr.send(form);
  });
}

export async function abortUploadSession(videoId: string, uploadId: string): Promise<void> {
  await request<void>(
    `/api/v1/videos/${videoId}/uploads/${uploadId}`,
    { method: "DELETE" },
    true,
  );
}

/**
 * Direct browser-to-object-storage PUT with real progress reporting and abort support.
 */
export function uploadPartWithProgress(params: {
  url: string;
  chunk: Blob;
  contentType: string;
  onProgress: (loadedBytes: number) => void;
  signal?: AbortSignal;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", params.url, true);
    if (params.contentType) {
      xhr.setRequestHeader("Content-Type", params.contentType);
    }

    const onAbort = () => xhr.abort();
    params.signal?.addEventListener("abort", onAbort, { once: true });

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        params.onProgress(e.loaded);
      }
    };

    xhr.onload = () => {
      params.signal?.removeEventListener("abort", onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = xhr.getResponseHeader("ETag");
        if (!etag) {
          reject(new Error("Storage did not return an upload tag. Check CORS ExposeHeaders."));
          return;
        }
        resolve(etag);
      } else {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };

    xhr.onerror = () => {
      params.signal?.removeEventListener("abort", onAbort);
      reject(new Error("Couldn't upload file to storage"));
    };

    xhr.onabort = () => {
      params.signal?.removeEventListener("abort", onAbort);
      reject(new DOMException("Upload cancelled", "AbortError"));
    };

    xhr.send(params.chunk);
  });
}

export function roleLabel(role: UserRole): string {
  switch (role) {
    case "admin":
      return "Admin";
    case "uploader":
      return "Creator";
    default:
      return "Viewer";
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds < 0) return "—";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}
