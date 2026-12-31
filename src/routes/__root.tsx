import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  redirect,
  useLocation,
  useRouter,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { clearActiveProject } from "@/lib/active-project";
import { rememberPostAuthRedirect } from "@/lib/auth/post-auth-redirect";
import { useAuthSessionCoordinator } from "@/lib/auth/session-coordinator";
import {
  isPathSessionVerified,
  requiresActiveSession,
  type BrowserSessionStatus,
} from "@/lib/auth/session-policy";
import { useWorkspacePersistence } from "@/lib/kide/useWorkspacePersistence";
import { clearWorkspaceAccess } from "@/lib/kide/workspace-access";
import { clearWorkspace } from "@/lib/kide/workspace-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { getUiPreferences } from "@/lib/teams.functions";
import { getServerSession } from "@/lib/auth.functions";
import {
  DEFAULT_UI_PREFERENCES,
  loadCachedUiPreferences,
  normalizeUiPreferences,
  UI_PREFERENCES_STALE_TIME_MS,
  uiPreferencesQueryKey,
  type UiPreferences,
} from "@/lib/ui-preferences";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: Error; reset: () => void }) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  beforeLoad: async ({ context, location }) => {
    if (!requiresActiveSession(location.pathname)) {
      return {
        sessionStatus: "checking" as BrowserSessionStatus,
        verifiedPath: null as string | null,
        userId: null as string | null,
        uiPreferences: DEFAULT_UI_PREFERENCES,
      };
    }

    const session = await getServerSession();
    if (!session?.session || !session.user) {
      if (typeof window !== "undefined") {
        clearActiveProject();
        clearWorkspaceAccess();
        clearWorkspace();
        context.queryClient.clear();
        rememberPostAuthRedirect(location.href || location.pathname);
        window.location.replace("/");
      }
      throw redirect({ to: "/" });
    }

    const userId = session.user.id;
    const uiPreferences = await loadCachedUiPreferences(context.queryClient, userId, () =>
      getUiPreferences(),
    );

    return {
      sessionStatus: "authenticated" as BrowserSessionStatus,
      verifiedPath: location.pathname,
      userId,
      uiPreferences,
    };
  },
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "KIDE Systems Engineering" },
      {
        name: "description",
        content:
          "Knowledge-driven systems engineering, synthesis, verification, and release evidence.",
      },
      { name: "author", content: "KIDE" },
      { property: "og:title", content: "KIDE Systems Engineering" },
      {
        property: "og:description",
        content: "Build explainable control systems from intent to verified design.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap",
      },
      {
        rel: "stylesheet",
        href: appCss,
      },
      { rel: "icon", href: "/favicon.png", type: "image/png" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  const routeContext = Route.useRouteContext() as Partial<{
    queryClient: QueryClient;
    userId: string | null;
    uiPreferences: UiPreferences;
  }>;
  const initialPreferences = normalizeUiPreferences(routeContext.uiPreferences);
  const userId = routeContext.userId ?? null;
  const { data: cachedPreferences } = useQuery(
    {
      queryKey: uiPreferencesQueryKey(userId),
      queryFn: async () => initialPreferences,
      initialData: initialPreferences,
      enabled: false,
      staleTime: UI_PREFERENCES_STALE_TIME_MS,
    },
    routeContext.queryClient,
  );
  const resolvedPreferences = normalizeUiPreferences(cachedPreferences ?? initialPreferences);

  return (
    <html
      lang="en"
      data-theme={resolvedPreferences.theme}
      data-density={resolvedPreferences.density}
    >
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient, sessionStatus, verifiedPath, userId } = Route.useRouteContext();
  const router = useRouter();
  const location = useLocation();
  const sessionState = useAuthSessionCoordinator(router, queryClient, location.pathname, {
    sessionStatus,
    verifiedPath,
    userId,
  });
  const pathVerified = isPathSessionVerified(location.pathname, sessionState);
  const protectedRoute = requiresActiveSession(location.pathname);
  // Route transitions temporarily recheck the session. Do not tear down the
  // autosave coordinator during that check: doing so can discard edits that
  // are still waiting for the debounce timer before the next page opens.
  // A real anonymous session or navigation to a public route still disables it.
  const [workspaceSessionEstablished, setWorkspaceSessionEstablished] = useState(
    () => protectedRoute && pathVerified,
  );
  useEffect(() => {
    if (sessionState.status === "anonymous" || !protectedRoute) {
      setWorkspaceSessionEstablished(false);
    } else if (pathVerified) {
      setWorkspaceSessionEstablished(true);
    }
  }, [pathVerified, protectedRoute, sessionState.status]);
  useWorkspacePersistence(
    protectedRoute && workspaceSessionEstablished && sessionState.status !== "anonymous",
  );
  const gated = !pathVerified;

  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      sessionState.status === "anonymous" &&
      requiresActiveSession(location.pathname)
    ) {
      window.location.replace("/");
    }
  }, [location.pathname, sessionState.status]);

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {gated ? (
          <main className="grid min-h-screen place-items-center bg-background text-foreground">
            <div className="text-center">
              <img src="/favicon.png" alt="" className="mx-auto size-10" />
              <p className="mt-4 text-sm font-medium">Returning to KIDE home…</p>
            </div>
          </main>
        ) : (
          <Outlet />
        )}
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
