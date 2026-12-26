import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  HeadObjectCommand,
  ListPartsCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { AppError, type CompleteUploadRequest } from "@fr4m3/contracts";
import type {
  InitiateUploadInput,
  InitiateUploadResult,
  MultipartPresignedPart,
  MultipartUploadProvider,
  UploadedPartInfo,
  VerifiedAsset,
} from "../storage-provider.js";

export interface S3StorageProviderConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

/**
 * S3-compatible multipart storage adapter (works with MinIO, Cloudflare R2, AWS S3).
 */
export function createS3StorageProvider(
  config: S3StorageProviderConfig,
): MultipartUploadProvider {
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });

  async function presignParts(params: {
    objectKey: string;
    storageUploadId: string;
    partNumbers: number[];
    expiresInSeconds: number;
  }): Promise<MultipartPresignedPart[]> {
    return Promise.all(
      params.partNumbers.map(async (partNumber) => {
        const command = new UploadPartCommand({
          Bucket: config.bucket,
          Key: params.objectKey,
          UploadId: params.storageUploadId,
          PartNumber: partNumber,
        });
        const url = await getSignedUrl(client, command, {
          expiresIn: params.expiresInSeconds,
        });
        return { partNumber, url };
      }),
    );
  }

  async function verifyAsset(params: { objectKey: string }): Promise<VerifiedAsset | null> {
    try {
      const head = await client.send(
        new HeadObjectCommand({ Bucket: config.bucket, Key: params.objectKey }),
      );
      return {
        objectKey: params.objectKey,
        sizeBytes: Number(head.ContentLength ?? 0),
        ...(head.ContentType !== undefined ? { contentType: head.ContentType } : {}),
        ...(head.ETag !== undefined ? { etag: head.ETag } : {}),
      };
    } catch (err) {
      const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status === 404) return null;
      throw err;
    }
  }

  return {
    name: "s3",
    strategy: "multipart",

    async initiateUpload(input: InitiateUploadInput): Promise<InitiateUploadResult> {
      const totalParts = Math.ceil(input.expectedSizeBytes / input.partSizeBytes);
      const created = await client.send(
        new CreateMultipartUploadCommand({
          Bucket: config.bucket,
          Key: input.objectKey,
          ContentType: input.contentType,
        }),
      );

      if (!created.UploadId) {
        throw new AppError("DEPENDENCY_UNAVAILABLE", "Object storage did not return an upload ID.");
      }

      const initialCount = Math.min(totalParts, input.initialPartCount);
      const partNumbers = Array.from({ length: initialCount }, (_, i) => i + 1);
      const parts = await presignParts({
        objectKey: input.objectKey,
        storageUploadId: created.UploadId,
        partNumbers,
        expiresInSeconds: input.presignExpiresInSeconds,
      });

      return {
        strategy: "multipart",
        storageUploadId: created.UploadId,
        objectKey: input.objectKey,
        totalParts,
        partSizeBytes: input.partSizeBytes,
        parts,
      };
    },

    presignParts,

    async listUploadedParts(params: {
      objectKey: string;
      storageUploadId: string;
    }): Promise<UploadedPartInfo[]> {
      const parts: UploadedPartInfo[] = [];
      let marker: string | undefined;

      do {
        const res = await client.send(
          new ListPartsCommand({
            Bucket: config.bucket,
            Key: params.objectKey,
            UploadId: params.storageUploadId,
            PartNumberMarker: marker,
          }),
        );
        for (const p of res.Parts ?? []) {
          if (p.PartNumber !== undefined && p.ETag !== undefined) {
            parts.push({
              partNumber: p.PartNumber,
              etag: p.ETag,
              sizeBytes: Number(p.Size ?? 0),
            });
          }
        }
        marker = res.IsTruncated ? res.NextPartNumberMarker : undefined;
      } while (marker !== undefined);

      return parts;
    },

    async completeUpload(params: {
      objectKey: string;
      storageUploadId: string;
      request: CompleteUploadRequest;
    }): Promise<VerifiedAsset> {
      if (params.request.strategy !== "multipart") {
        throw new AppError(
          "UPLOAD_PROVIDER_MISMATCH",
          "Active storage provider requires multipart completion payload.",
        );
      }

      const sortedParts = [...params.request.parts]
        .sort((a, b) => a.partNumber - b.partNumber)
        .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag }));

      await client.send(
        new CompleteMultipartUploadCommand({
          Bucket: config.bucket,
          Key: params.objectKey,
          UploadId: params.storageUploadId,
          MultipartUpload: { Parts: sortedParts },
        }),
      );

      const verified = await verifyAsset({ objectKey: params.objectKey });
      if (!verified) {
        throw new AppError("UPLOAD_PART_MISMATCH", "Completed upload could not be verified.");
      }
      return verified;
    },

    async abortUpload(params: { objectKey: string; storageUploadId: string }): Promise<void> {
      await client.send(
        new AbortMultipartUploadCommand({
          Bucket: config.bucket,
          Key: params.objectKey,
          UploadId: params.storageUploadId,
        }),
      );
    },

    verifyAsset,
  };
}
