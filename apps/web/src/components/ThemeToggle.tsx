import { useEffect, useState, type MouseEvent } from "react";
import { Moon, Sun } from "lucide-react";

type Theme = "light" | "dark";

function readInitialTheme(): Theme {
  if (typeof document !== "undefined" && document.documentElement.classList.contains("dark")) {
    return "dark";
  }
  return "light";
}

function applyTheme(next: Theme) {
  document.documentElement.classList.toggle("dark", next === "dark");
  try {
    localStorage.setItem("fr4m3-theme", next);
  } catch {
    // Storage unavailable in private contexts; ignore.
  }
}

/**
 * Tactile Sun/Moon theme switch with a circular View Transition reveal expanding
 * from the exact click origin (with instant fallback when unsupported or reduced motion).
 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(readInitialTheme);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => {
      try {
        if (localStorage.getItem("fr4m3-theme")) return;
      } catch {
        return;
      }
      const next: Theme = e.matches ? "dark" : "light";
      applyTheme(next);
      setTheme(next);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  function selectTheme(next: Theme, event: MouseEvent<HTMLButtonElement>) {
    if (next === theme) return;

    const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const startVT = (
      document as Document & {
        startViewTransition?: (cb: () => void) => { ready: Promise<void> };
      }
    ).startViewTransition;

    if (!startVT || prefersReduced) {
      applyTheme(next);
      setTheme(next);
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const maxRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    );

    const transition = startVT.call(document, () => {
      applyTheme(next);
      setTheme(next);
    });

    void transition.ready.then(() => {
      document.documentElement.animate(
        {
          clipPath: [
            `circle(0px at ${x}px ${y}px)`,
            `circle(${maxRadius}px at ${x}px ${y}px)`,
          ],
        },
        {
          duration: 420,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          pseudoElement: "::view-transition-new(root)",
        },
      );
    });
  }

  const isDark = theme === "dark";

  return (
    <div
      role="group"
      aria-label="Color theme"
      className="surface-well relative inline-flex h-9 items-center rounded-[10px] p-1"
    >
      {/* Gliding soft-clay thumb */}
      <span
        aria-hidden="true"
        className={`surface-thumb pointer-events-none absolute top-1 left-1 h-7 w-7 rounded-[6px] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isDark ? "translate-x-7" : "translate-x-0"
        }`}
      />
      <button
        type="button"
        aria-label="Light theme"
        aria-pressed={!isDark}
        onClick={(e) => selectTheme("light", e)}
        className={`focus-ring relative z-10 flex h-7 w-7 items-center justify-center rounded-[6px] transition-[color,transform] duration-150 ${
          !isDark ? "scale-100 text-ink" : "scale-95 text-ink-muted hover:text-ink"
        }`}
      >
        <Sun
          size={14}
          strokeWidth={1.6}
          className={`transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            !isDark ? "rotate-0" : "-rotate-45"
          }`}
        />
      </button>
      <button
        type="button"
        aria-label="Dark theme"
        aria-pressed={isDark}
        onClick={(e) => selectTheme("dark", e)}
        className={`focus-ring relative z-10 flex h-7 w-7 items-center justify-center rounded-[6px] transition-[color,transform] duration-150 ${
          isDark ? "scale-100 text-ink" : "scale-95 text-ink-muted hover:text-ink"
        }`}
      >
        <Moon
          size={14}
          strokeWidth={1.6}
          className={`transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isDark ? "rotate-0" : "rotate-45"
          }`}
        />
      </button>
    </div>
  );
}
