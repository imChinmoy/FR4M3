import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { getCurrentUser, getReadiness, type AuthUser } from "./lib/api";
import { AppShell } from "./components/AppShell";
import { AuthView } from "./components/AuthView";
import { FrameMark } from "./components/FrameMark";

export function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [booting, setBooting] = useState(true);
  const [apiHealthy, setApiHealthy] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;

    async function bootstrap() {
      const [healthResult, meResult] = await Promise.allSettled([
        getReadiness(),
        getCurrentUser(),
      ]);

      if (!active) return;

      if (healthResult.status === "fulfilled") {
        setApiHealthy(healthResult.value.status === "ok");
      } else {
        setApiHealthy(false);
      }

      if (meResult.status === "fulfilled") {
        setUser(meResult.value);
      } else {
        setUser(null);
      }

      setBooting(false);
    }

    void bootstrap();
    return () => {
      active = false;
    };
  }, []);

  if (booting) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3.5">
        <FrameMark size={44} />
        <div className="flex items-center gap-2 text-[14px] text-ink-secondary">
          <LoaderCircle size={15} strokeWidth={1.5} className="animate-spin" />
          <span>Opening FR4M3</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        apiHealthy={apiHealthy}
        onAuthenticated={(authenticated) => setUser(authenticated)}
      />
    );
  }

  return (
    <AppShell
      user={user}
      onUserUpdated={(updated) => setUser(updated)}
      onSignedOut={() => setUser(null)}
    />
  );
}
