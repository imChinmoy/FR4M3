import type { VideoFinishedNotification } from "@fr4m3/contracts";

/**
 * Port seam for video completion/failure notifications (OCP + DIP).
 * Adding a new channel (Slack, Discord, Push, etc.) requires one new adapter
 * implementing this interface — zero changes to dispatcher or queue consumer.
 */
export interface NotificationChannel {
  readonly name: string;
  send(event: VideoFinishedNotification): Promise<void>;
}
