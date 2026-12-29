import { useEffect } from "react";
import { LoaderCircle, LogOut } from "lucide-react";

interface ConfirmSignOutModalProps {
  open: boolean;
  email: string;
  signingOut: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmSignOutModal({
  open,
  email,
  signingOut,
  onCancel,
  onConfirm,
}: ConfirmSignOutModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !signingOut) onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, signingOut, onCancel]);

  if (!open) return null;

  return (
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="signout-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !signingOut) onCancel();
      }}
    >
      <div className="surface-clay animate-modal w-full max-w-[380px] rounded-[24px] p-6">
        <div className="flex items-start gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-danger-soft text-danger">
            <LogOut size={18} strokeWidth={1.6} />
          </div>
          <div className="min-w-0 space-y-1">
            <h2
              id="signout-title"
              className="text-[18px] leading-[1.25] font-medium tracking-[-0.015em] text-ink"
            >
              Sign out of FR4M3?
            </h2>
            <p className="text-[13px] leading-[19px] text-ink-secondary">
              You'll need to sign in again to access{" "}
              <span className="font-medium text-ink">{email}</span>.
            </p>
          </div>
        </div>

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            disabled={signingOut}
            className="btn-secondary focus-ring h-10 rounded-[12px] px-4 text-[14px] font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={signingOut}
            className="btn-danger focus-ring flex h-10 items-center gap-2 rounded-[12px] px-4 text-[14px] font-medium"
          >
            {signingOut ? (
              <LoaderCircle size={15} strokeWidth={1.75} className="animate-spin" />
            ) : (
              <LogOut size={15} strokeWidth={1.6} />
            )}
            <span>{signingOut ? "Signing out" : "Sign out"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
