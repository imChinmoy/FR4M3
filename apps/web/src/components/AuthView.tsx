import { useState, type FormEvent } from "react";
import { ArrowRight, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { ApiError, loginAccount, registerAccount, type AuthUser } from "../lib/api";
import { FrameMark } from "./FrameMark";
import { ScreeningPreview } from "./ScreeningPreview";
import { ThemeToggle } from "./ThemeToggle";

type AuthMode = "login" | "register";

interface AuthViewProps {
  onAuthenticated: (user: AuthUser) => void;
  apiHealthy: boolean | null;
}

export function AuthView({ onAuthenticated, apiHealthy }: AuthViewProps) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isRegister = mode === "register";

  function switchMode(next: AuthMode) {
    setMode(next);
    setError(null);
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes("@")) {
      setError("Enter a valid email address");
      return;
    }
    if (isRegister && password.length < 10) {
      setError("Use at least 10 characters for your password");
      return;
    }
    if (!isRegister && password.length === 0) {
      setError("Enter your password");
      return;
    }

    setSubmitting(true);
    try {
      const user = isRegister
        ? await registerAccount(trimmedEmail, password)
        : await loginAccount(trimmedEmail, password);
      onAuthenticated(user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Couldn't reach the server. Check that it is running on port 3000");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen px-4 py-4 sm:px-6 sm:py-5 lg:px-8">
      <div className="mx-auto flex min-h-[calc(100vh-2.5rem)] max-w-[1280px] flex-col justify-between gap-5">
        {/* Quiet top bar */}
        <header className="surface-nav-dock flex h-[56px] items-center justify-between rounded-[18px] px-4">
          <div className="flex items-center gap-2.5">
            <FrameMark size={28} />
            <span className="text-[16px] font-semibold tracking-[-0.02em] text-ink">
              FR4M3
            </span>
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 text-[13px] text-ink-secondary">
              <span
                className={`h-2 w-2 rounded-full ${
                  apiHealthy === true
                    ? "bg-ok"
                    : apiHealthy === false
                      ? "bg-danger"
                      : "bg-ink-muted"
                }`}
              />
              <span className="hidden sm:inline">
                {apiHealthy === true
                  ? "Connected"
                  : apiHealthy === false
                    ? "Server offline"
                    : "Checking connection"}
              </span>
            </div>
            <ThemeToggle />
          </div>
        </header>

        {/* 12-column asymmetric split */}
        <main className="grid grid-cols-12 items-stretch gap-6">
          {/* Left 5 columns: Frosted clay auth surface */}
          <section className="surface-glass-clay animate-rise col-span-12 flex flex-col justify-center rounded-[24px] p-6 sm:p-8 lg:col-span-5 lg:p-10">
            <div className="space-y-6">
              <div className="space-y-2">
                <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.02em] text-ink sm:text-[32px]">
                  {isRegister ? "Create your account" : "Sign in to FR4M3"}
                </h1>
                <p className="text-[14px] leading-[20px] text-ink-secondary">
                  {isRegister
                    ? "New accounts start as viewers. An admin can enable uploads anytime"
                    : "Use your account to browse and manage recorded lectures"}
                </p>
              </div>

              {/* Liquid-glass segmented control */}
              <div
                role="tablist"
                aria-label="Authentication mode"
                className="surface-well grid grid-cols-2 gap-1 rounded-[12px] p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={!isRegister}
                  onClick={() => switchMode("login")}
                  className={`focus-ring h-9 rounded-[8px] text-[14px] font-medium transition-[background-color,color,box-shadow] duration-150 ${
                    !isRegister
                      ? "surface-thumb text-ink"
                      : "text-ink-secondary hover:text-ink"
                  }`}
                >
                  Sign in
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isRegister}
                  onClick={() => switchMode("register")}
                  className={`focus-ring h-9 rounded-[8px] text-[14px] font-medium transition-[background-color,color,box-shadow] duration-150 ${
                    isRegister
                      ? "surface-thumb text-ink"
                      : "text-ink-secondary hover:text-ink"
                  }`}
                >
                  Create account
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4" noValidate>
                <div className="space-y-2">
                  <label
                    htmlFor="auth-email"
                    className="block text-[13px] font-medium text-ink"
                  >
                    Email
                  </label>
                  <input
                    id="auth-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@university.edu"
                    className="field-input"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="auth-password"
                      className="block text-[13px] font-medium text-ink"
                    >
                      Password
                    </label>
                    {isRegister && (
                      <span className="text-[12px] text-ink-muted">10 characters minimum</span>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      id="auth-password"
                      name="password"
                      type={showPassword ? "text" : "password"}
                      autoComplete={isRegister ? "new-password" : "current-password"}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={isRegister ? "Create a password" : "Enter your password"}
                      className="field-input pr-11"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="focus-ring absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-[8px] text-ink-muted transition-colors duration-150 hover:text-ink"
                    >
                      {showPassword ? (
                        <EyeOff size={16} strokeWidth={1.5} />
                      ) : (
                        <Eye size={16} strokeWidth={1.5} />
                      )}
                    </button>
                  </div>
                </div>

                {error && (
                  <div
                    role="alert"
                    className="rounded-[12px] bg-danger-soft px-3.5 py-2.5 text-[13px] leading-[18px] text-danger"
                  >
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-primary focus-ring flex h-11 w-full items-center justify-center gap-2 rounded-[12px] px-4 text-[15px] font-medium"
                >
                  {submitting ? (
                    <>
                      <LoaderCircle size={16} strokeWidth={1.75} className="animate-spin" />
                      <span>{isRegister ? "Creating account" : "Signing in"}</span>
                    </>
                  ) : (
                    <>
                      <span>{isRegister ? "Create account" : "Sign in"}</span>
                      <ArrowRight size={16} strokeWidth={1.75} />
                    </>
                  )}
                </button>
              </form>

              <p className="text-[12px] leading-[18px] text-ink-muted">
                Sessions stay signed in with secure browser cookies. You can sign out anytime from your account panel.
              </p>
            </div>
          </section>

          {/* Right 7 columns: Screening frame moment */}
          <section className="col-span-12 lg:col-span-7">
            <ScreeningPreview />
          </section>
        </main>

        {/* Quiet footer */}
        <footer className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-muted">
          <span>FR4M3 lecture video workspace</span>
          <span>Phase 2 — Auth, theme &amp; lecture uploads</span>
        </footer>
      </div>
    </div>
  );
}
