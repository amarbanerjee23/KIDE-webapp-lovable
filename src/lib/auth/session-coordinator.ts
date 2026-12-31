import type { QueryClient } from "@tanstack/react-query";
import type { AnyRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { AUTH_CHANGED_EVENT } from "@/lib/auth-client";
import { clearActiveProject } from "@/lib/active-project";
import { getServerSession } from "@/lib/auth.functions";
import { rememberPostAuthRedirect } from "@/lib/auth/post-auth-redirect";
import {
  isPublicSessionPath,
  requiresActiveSession,
  type BrowserSessionState,
  type BrowserSessionStatus,
} from "@/lib/auth/session-policy";
import { clearWorkspaceAccess } from "@/lib/kide/workspace-access";
import { clearWorkspace } from "@/lib/kide/workspace-store";

const ROOT_PATH = "/";
const AUTH_PATH = "/auth";

export const FOCUS_RECONCILE_COOLDOWN_MS = 1500;

export interface HydratedSessionContext {
  sessionStatus: BrowserSessionStatus;
  verifiedPath: string | null;
  userId: string | null;
}

export type ReconcileReason = "route" | "focus" | "visibility" | "auth-changed";

export interface AuthSnapshot {
  status: BrowserSessionStatus;
  userId: string | null;
}

export function resolveHydratedSessionState(
  pathname: string,
  hydratedSession: HydratedSessionContext,
): BrowserSessionState {
  if (
    hydratedSession.sessionStatus === "authenticated" &&
    hydratedSession.verifiedPath === pathname
  ) {
    return { status: "authenticated", verifiedPath: pathname };
  }

  return {
    status: hydratedSession.sessionStatus,
    verifiedPath: hydratedSession.verifiedPath,
  };
}

export function shouldInvalidateOnAuthenticated(
  previous: AuthSnapshot,
  nextUserId: string | null,
  reason: ReconcileReason,
): boolean {
  if (reason === "auth-changed") return true;
  if (previous.status !== "authenticated") return true;
  return previous.userId !== nextUserId;
}

function currentBrowserTarget(): string {
  if (typeof window === "undefined") return ROOT_PATH;
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

export interface SessionReconcilerDeps {
  getSession: () => Promise<{ session?: unknown; user?: { id: string } } | null>;
  clearCaches: () => void;
  invalidateQueries: () => void;
  invalidateRouter: () => void;
  rememberRedirect: (target: string) => void;
  replaceLocation: (url: string) => void;
  currentTarget: () => string;
  onStateChange: (state: BrowserSessionState) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  cooldownMs?: number;
}

export function createSessionReconciler(
  pathname: string,
  initialSnapshot: AuthSnapshot,
  deps: SessionReconcilerDeps,
) {
  let active = true;
  let latestReconciliation = 0;
  let lastFocusReconcileAt = 0;
  let snapshot: AuthSnapshot = { ...initialSnapshot };

  const now = deps.now ?? (() => Date.now());
  const sleep =
    deps.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));
  const cooldownMs = deps.cooldownMs ?? FOCUS_RECONCILE_COOLDOWN_MS;

  const goHome = () => {
    if (!active) return;

    snapshot = { status: "anonymous", userId: null };
    deps.onStateChange({ status: "anonymous", verifiedPath: null });
    deps.clearCaches();

    if (isPublicSessionPath(pathname)) return;

    deps.rememberRedirect(deps.currentTarget());
    deps.replaceLocation(ROOT_PATH);
  };

  const markAuthenticated = (userId: string | null, reason: ReconcileReason) => {
    if (!active) return;

    const shouldInvalidate = shouldInvalidateOnAuthenticated(snapshot, userId, reason);
    snapshot = { status: "authenticated", userId };
    deps.onStateChange({ status: "authenticated", verifiedPath: pathname });

    if (shouldInvalidate) {
      deps.invalidateQueries();
      if (pathname !== ROOT_PATH && pathname !== AUTH_PATH) {
        deps.invalidateRouter();
      }
    }
  };

  const reconcile = async (reason: ReconcileReason = "route") => {
    if (!active) return;

    if (reason === "focus" || reason === "visibility") {
      const timestamp = now();
      if (lastFocusReconcileAt > 0 && timestamp - lastFocusReconcileAt < cooldownMs) {
        return;
      }
      lastFocusReconcileAt = timestamp;
    }

    const reconciliationId = ++latestReconciliation;

    if (requiresActiveSession(pathname) && snapshot.status !== "authenticated") {
      deps.onStateChange({ status: "checking", verifiedPath: null });
    }

    // Use the same server-side session source as the protected-route guard.
    // Better Auth's public browser session endpoint can rate-limit repeated
    // navigation requests behind a proxy's shared client-IP bucket, which
    // otherwise falsely logs out an authenticated workspace.
    let activeSession: { session?: unknown; user?: { id: string } } | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        activeSession = await deps.getSession();
      } catch {
        activeSession = null;
      }
      if (activeSession?.session && activeSession.user) break;
      if (attempt < 2) {
        await sleep(150);
      }
    }

    // Ignore results of obsolete focus/visibility/route checks. Without
    // this guard a slower null response could override a newer success.
    if (!active || reconciliationId !== latestReconciliation) return;

    if (!activeSession?.session || !activeSession.user) {
      goHome();
    } else {
      markAuthenticated(activeSession.user.id, reason);
    }
  };

  return {
    reconcile,
    getSnapshot: () => ({ ...snapshot }),
    dispose: () => {
      active = false;
    },
  };
}

