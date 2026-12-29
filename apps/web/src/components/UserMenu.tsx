import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  LoaderCircle,
  LogOut,
  RefreshCw,
  Shield,
  User,
  Users,
} from "lucide-react";
import { roleLabel, type AuthUser } from "../lib/api";

interface UserMenuProps {
  user: AuthUser;
  refreshing: boolean;
  onRefreshSession: () => void;
  onOpenAccount: () => void;
  onOpenPeople: () => void;
  onRequestSignOut: () => void;
}

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(iso));
}

function roleSummary(role: AuthUser["role"]): string {
  switch (role) {
    case "admin":
      return "Full workspace access";
    case "uploader":
      return "Can upload and edit lectures";
    default:
      return "Can browse shared lectures";
  }
}

export function UserMenu({
  user,
  refreshing,
  onRefreshSession,
  onOpenAccount,
  onOpenPeople,
  onRequestSignOut,
}: UserMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const initial = user.email.trim().charAt(0).toUpperCase() || "U";
  const label = roleLabel(user.role);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Open account menu"
        className={`surface-badge focus-ring flex h-9 items-center gap-2 rounded-full pr-2.5 pl-1.5 text-[13px] font-medium text-ink hover:border-[var(--hairline-strong)] ${
          open ? "border-[var(--hairline-strong)]" : ""
        }`}
      >
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent">
          {initial}
        </span>
        <span>{label}</span>
        <ChevronDown
          size={13}
          strokeWidth={1.75}
          className={`text-ink-muted transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div
          role="menu"
          className="surface-popover animate-popover absolute top-[calc(100%+10px)] right-0 z-40 w-[280px] overflow-hidden rounded-[20px] p-2"
        >
          {/* Mini profile header */}
          <div className="surface-well flex items-center gap-3 rounded-[14px] p-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-accent-soft text-[15px] font-semibold text-accent">
              {initial}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[14px] font-medium text-ink">{user.email}</p>
              <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-ink-secondary">
                <Shield size={11} strokeWidth={1.6} className="text-ink-muted" />
                <span>{label}</span>
                <span>·</span>
                <span className="tabular-nums">{formatDate(user.createdAt)}</span>
              </div>
            </div>
          </div>

          <p className="px-3 pt-2.5 pb-1.5 text-[12px] text-ink-muted">{roleSummary(user.role)}</p>

          {/* Menu actions */}
          <div className="space-y-0.5 py-1">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenAccount();
              }}
              className="row-hover focus-ring flex h-9 w-full items-center gap-2.5 rounded-[10px] px-3 text-[13px] font-medium text-ink transition-colors duration-150"
            >
              <User size={15} strokeWidth={1.5} className="text-ink-muted" />
              <span>Account</span>
            </button>

            {user.role === "admin" && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onOpenPeople();
                }}
                className="row-hover focus-ring flex h-9 w-full items-center gap-2.5 rounded-[10px] px-3 text-[13px] font-medium text-ink transition-colors duration-150"
              >
                <Users size={15} strokeWidth={1.5} className="text-ink-muted" />
                <span>Manage people</span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              disabled={refreshing}
              onClick={() => {
                onRefreshSession();
              }}
              className="row-hover focus-ring flex h-9 w-full items-center gap-2.5 rounded-[10px] px-3 text-[13px] font-medium text-ink transition-colors duration-150 disabled:opacity-50"
            >
              {refreshing ? (
                <LoaderCircle size={15} strokeWidth={1.5} className="animate-spin text-ink-muted" />
              ) : (
                <RefreshCw size={15} strokeWidth={1.5} className="text-ink-muted" />
              )}
              <span>Refresh session</span>
            </button>
          </div>

          <div className="divider-hairline mt-1 border-t pt-1">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onRequestSignOut();
              }}
              className="focus-ring flex h-9 w-full items-center gap-2.5 rounded-[10px] px-3 text-[13px] font-medium text-ink-secondary transition-colors duration-150 hover:bg-danger-soft hover:text-danger"
            >
              <LogOut size={15} strokeWidth={1.5} />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
