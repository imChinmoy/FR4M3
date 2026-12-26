import type { ApiConfig } from "@fr4m3/config";
import { createCloudinaryStorageProvider } from "./adapters/cloudinary-storage-provider.js";
import { createS3StorageProvider } from "./adapters/s3-storage-provider.js";
import type { MediaStorageProvider } from "./storage-provider.js";

/**
 * Factory selecting the active MediaStorageProvider adapter from validated config (OCP + DIP).
 * Adding a new provider requires adding an adapter + one branch here — zero edits in uploads/.
 */
export function createMediaStorageProvider(config: ApiConfig): MediaStorageProvider {
  if (config.STORAGE_PROVIDER === "cloudinary") {
    return createCloudinaryStorageProvider({
      cloudName: config.CLOUDINARY_CLOUD_NAME!,
      apiKey: config.CLOUDINARY_API_KEY!,
      apiSecret: config.CLOUDINARY_API_SECRET!,
      folder: config.CLOUDINARY_FOLDER,
    });
  }

  return createS3StorageProvider({
    endpoint: config.S3_ENDPOINT!,
    region: config.S3_REGION,
    bucket: config.S3_BUCKET!,
    accessKeyId: config.S3_ACCESS_KEY_ID!,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY!,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
  });
}

export {
  isMultipartProvider,
  type InitiateUploadInput,
  type InitiateUploadResult,
  type MediaStorageProvider,
  type MultipartPresignedPart,
  type MultipartUploadProvider,
  type StorageProviderName,
  type UploadStrategy,
  type UploadedPartInfo,
  type VerifiedAsset,
} from "./storage-provider.js";
