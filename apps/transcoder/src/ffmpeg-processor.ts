import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";

const execFileAsync = promisify(execFile);

export interface RenditionProfile {
  name: "360" | "720" | "1080";
  width: number;
  height: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
}

export const RENDITION_PROFILES: readonly RenditionProfile[] = [
  { name: "360", width: 640, height: 360, videoBitrateKbps: 800, audioBitrateKbps: 96 },
  { name: "720", width: 1280, height: 720, videoBitrateKbps: 2800, audioBitrateKbps: 128 },
  { name: "1080", width: 1920, height: 1080, videoBitrateKbps: 5000, audioBitrateKbps: 128 },
];

export interface ProbeResult {
  durationSeconds: number;
  width: number;
  height: number;
  hasAudio: boolean;
  codecName: string;
}

/** Never upscales beyond the source height; always includes at least 360p. */
export function selectRenditions(sourceHeight: number): RenditionProfile[] {
  const matching = RENDITION_PROFILES.filter((p) => p.height <= sourceHeight);
  return matching.length > 0 ? matching : [RENDITION_PROFILES[0]!];
}

/** Builds argument array for ffprobe (zero shell interpolation). */
export function buildFfprobeArgs(sourcePath: string): string[] {
  return [
    "-v",
    "error",
    "-show_format",
    "-show_streams",
    "-of",
    "json",
    sourcePath,
  ];
}

/**
 * Builds a single multi-output FFmpeg argument array for aligned HLS renditions
 * (source decoded once; forced GOP keyframes guarantee seamless ABR switching).
 */
export function buildHlsFfmpegArgs(params: {
  sourcePath: string;
  outputDir: string;
  renditions: readonly RenditionProfile[];
  segmentSeconds: number;
  hasAudio: boolean;
}): string[] {
  const { sourcePath, outputDir, renditions, segmentSeconds, hasAudio } = params;
  const args: string[] = ["-hide_banner", "-y", "-i", sourcePath];

  for (const r of renditions) {
    args.push(
      "-map",
      "0:v:0",
      ...(hasAudio ? ["-map", "0:a:0"] : []),
      "-vf",
      `scale=-2:${r.height}`,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-b:v",
      `${r.videoBitrateKbps}k`,
      "-force_key_frames",
      `expr:gte(t,n_forced*${segmentSeconds})`,
      "-sc_threshold",
      "0",
      ...(hasAudio ? ["-c:a", "aac", "-b:a", `${r.audioBitrateKbps}k`] : []),
      "-f",
      "hls",
      "-hls_time",
      String(segmentSeconds),
      "-hls_playlist_type",
      "vod",
      "-hls_segment_filename",
      path.join(outputDir, r.name, "seg_%05d.ts"),
      path.join(outputDir, r.name, "index.m3u8"),
    );
  }

  return args;
}

export function buildMasterPlaylist(renditions: readonly RenditionProfile[]): string {
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3"];
  for (const r of renditions) {
    const bandwidth = (r.videoBitrateKbps + r.audioBitrateKbps) * 1000;
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},RESOLUTION=${r.width}x${r.height}`,
      `${r.name}/index.m3u8`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export async function probeMediaFile(
  sourcePath: string,
  signal?: AbortSignal,
): Promise<ProbeResult> {
  const { stdout } = await execFileAsync("ffprobe", buildFfprobeArgs(sourcePath), {
    signal,
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
  });

  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
    }>;
  };

  const videoStream = parsed.streams?.find((s) => s.codec_type === "video");
  if (!videoStream || !videoStream.width || !videoStream.height || !videoStream.codec_name) {
    throw new Error("No valid video stream found in source media.");
  }

  const hasAudio = Boolean(parsed.streams?.some((s) => s.codec_type === "audio"));
  const durationSeconds = Math.max(0, Math.round(Number(parsed.format?.duration ?? 0)));

  return {
    durationSeconds,
    width: videoStream.width,
    height: videoStream.height,
    hasAudio,
    codecName: videoStream.codec_name,
  };
}
