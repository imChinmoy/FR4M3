import type { VideoFinishedNotification } from "@fr4m3/contracts";
import type { NotificationChannel } from "../internal/channel.js";
import { signWebhookPayload } from "../internal/signature.js";

export interface WebhookNotifierConfig {
  url: string;
  secret?: string;
  timeoutMs?: number;
  now?: () => Date;
  fetchImpl?: typeof fetch;
}

/**
 * Outbound signed HTTP webhook notification channel.
 * Throws on non-2xx responses so RabbitMQ retries automatically with backoff.
 */
export function createWebhookNotifier(config: WebhookNotifierConfig): NotificationChannel {
  const fetchFn = config.fetchImpl ?? fetch;
  const nowFn = config.now ?? (() => new Date());
  const timeoutMs = config.timeoutMs ?? 5000;

  return {
    name: "webhook",
    async send(event: VideoFinishedNotification): Promise<void> {
      const body = JSON.stringify(event);
      const timestampSec = Math.floor(nowFn().getTime() / 1000);
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-FR4M3-Event": event.eventType,
        "X-FR4M3-Event-Id": event.eventId,
        "X-FR4M3-Timestamp": String(timestampSec),
      };

      if (config.secret) {
        headers["X-FR4M3-Signature"] = signWebhookPayload(timestampSec, body, config.secret);
      }

      const res = await fetchFn(config.url, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        throw new Error(`Webhook delivery failed with HTTP ${res.status}`);
      }
    },
  };
}
