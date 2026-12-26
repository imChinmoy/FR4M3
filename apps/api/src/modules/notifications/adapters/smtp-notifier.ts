import nodemailer, { type Transporter } from "nodemailer";
import type { VideoFinishedNotification } from "@fr4m3/contracts";
import type { NotificationChannel } from "../internal/channel.js";

export interface SmtpNotifierConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
  transporter?: Transporter;
}

export function formatNotificationEmail(event: VideoFinishedNotification): {
  subject: string;
  text: string;
  html: string;
} {
  if (event.status === "published") {
    const renditions = event.renditions.length > 0 ? event.renditions.join(", ") : "ready";
    return {
      subject: `FR4M3: "${event.title}" is ready to stream`,
      text: [
        `Your video "${event.title}" finished processing and is now published.`,
        `Video ID: ${event.videoId}`,
        `Renditions: ${renditions}`,
        event.durationSeconds != null ? `Duration: ${event.durationSeconds}s` : null,
      ]
        .filter(Boolean)
        .join("\n"),
      html: `<p>Your video <strong>${escapeHtml(event.title)}</strong> finished processing and is now <strong>published</strong>.</p><ul><li>Video ID: <code>${escapeHtml(event.videoId)}</code></li><li>Renditions: ${escapeHtml(renditions)}</li>${event.durationSeconds != null ? `<li>Duration: ${event.durationSeconds}s</li>` : ""}</ul>`,
    };
  }

  return {
    subject: `FR4M3: Processing failed for "${event.title}"`,
    text: [
      `Processing failed for your video "${event.title}".`,
      `Video ID: ${event.videoId}`,
      event.errorCode ? `Error code: ${event.errorCode}` : null,
      event.errorMessage ? `Reason: ${event.errorMessage}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    html: `<p>Processing failed for your video <strong>${escapeHtml(event.title)}</strong>.</p><ul><li>Video ID: <code>${escapeHtml(event.videoId)}</code></li>${event.errorCode ? `<li>Error code: <code>${escapeHtml(event.errorCode)}</code></li>` : ""}${event.errorMessage ? `<li>Reason: ${escapeHtml(event.errorMessage)}</li>` : ""}</ul>`,
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * SMTP email notification channel powered by nodemailer.
 */
export function createSmtpNotifier(config: SmtpNotifierConfig): NotificationChannel {
  const transporter =
    config.transporter ??
    nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      ...(config.user && config.pass
        ? { auth: { user: config.user, pass: config.pass } }
        : {}),
    });

  return {
    name: "smtp",
    async send(event: VideoFinishedNotification): Promise<void> {
      const content = formatNotificationEmail(event);
      await transporter.sendMail({
        from: config.from,
        to: event.ownerEmail,
        subject: content.subject,
        text: content.text,
        html: content.html,
      });
    },
  };
}
