import { createHmac, timingSafeEqual } from "node:crypto";

export function signWebhookPayload(
  timestampSec: number | string,
  rawBody: string,
  secret: string,
): string {
  const mac = createHmac("sha256", secret).update(`${timestampSec}.${rawBody}`).digest("hex");
  return `sha256=${mac}`;
}

export function verifyWebhookSignature(params: {
  timestampHeader: string | undefined;
  signatureHeader: string | undefined;
  rawBody: string;
  secret: string;
  maxAgeSeconds?: number;
  nowMs?: number;
}): boolean {
  const { timestampHeader, signatureHeader, rawBody, secret } = params;
  if (!timestampHeader || !signatureHeader) return false;
  if (!/^\d+$/.test(timestampHeader)) return false;

  const tsSec = Number(timestampHeader);
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const maxAge = params.maxAgeSeconds ?? 300;
  if (Math.abs(nowSec - tsSec) > maxAge) return false;

  const expected = signWebhookPayload(tsSec, rawBody, secret);
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(signatureHeader, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;

  return timingSafeEqual(expectedBuf, actualBuf);
}
