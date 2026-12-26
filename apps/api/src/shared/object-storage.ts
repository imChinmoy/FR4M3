export interface CompletedPartInput {
  partNumber: number;
  etag: string;
}

export interface UploadedPartInfo {
  partNumber: number;
  etag: string;
  sizeBytes: number;
}

export interface ObjectMetadata {
  contentLength: number;
  contentType?: string;
  etag?: string;
}

/**
 * Port seam for private S3-compatible object storage (ADR-006).
 * Two real adapters justify this seam:
 * - Production / local dev: S3 SDK adapter targeting MinIO or Cloudflare R2.
 * - Tests: in-memory multipart fake.
 */
export interface ObjectStorage {
  initiateMultipartUpload(params: {
    objectKey: string;
    contentType: string;
  }): Promise<{ storageUploadId: string }>;

  presignUploadPart(params: {
    objectKey: string;
    storageUploadId: string;
    partNumber: number;
    expiresInSeconds: number;
  }): Promise<{ url: string }>;

  listUploadedParts(params: {
    objectKey: string;
    storageUploadId: string;
  }): Promise<UploadedPartInfo[]>;

  completeMultipartUpload(params: {
    objectKey: string;
    storageUploadId: string;
    parts: CompletedPartInput[];
  }): Promise<{ etag: string }>;

  abortMultipartUpload(params: {
    objectKey: string;
    storageUploadId: string;
  }): Promise<void>;

  headObject(params: { objectKey: string }): Promise<ObjectMetadata | null>;
}
