import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { ArrowLeft, KeyRound, Network, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient, notifyAuthChanged } from "@/lib/auth-client";
import { getAuthReadiness, getServerSession } from "@/lib/auth.functions";
import {
  authReadinessIssues,
  authReadinessSummary,
  type AuthRuntimeReadiness,
} from "@/lib/auth/readiness";
import { consumePostAuthRedirect, rememberPostAuthRedirect } from "@/lib/auth/post-auth-redirect";
import { isInvitationLandingPath } from "@/lib/auth/session-policy";

const title = "Sign in — KIDE Systems Engineering";
const description = "Secure access to your KIDE engineering organization and projects.";
const OAUTH_PENDING_KEY = "kide:oauth-pending";

export const Route = createFileRoute("/auth")({
  ssr: false,
  head: () => ({
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const readAuthReadiness = useServerFn(getAuthReadiness);
  const readServerSession = useServerFn(getServerSession);
  // Public sign-up CTAs should open the sign-up form directly.
  const [mode, setMode] = useState<"signin" | "signup">(() => {
    if (typeof window === "undefined") return "signin";
    return new URLSearchParams(window.location.search).get("mode") === "signup"
      ? "signup"
      : "signin";
  });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [readiness, setReadiness] = useState<AuthRuntimeReadiness | null>(null);

  useEffect(() => {
    // The invitation landing page is intentionally public, but the preview
    // and membership mutation require authentication. Keep the return target
    // across signup, sign-in and OAuth redirects without trusting arbitrary
    // external URLs or allowing a post-auth open redirect.
    const target = new URLSearchParams(window.location.search).get("returnTo");
    if (target && isInvitationLandingPath(target)) {
      rememberPostAuthRedirect(target);
    }
  }, []);

  const completeAuthentication = useCallback(
    async (showValidationError: boolean) => {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const activeSession = await readServerSession();
        if (activeSession?.session && activeSession.user) {
          window.sessionStorage.removeItem(OAUTH_PENDING_KEY);
          notifyAuthChanged();
          window.location.replace(consumePostAuthRedirect());
          return true;
        }

        if (attempt < 5) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 150));
        }
      }

      if (showValidationError) {
        setMessage("Your sign-in session could not be validated. Please sign in again.");
      }
      return false;
    },
    [readServerSession],
  );

  useEffect(() => {
    let active = true;

    void readAuthReadiness()
      .then((value) => {
        if (!active) return;
        setReadiness(value);
        if (!value.configured) {
          setMessage("");
        }
      })
      .catch(() => {
        if (active) {
          setReadiness({
            configured: false,
            operational: false,
            runtimeIssue: "configuration",
            googleConfigured: false,
            requirements: {
              databaseUrl: "missing",
              betterAuthUrl: "missing",
              betterAuthSecret: "missing",
            },
          });
          setMessage("Authentication configuration could not be loaded.");
        }
      });

    return () => {
      active = false;
    };
  }, [readAuthReadiness]);

  useEffect(() => {
    if (typeof window === "undefined" || window.sessionStorage.getItem(OAUTH_PENDING_KEY) !== "1") {
      return;
    }

    void completeAuthentication(false);
  }, [completeAuthentication]);

  async function submit(event: FormEvent) {
    event.preventDefault();

    if (!readiness?.operational) {
      setMessage(readiness ? authReadinessSummary(readiness) : "Authentication is unavailable.");
      return;
    }

    setBusy(true);
    setMessage("");

    try {
      const normalizedEmail = email.trim().toLowerCase();
      const result =
        mode === "signin"
          ? await authClient.signIn.email({ email: normalizedEmail, password })
          : await authClient.signUp.email({
              name: normalizedEmail.split("@")[0] || "Engineer",
              email: normalizedEmail,
              password,
            });

      if (result.error) {
        setMessage(result.error.message || "Authentication failed.");
        return;
      }

      const authenticated = await completeAuthentication(false);
      if (authenticated) return;

      if (mode === "signup") {
        const recovery = await authClient.signIn.email({
          email: normalizedEmail,
          password,
        });
        if (recovery.error) {
          setMessage(
            recovery.error.message ||
              "Your account was created, but KIDE could not start the session. Please sign in.",
          );
          return;
        }
        await completeAuthentication(true);
        return;
      }

      setMessage("Your sign-in session could not be validated. Please sign in again.");
    } finally {
      setBusy(false);
    }
  }

  async function google() {
    if (!readiness?.operational || !readiness.googleConfigured) {
      setMessage(
        readiness?.operational
          ? "Google sign-in is not configured. Use email and password, or configure GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET."
          : readiness
            ? authReadinessSummary(readiness)
            : "Authentication is unavailable on this deployment.",
      );
      return;
    }

    setBusy(true);
    setMessage("");
    window.sessionStorage.setItem(OAUTH_PENDING_KEY, "1");

    try {
      const result = await authClient.signIn.social({
        provider: "google",
        callbackURL: "/auth",
      });

      if (result.error) {
        window.sessionStorage.removeItem(OAUTH_PENDING_KEY);
        setMessage(result.error.message || "Google sign-in failed.");
      }
    } finally {
      setBusy(false);
    }
  }

  const authReady = readiness?.operational === true;
  const readinessIssues = readiness ? authReadinessIssues(readiness) : [];

  return (
    <main className="grid min-h-screen lg:grid-cols-[1.1fr_0.9fr]">
      <section className="hidden border-r border-border bg-card/70 p-12 lg:flex lg:flex-col">
        <a href="/" className="flex items-center gap-2 text-sm font-semibold">
          <img src="/favicon.png" alt="" className="size-8" />
          KIDE
        </a>
        <div className="my-auto max-w-lg">
          <div className="mb-6 grid size-12 place-items-center rounded-md border border-capability/40 bg-capability/10">
            <Network className="text-capability" />
          </div>
          <p className="text-4xl font-semibold leading-tight">
            Engineering decisions,
            <br />
            with evidence attached.
          </p>
          <p className="mt-5 text-base leading-relaxed text-muted-foreground">
            Create explainable control designs from requirements, device knowledge, and qualified
            synthesis rules.
          </p>
          <div className="mt-10 grid grid-cols-2 gap-4">
            <Benefit
              icon={ShieldCheck}
              title="Tenant isolated"
              body="Organization data is protected at every access boundary."
            />
            <Benefit
              icon={KeyRound}
              title="Auditable by design"
              body="Every synthesis result carries provenance and validation evidence."
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          KIDE · Knowledge-Integrated Design Environment
        </p>
      </section>

      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <Button asChild variant="ghost" size="sm" className="mb-8">
            <a href="/">
              <ArrowLeft />
              Back to KIDE
            </a>
          </Button>
          <p className="text-xs font-semibold uppercase text-primary">Secure workspace</p>
          <h1 className="mt-2 text-2xl font-semibold">
            {mode === "signin" ? "Welcome back" : "Create your account"}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {mode === "signin"
              ? "Continue to your engineering organization."
              : "Start a governed KIDE workspace for your team."}
          </p>

          {readiness && !readiness.operational && (
            <div
              role="alert"
              className="mt-5 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
            >
              <p className="font-semibold">Authentication is unavailable on this deployment.</p>
              <ul className="mt-2 space-y-2">
                {readinessIssues.map((issue) => (
                  <li key={issue.code}>
                    <span>{issue.message}</span>{" "}
                    <span className="font-mono text-[11px]">{issue.operatorHint}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] text-muted-foreground">
                No Supabase account or key is required.
              </p>
            </div>
          )}

          {readiness?.googleConfigured && (
            <>
              <Button
                variant="outline"
                className="mt-7 w-full"
                onClick={() => void google()}
                disabled={busy || !authReady}
              >
                <span className="font-semibold">G</span>
                Continue with Google
              </Button>

              <div className="my-5 flex items-center gap-3 text-[10px] text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                OR USE EMAIL
                <span className="h-px flex-1 bg-border" />
              </div>
            </>
          )}

          <form
            onSubmit={(event) => void submit(event)}
            className={readiness?.googleConfigured ? "space-y-4" : "mt-7 space-y-4"}
          >
            <div>
              <Label htmlFor="email">Work email</Label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                disabled={!authReady}
                aria-invalid={Boolean(message)}
                aria-describedby={message ? "auth-form-error" : undefined}
                className="mt-1.5"
                placeholder="engineer@company.com"
              />
            </div>
            <div>
              <div className="flex justify-between">
                <Label htmlFor="password">Password</Label>
                {mode === "signin" && (
                  <span className="text-xs text-muted-foreground">Self-hosted account</span>
                )}
              </div>
              <Input
                id="password"
                type="password"
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                minLength={8}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                disabled={!authReady}
                aria-invalid={Boolean(message)}
                aria-describedby={message ? "auth-form-error" : undefined}
                className="mt-1.5"
              />
            </div>
            <div
              id="auth-form-error"
              role="alert"
              aria-live="assertive"
              aria-atomic="true"
              className={
                message ? "rounded-md border border-border bg-secondary/40 p-3 text-xs" : "sr-only"
              }
            >
              {message}
            </div>
            <Button type="submit" className="w-full" disabled={busy || !authReady}>
              {busy ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}
            </Button>
          </form>

          <p className="mt-6 text-center text-sm text-muted-foreground">
            {mode === "signin" ? "New to KIDE?" : "Already have an account?"}{" "}
            <button
              type="button"
              className="font-medium text-primary disabled:opacity-50"
              disabled={!authReady}
              onClick={() => setMode(mode === "signin" ? "signup" : "signin")}
            >
              {mode === "signin" ? "Create account" : "Sign in"}
            </button>
          </p>
        </div>
      </section>
    </main>
  );
}

function Benefit({
  icon: Icon,
  title,
  body,
}: {
  icon: typeof ShieldCheck;
  title: string;
  body: string;
}) {
  return (
    <div className="border-l-2 border-primary pl-3">
      <Icon className="mb-2 size-4 text-primary" />
      <p className="text-sm font-medium">{title}</p>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{body}</p>
    </div>
  );
}
