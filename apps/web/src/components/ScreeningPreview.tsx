import { Check, Film, Play, Upload } from "lucide-react";

const STAGES = [
  { label: "Upload", detail: "Send your recording directly", state: "done" as const },
  { label: "Prepare", detail: "Multiple qualities built automatically", state: "active" as const },
  { label: "Ready", detail: "Notify and share with your class", state: "upcoming" as const },
];

/**
 * Quiet screening-room preview rendered in code — the single visual moment on the sign-in screen.
 */
export function ScreeningPreview() {
  return (
    <div className="surface-clay animate-rise-delay relative flex h-full min-h-[420px] flex-col justify-between overflow-hidden rounded-[24px] p-6 sm:p-7">
      {/* Top editorial block */}
      <div className="flex items-start justify-between gap-4">
        <div className="max-w-md space-y-2">
          <h2 className="text-[28px] leading-[1.15] font-medium tracking-[-0.02em] text-ink sm:text-[32px]">
            Your lectures, ready to watch
          </h2>
          <p className="text-[15px] leading-[22px] text-ink-secondary">
            Upload a recording once. We prepare it for every screen and let you know the moment it is ready.
          </p>
        </div>
      </div>

      {/* Sculptural screening frame */}
      <div className="my-5 rounded-[18px] bg-[#141416] p-4 shadow-[0_18px_40px_rgba(20,20,22,0.18),inset_0_1px_0_rgba(255,255,255,0.08)]">
        {/* Aspect viewport */}
        <div className="relative flex aspect-[16/9] w-full flex-col justify-between overflow-hidden rounded-[12px] border border-white/10 bg-[#1b1b1f] p-5">
          {/* Subtle frame-gate corner marks */}
          <span className="pointer-events-none absolute top-3 left-3 h-3 w-3 rounded-tl-[2px] border-t border-l border-white/25" />
          <span className="pointer-events-none absolute top-3 right-3 h-3 w-3 rounded-tr-[2px] border-t border-r border-white/25" />
          <span className="pointer-events-none absolute bottom-3 left-3 h-3 w-3 rounded-bl-[2px] border-b border-l border-white/25" />
          <span className="pointer-events-none absolute right-3 bottom-3 h-3 w-3 rounded-br-[2px] border-r border-b border-white/25" />

          <div className="flex items-center justify-between text-[12px] text-white/60">
            <span className="inline-flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-[#4cc38a]" />
              Ready to stream
            </span>
            <span className="font-mono tabular-nums text-white/55">1080p · 720p · 360p</span>
          </div>

          {/* Center calm play disc */}
          <div className="flex flex-col items-center justify-center gap-3 py-4">
            <div className="flex h-12 w-12 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white backdrop-blur-md">
              <Play size={18} strokeWidth={1.5} className="translate-x-[1px]" />
            </div>
            <div className="text-center">
              <p className="text-[15px] font-medium text-white">Linear Algebra — Week 4</p>
              <p className="text-[13px] text-white/55">Recorded lecture · Example preview</p>
            </div>
          </div>

          {/* Timeline bar */}
          <div className="space-y-2">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/12">
              <div className="h-full w-[38%] rounded-full bg-[#0071e3]" />
            </div>
            <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-white/55">
              <span>18:14</span>
              <span>48:10</span>
            </div>
          </div>
        </div>
      </div>

      {/* Quiet three-step workflow strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {STAGES.map((stage) => (
          <div
            key={stage.label}
            className="surface-well flex flex-col gap-1.5 rounded-[14px] px-3.5 py-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-medium text-ink">{stage.label}</span>
              {stage.state === "done" && (
                <Check size={14} strokeWidth={1.75} className="text-ok" />
              )}
              {stage.state === "active" && (
                <Film size={14} strokeWidth={1.5} className="text-accent" />
              )}
              {stage.state === "upcoming" && (
                <Upload size={14} strokeWidth={1.5} className="text-ink-muted" />
              )}
            </div>
            <span className="text-[12px] leading-[16px] text-ink-secondary">{stage.detail}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
