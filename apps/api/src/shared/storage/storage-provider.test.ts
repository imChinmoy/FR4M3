import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createCloudinaryStorageProvider,
  signCloudinaryParams,
} from "./adapters/cloudinary-storage-provider.js";
import { isMultipartProvider } from "./storage-provider.js";

describe("Cloudinary storage provider", () => {
  it("computes documented SHA-1 sorted parameter signatures", () => {
    const sig = signCloudinaryParams(
      { timestamp: 1700000000, public_id: "fr4m3/vid/1", overwrite: "true" },
      "my-secret",
    );
    const expected = createHash("sha1")
      .update("overwrite=true&public_id=fr4m3/vid/1&timestamp=1700000000my-secret")
      .digest("hex");
    expect(sig).toBe(expected);
  });

  it("initiates direct_signed authenticated uploads and is not a multipart provider", async () => {
    const provider = createCloudinaryStorageProvider({
      cloudName: "demo",
      apiKey: "key123",
      apiSecret: "secret456",
      folder: "fr4m3",
      now: () => new Date("2026-12-26T10:00:00Z"),
    });

    expect(provider.name).toBe("cloudinary");
    expect(provider.strategy).toBe("direct_signed");
    expect(isMultipartProvider(provider)).toBe(false);

    const session = await provider.initiateUpload({
      objectKey: "originals/v1/1/source",
      contentType: "video/mp4",
      expectedSizeBytes: 50 * 1024 * 1024,
      partSizeBytes: 10 * 1024 * 1024,
      initialPartCount: 5,
      presignExpiresInSeconds: 900,
    });

    expect(session.strategy).toBe("direct_signed");
    if (session.strategy === "direct_signed") {
      expect(session.uploadUrl).toBe("https://api.cloudinary.com/v1_1/demo/video/upload");
      expect(session.fields.public_id).toBe("fr4m3/originals/v1/1/source");
      expect(session.fields.type).toBe("authenticated");
      expect(session.fields.signature).toMatch(/^[0-9a-f]{40}$/);
    }
  });

  it("verifies uploaded assets and rejects mismatched multipart completion payload", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        public_id: "fr4m3/originals/v1/1/source",
        bytes: 12345,
        format: "mp4",
        etag: "cld-etag",
      }),
    });

    const provider = createCloudinaryStorageProvider({
      cloudName: "demo",
      apiKey: "key123",
      apiSecret: "secret456",
      folder: "fr4m3",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(
      provider.completeUpload({
        objectKey: "originals/v1/1/source",
        storageUploadId: "fr4m3/originals/v1/1/source",
        request: { strategy: "multipart", parts: [{ partNumber: 1, etag: "x" }] },
      }),
    ).rejects.toMatchObject({ code: "UPLOAD_PROVIDER_MISMATCH" });

    const verified = await provider.completeUpload({
      objectKey: "originals/v1/1/source",
      storageUploadId: "fr4m3/originals/v1/1/source",
      request: { strategy: "direct_signed" },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.cloudinary.com/v1_1/demo/resources/video/authenticated/fr4m3%2Foriginals%2Fv1%2F1%2Fsource",
      expect.objectContaining({ method: "GET" }),
    );
    expect(verified).toEqual({
      objectKey: "fr4m3/originals/v1/1/source",
      sizeBytes: 12345,
      contentType: "video/mp4",
      etag: "cld-etag",
    });
  });
});
