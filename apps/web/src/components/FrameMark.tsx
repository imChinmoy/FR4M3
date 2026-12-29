interface FrameMarkProps {
  size?: number;
  variant?: "tile" | "glyph";
  className?: string;
}

/**
 * Signature FR4M3 mark: Apple-inspired squircle tile housing the frame-gate emblem
 * with a single cobalt aperture dot.
 */
export function FrameMark({ size = 28, variant = "tile", className = "" }: FrameMarkProps) {
  if (variant === "glyph") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={className}
      >
        <path
          d="M4 9V5.5C4 4.67157 4.67157 4 5.5 4H9M15 4H18.5C19.3284 4 20 4.67157 20 5.5V9M20 15V18.5C20 19.3284 19.3284 20 18.5 20H15M9 20H5.5C4.67157 20 4 19.3284 4 18.5V15"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
        <circle cx="12" cy="12" r="2.25" fill="var(--accent)" />
      </svg>
    );
  }

  return (
    <span
      style={{ width: size, height: size, borderRadius: Math.max(7, Math.round(size * 0.27)) }}
      className={`logo-tile inline-flex shrink-0 items-center justify-center ${className}`}
      aria-hidden="true"
    >
      <svg
        width={Math.round(size * 0.64)}
        height={Math.round(size * 0.64)}
        viewBox="0 0 24 24"
        fill="none"
      >
        <path
          d="M4 9V5.75C4 4.7835 4.7835 4 5.75 4H9M15 4H18.25C19.2165 4 20 4.7835 20 5.75V9M20 15V18.25C20 19.2165 19.2165 20 18.25 20H15M9 20H5.75C4.7835 20 4 19.2165 4 18.25V15"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <circle cx="12" cy="12" r="2.5" fill="var(--accent)" />
      </svg>
    </span>
  );
}
