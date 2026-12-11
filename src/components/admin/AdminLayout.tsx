import { Link, Navigate, Outlet, ScrollRestoration, useLocation } from "react-router";
import { useConvexAuth, useQuery } from "convex/react";
import { ShieldAlert } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { Spinner } from "@/components/ui/Spinner";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { usePlatformAdminAccess } from "@/hooks/useIsPlatformAdmin";
import { usePresenceHeartbeat } from "@/hooks/usePresenceHeartbeat";
import { loginReturnState } from "@/lib/signOutFlow";
import { AdminShell } from "./AdminShell";
import { AdminVerifyEmail } from "./AdminVerifyEmail";
import { SupportNavBadge } from "./support/SupportNavBadge";

function FullScreenSpinner() {
  return (
    <div className="flex h-screen supports-[height:100dvh]:h-[100dvh] items-center justify-center bg-surface-base">
      <Spinner size="lg" />
    </div>
  );
}

/** Heartbeat of the admin area (renders nothing). Mounted only once the role is confirmed. */
function AdminPresence() {
  usePresenceHeartbeat();
  return null;
}

/** Shown if a query throws (e.g. the role was revoked between the guard and the request). */
function AdminErrorFallback() {
  return (
    <EmptyState
      icon={ShieldAlert}
      title="Não foi possível carregar esta tela"
      description="Tente de novo em instantes. Se o seu acesso à administração mudou, volte ao app."
      action={{ label: "Voltar ao app", href: "/app" }}
    />
  );
}

/** Gate passed: temporary-password users go through the app's own screen first. */
function AdminReady() {
  const location = useLocation();
  const mustChangePassword = useQuery(api.teamMembers.getMustChangePassword, {});
  if (mustChangePassword === undefined) return <FullScreenSpinner />;
  if (mustChangePassword) return <Navigate to="/app" replace />;
  return (
    <>
      <ScrollRestoration />
      <AdminPresence />
      <AdminShell supportBadge={<SupportNavBadge />}>
        {/* resetKey: navigating to another section leaves the error state without F5 */}
        <ErrorBoundary resetKey={location.pathname} fallback={<AdminErrorFallback />}>
          <Outlet />
        </ErrorBoundary>
      </AdminShell>
    </>
  );
}

function AdminLayoutContent() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const location = useLocation();
  // `me` never throws and answers false for anonymous; it is skipped until a session exists.
  const access = usePlatformAdminAccess(isAuthenticated);

  if (isLoading) return <FullScreenSpinner />;
  if (!isAuthenticated) {
    return <Navigate to="/entrar" replace state={loginReturnState(location.pathname, location.search, location.hash, false)} />;
  }
  if (access === undefined) return <FullScreenSpinner />;
  // Not an admin (or the role was revoked mid-session): the app's normal 404, no hint that an admin
  // area exists, and nothing below this line (every admin query lives under <Outlet />) is mounted.
  if (!access.isAdmin) {
    // The allowlisted owner whose e-mail is not confirmed yet gets the 6-digit card; confirming flips `me`
    // reactively and the panel appears. No admin query is mounted in either state.
    return access.needsEmailVerification ? <AdminVerifyEmail /> : <NotFoundPage />;
  }
  return <AdminReady />;
}

/**
 * `/admin` shell (sibling of `/app`, no organization needed): login redirect, platform-admin guard,
 * its own navigation and the presence heartbeat. `ph-no-capture`: the pages show names and e-mails.
 */
export function AdminLayout() {
  return (
    <div className="ph-no-capture contents">
      <AdminLayoutContent />
    </div>
  );
}
