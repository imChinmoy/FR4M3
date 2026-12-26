import type { CompleteUploadRequest } from "@fr4m3/contracts";

export type StorageProviderName = "s3" | "cloudinary";
export type UploadStrategy = "multipart" | "direct_signed";

export interface InitiateUploadInput {
  objectKey: string;
  contentType: string;
  expectedSizeBytes: number;
  partSizeBytes: number;
  initialPartCount: number;
  presignExpiresInSeconds: number;
}

export interface MultipartPresignedPart {
  partNumber: number;
  url: string;
}

export type InitiateUploadResult =
  | {
      strategy: "multipart";
      storageUploadId: string;
      objectKey: string;
      totalParts: number;
      partSizeBytes: number;
      parts: MultipartPresignedPart[];
    }
  | {
      strategy: "direct_signed";
      storageUploadId: string;
      objectKey: string;
      uploadUrl: string;
      fields: Record<string, string>;
    };

export interface UploadedPartInfo {
  partNumber: number;
  etag: string;
  sizeBytes: number;
}

export interface VerifiedAsset {
  objectKey: string;
  sizeBytes: number;
  contentType?: string;
  etag?: string;
}

/**
 * Base port seam for all media upload/storage providers (DIP + LSP).
 * Every adapter implements these universal lifecycle methods without leaking
 * vendor-specific SDK types into business logic.
 */
export interface MediaStorageProvider {
  readonly name: StorageProviderName;
  readonly strategy: UploadStrategy;

  initiateUpload(input: InitiateUploadInput): Promise<InitiateUploadResult>;

  completeUpload(params: {
    objectKey: string;
    storageUploadId: string;
    request: CompleteUploadRequest;
  }): Promise<VerifiedAsset>;

  abortUpload(params: { objectKey: string; storageUploadId: string }): Promise<void>;

  verifyAsset(params: { objectKey: string }): Promise<VerifiedAsset | null>;
}

/**
 * Segregated capability interface (ISP) implemented ONLY by providers that
 * support chunked multipart presigned uploads (S3 / MinIO / Cloudflare R2).
 * Direct-signed providers like Cloudinary never implement dead stub methods.
 */
export interface MultipartUploadProvider extends MediaStorageProvider {
  readonly strategy: "multipart";

  presignParts(params: {
    objectKey: string;
    storageUploadId: string;
    partNumbers: number[];
    expiresInSeconds: number;
  }): Promise<MultipartPresignedPart[]>;

  listUploadedParts(params: {
    objectKey: string;
    storageUploadId: string;
  }): Promise<UploadedPartInfo[]>;
}

export function isMultipartProvider(
  provider: MediaStorageProvider,
): provider is MultipartUploadProvider {
  return provider.strategy === "multipart";
}