export function useAuthSessionCoordinator(
  router: AnyRouter,
  queryClient: QueryClient,
  pathname: string,
  hydratedSession: HydratedSessionContext,
): BrowserSessionState {
  const [override, setOverride] = useState<{
    pathname: string;
    state: BrowserSessionState;
  } | null>(null);

  const hydratedState = resolveHydratedSessionState(pathname, hydratedSession);
  const authSnapshotRef = useRef<AuthSnapshot>({
    status: hydratedState.status,
    userId: hydratedSession.userId,
  });

  useEffect(() => {
    // Clear any state override belonging to a previous pathname so fresh
    // beforeLoad hydration governs the new route.
    setOverride((current) => (current && current.pathname !== pathname ? null : current));

    const verifiedByBeforeLoad =
      hydratedSession.sessionStatus === "authenticated" &&
      hydratedSession.verifiedPath === pathname;

    if (verifiedByBeforeLoad) {
      const previous = authSnapshotRef.current;
      const shouldInvalidate =
        previous.status === "anonymous" ||
        (previous.userId !== null && previous.userId !== hydratedSession.userId);
      authSnapshotRef.current = {
        status: "authenticated",
        userId: hydratedSession.userId,
      };
      if (shouldInvalidate) {
        void queryClient.invalidateQueries();
        if (pathname !== ROOT_PATH && pathname !== AUTH_PATH) {
          router.invalidate();
        }
      }
    }

    const controller = createSessionReconciler(pathname, authSnapshotRef.current, {
      getSession: () => getServerSession(),
      clearCaches: () => {
        clearActiveProject();
        clearWorkspaceAccess();
        clearWorkspace();
        queryClient.clear();
      },
      invalidateQueries: () => {
        void queryClient.invalidateQueries();
      },
      invalidateRouter: () => {
        router.invalidate();
      },
      rememberRedirect: rememberPostAuthRedirect,
      replaceLocation: (url) => {
        if (typeof window !== "undefined") {
          window.location.replace(url);
        }
      },
      currentTarget: currentBrowserTarget,
      onStateChange: (nextState) => {
        setOverride({ pathname, state: nextState });
      },
    });

    const syncAndReconcile = async (reason: ReconcileReason) => {
      await controller.reconcile(reason);
      authSnapshotRef.current = controller.getSnapshot();
    };

    const onFocus = () => {
      void syncAndReconcile("focus");
    };
    const onAuthChanged = () => {
      void syncAndReconcile("auth-changed");
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void syncAndReconcile("visibility");
      }
    };

    if (!verifiedByBeforeLoad && requiresActiveSession(pathname)) {
      void syncAndReconcile("route");
    }

    window.addEventListener("focus", onFocus);
    window.addEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      controller.dispose();
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [
    hydratedSession.sessionStatus,
    hydratedSession.userId,
    hydratedSession.verifiedPath,
    pathname,
    queryClient,
    router,
  ]);

  if (override?.pathname === pathname) {
    return override.state;
  }

  return hydratedState;
}
