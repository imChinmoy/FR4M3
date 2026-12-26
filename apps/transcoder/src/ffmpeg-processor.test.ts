import { describe, expect, it } from "vitest";
import {
  buildFfprobeArgs,
  buildHlsFfmpegArgs,
  buildMasterPlaylist,
  selectRenditions,
} from "./ffmpeg-processor.js";

describe("ffmpeg-processor helpers", () => {
  it("caps renditions at source height without upscaling", () => {
    expect(selectRenditions(1080).map((r) => r.name)).toEqual(["360", "720", "1080"]);
    expect(selectRenditions(720).map((r) => r.name)).toEqual(["360", "720"]);
    expect(selectRenditions(480).map((r) => r.name)).toEqual(["360"]);
    expect(selectRenditions(240).map((r) => r.name)).toEqual(["360"]);
  });

  it("builds safe argument arrays with forced keyframe alignment", () => {
    expect(buildFfprobeArgs("/tmp/in.mp4")).toContain("/tmp/in.mp4");

    const renditions = selectRenditions(720);
    const args = buildHlsFfmpegArgs({
      sourcePath: "/tmp/in.mp4",
      outputDir: "/tmp/out",
      renditions,
      segmentSeconds: 6,
      hasAudio: true,
    });

    expect(args).toContain("-force_key_frames");
    expect(args).toContain("expr:gte(t,n_forced*6)");
    expect(args).toContain("-sc_threshold");
    expect(args).toContain("/tmp/out/360/index.m3u8");
    expect(args).toContain("/tmp/out/720/index.m3u8");
  });

  it("generates a valid HLS master playlist", () => {
    const playlist = buildMasterPlaylist(selectRenditions(720));
    expect(playlist).toContain("#EXTM3U");
    expect(playlist).toContain("360/index.m3u8");
    expect(playlist).toContain("720/index.m3u8");
    expect(playlist).not.toContain("1080/index.m3u8");
  });
});
