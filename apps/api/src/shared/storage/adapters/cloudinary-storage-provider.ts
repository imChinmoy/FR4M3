import { createHash } from "node:crypto";
import { AppError, type CompleteUploadRequest } from "@fr4m3/contracts";
import type {
  InitiateUploadInput,
  InitiateUploadResult,
  MediaStorageProvider,
  VerifiedAsset,
} from "../storage-provider.js";

export interface CloudinaryStorageProviderConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  folder: string;
  now?: () => Date;
  fetchImpl?: typeof fetch;
}

/**
 * Computes Cloudinary's documented request signature:
 * SHA-1 hex digest of alphabetically sorted `key=value` pairs joined by `&`,
 * suffixed directly with the API secret.
 */
export function signCloudinaryParams(
  params: Record<string, string | number>,
  apiSecret: string,
): string {
  const payload = Object.keys(params)
    .filter((key) => params[key] !== "" && params[key] !== undefined)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");

  return createHash("sha1").update(`${payload}${apiSecret}`).digest("hex");
}

/**
 * Cloudinary direct signed-upload adapter (free-tier friendly alternative to S3/R2).
 * Implements only the base MediaStorageProvider interface (ISP) — no fake multipart methods.
 */
export function createCloudinaryStorageProvider(
  config: CloudinaryStorageProviderConfig,
): MediaStorageProvider {
  const nowFn = config.now ?? (() => new Date());
  const fetchFn = config.fetchImpl ?? fetch;
  const authHeader = `Basic ${Buffer.from(`${config.apiKey}:${config.apiSecret}`).toString("base64")}`;

  function toPublicId(objectKey: string): string {
    const clean = objectKey.replace(/^\/+/, "");
    return clean.startsWith(`${config.folder}/`) ? clean : `${config.folder}/${clean}`;
  }

  async function verifyAsset(params: { objectKey: string }): Promise<VerifiedAsset | null> {
    const publicId = toPublicId(params.objectKey);
    const url = `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/resources/video/authenticated/${encodeURIComponent(publicId)}`;

    const res = await fetchFn(url, {
      method: "GET",
      headers: { Authorization: authHeader },
    });

    if (res.status === 404) return null;
    if (!res.ok) {
      throw new AppError(
        "DEPENDENCY_UNAVAILABLE",
        `Cloudinary asset verification failed with HTTP ${res.status}.`,
      );
    }

    const body = (await res.json()) as {
      bytes?: number;
      format?: string;
      etag?: string;
      public_id?: string;
    };

    return {
      objectKey: body.public_id ?? publicId,
      sizeBytes: Number(body.bytes ?? 0),
      ...(body.format !== undefined ? { contentType: `video/${body.format}` } : {}),
      ...(body.etag !== undefined ? { etag: body.etag } : {}),
    };
  }

  return {
    name: "cloudinary",
    strategy: "direct_signed",

    async initiateUpload(input: InitiateUploadInput): Promise<InitiateUploadResult> {
      const publicId = toPublicId(input.objectKey);
      const timestamp = Math.floor(nowFn().getTime() / 1000);
      const paramsToSign = {
        overwrite: "true",
        public_id: publicId,
        timestamp,
        type: "authenticated",
      };
      const signature = signCloudinaryParams(paramsToSign, config.apiSecret);

      return {
        strategy: "direct_signed",
        storageUploadId: publicId,
        objectKey: publicId,
        uploadUrl: `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/video/upload`,
        fields: {
          api_key: config.apiKey,
          overwrite: "true",
          public_id: publicId,
          signature,
          timestamp: String(timestamp),
          type: "authenticated",
        },
      };
    },

    async completeUpload(params: {
      objectKey: string;
      storageUploadId: string;
      request: CompleteUploadRequest;
    }): Promise<VerifiedAsset> {
      if (params.request.strategy !== "direct_signed") {
        throw new AppError(
          "UPLOAD_PROVIDER_MISMATCH",
          "Active storage provider requires direct_signed completion payload.",
        );
      }

      const verified = await verifyAsset({ objectKey: params.objectKey });
      if (!verified) {
        throw new AppError(
          "UPLOAD_PART_MISMATCH",
          "Uploaded asset could not be found in Cloudinary.",
        );
      }
      return verified;
    },

    async abortUpload(params: { objectKey: string }): Promise<void> {
      const publicId = toPublicId(params.objectKey);
      const timestamp = Math.floor(nowFn().getTime() / 1000);
      const signature = signCloudinaryParams(
        { public_id: publicId, timestamp, type: "authenticated" },
        config.apiSecret,
      );

      const url = `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/video/destroy`;
      const form = new URLSearchParams({
        api_key: config.apiKey,
        public_id: publicId,
        signature,
        timestamp: String(timestamp),
        type: "authenticated",
      });

      const res = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });

      if (!res.ok && res.status !== 404) {
        throw new AppError(
          "DEPENDENCY_UNAVAILABLE",
          `Cloudinary destroy failed with HTTP ${res.status}.`,
        );
      }
    },

    verifyAsset,
  };
}
