import { describe, expect, it, vi } from "vitest";
import {
  createSessionReconciler,
  FOCUS_RECONCILE_COOLDOWN_MS,
  resolveHydratedSessionState,
  shouldInvalidateOnAuthenticated,
} from "./session-coordinator";
import { isPathSessionVerified, type BrowserSessionState } from "./session-policy";

describe("auth session coordinator", () => {
  it("keeps protected routes verified immediately from beforeLoad hydration across transitions", () => {
    for (const pathname of ["/projects", "/designer", "/models", "/workbench"]) {
      const state = resolveHydratedSessionState(pathname, {
        sessionStatus: "authenticated",
        verifiedPath: pathname,
        userId: "user-1",
      });
      expect(state).toEqual({ status: "authenticated", verifiedPath: pathname });
      expect(isPathSessionVerified(pathname, state)).toBe(true);
    }
  });

  it("refuses to authorize a protected route when hydrated verifiedPath does not match", () => {
    const state = resolveHydratedSessionState("/designer", {
      sessionStatus: "authenticated",
      verifiedPath: "/projects",
      userId: "user-1",
    });
    expect(isPathSessionVerified("/designer", state)).toBe(false);
  });

  it("does not invalidate queries or router on focus when the same user remains authenticated", async () => {
    const states: BrowserSessionState[] = [];
    const invalidateQueries = vi.fn();
    const invalidateRouter = vi.fn();
    const clearCaches = vi.fn();
    const replaceLocation = vi.fn();
    const getSession = vi.fn(async () => ({
      session: { id: "sess-1" },
      user: { id: "user-1" },
    }));

    const reconciler = createSessionReconciler(
      "/designer",
      { status: "authenticated", userId: "user-1" },
      {
        getSession,
        clearCaches,
        invalidateQueries,
        invalidateRouter,
        rememberRedirect: vi.fn(),
        replaceLocation,
        currentTarget: () => "/designer",
        onStateChange: (next) => states.push(next),
        now: () => 5000,
        sleep: async () => {},
      },
    );

    await reconciler.reconcile("focus");

    expect(getSession).toHaveBeenCalledTimes(1);
    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(invalidateRouter).not.toHaveBeenCalled();
    expect(clearCaches).not.toHaveBeenCalled();
    expect(replaceLocation).not.toHaveBeenCalled();
    // Never resets state to "checking" during a calm focus verification.
    expect(states).toEqual([{ status: "authenticated", verifiedPath: "/designer" }]);
  });

  it("throttles paired visibilitychange and focus events within the cooldown window", async () => {
    let clock = 10_000;
    const getSession = vi.fn(async () => ({
      session: { id: "sess-1" },
      user: { id: "user-1" },
    }));

    const reconciler = createSessionReconciler(
      "/workbench",
      { status: "authenticated", userId: "user-1" },
      {
        getSession,
        clearCaches: vi.fn(),
        invalidateQueries: vi.fn(),
        invalidateRouter: vi.fn(),
        rememberRedirect: vi.fn(),
        replaceLocation: vi.fn(),
        currentTarget: () => "/workbench",
        onStateChange: vi.fn(),
        now: () => clock,
        sleep: async () => {},
      },
    );

    await reconciler.reconcile("visibility");
    clock += 100;
    await reconciler.reconcile("focus");

    expect(getSession).toHaveBeenCalledTimes(1);

    clock += FOCUS_RECONCILE_COOLDOWN_MS;
    await reconciler.reconcile("focus");

    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it("invalidates queries and router on user change, auth transition, or AUTH_CHANGED_EVENT", async () => {
    expect(
      shouldInvalidateOnAuthenticated(
        { status: "authenticated", userId: "user-1" },
        "user-1",
        "focus",
      ),
    ).toBe(false);
    expect(
      shouldInvalidateOnAuthenticated(
        { status: "authenticated", userId: "user-1" },
        "user-2",
        "focus",
      ),
    ).toBe(true);
    expect(
      shouldInvalidateOnAuthenticated({ status: "anonymous", userId: null }, "user-1", "focus"),
    ).toBe(true);
    expect(
      shouldInvalidateOnAuthenticated(
        { status: "authenticated", userId: "user-1" },
        "user-1",
        "auth-changed",
      ),
    ).toBe(true);

    let clock = 20_000;
    const invalidateQueries = vi.fn();
    const invalidateRouter = vi.fn();
    const getSession = vi
      .fn()
      .mockResolvedValueOnce({ session: { id: "sess-2" }, user: { id: "user-2" } })
      .mockResolvedValueOnce({ session: { id: "sess-2" }, user: { id: "user-2" } });

    const reconciler = createSessionReconciler(
      "/projects",
      { status: "authenticated", userId: "user-1" },
      {
        getSession,
        clearCaches: vi.fn(),
        invalidateQueries,
        invalidateRouter,
        rememberRedirect: vi.fn(),
        replaceLocation: vi.fn(),
        currentTarget: () => "/projects",
        onStateChange: vi.fn(),
        now: () => clock,
        sleep: async () => {},
      },
    );

    // User switched in another tab.
    await reconciler.reconcile("focus");
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    expect(invalidateRouter).toHaveBeenCalledTimes(1);

    // Explicit AUTH_CHANGED_EVENT is never throttled even within cooldown.
    clock += 10;
    await reconciler.reconcile("auth-changed");
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
    expect(invalidateRouter).toHaveBeenCalledTimes(2);
  });

  it("clears caches, remembers redirect, and replaces location to / when session expires on focus", async () => {
    const states: BrowserSessionState[] = [];
    const clearCaches = vi.fn();
    const rememberRedirect = vi.fn();
    const replaceLocation = vi.fn();
    const invalidateQueries = vi.fn();
    const invalidateRouter = vi.fn();

    const reconciler = createSessionReconciler(
      "/models",
      { status: "authenticated", userId: "user-1" },
      {
        getSession: vi.fn(async () => null),
        clearCaches,
        invalidateQueries,
        invalidateRouter,
        rememberRedirect,
        replaceLocation,
        currentTarget: () => "/models?tab=activity",
        onStateChange: (next) => states.push(next),
        now: () => 30_000,
        sleep: async () => {},
      },
    );

    await reconciler.reconcile("focus");

    expect(states).toEqual([{ status: "anonymous", verifiedPath: null }]);
    expect(clearCaches).toHaveBeenCalledTimes(1);
    expect(rememberRedirect).toHaveBeenCalledWith("/models?tab=activity");
    expect(replaceLocation).toHaveBeenCalledWith("/");
    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(invalidateRouter).not.toHaveBeenCalled();
  });

  it("clears caches without redirecting when anonymous on a public route", async () => {
    const clearCaches = vi.fn();
    const rememberRedirect = vi.fn();
    const replaceLocation = vi.fn();

    const reconciler = createSessionReconciler(
      "/",
      { status: "authenticated", userId: "user-1" },
      {
        getSession: vi.fn(async () => null),
        clearCaches,
        invalidateQueries: vi.fn(),
        invalidateRouter: vi.fn(),
        rememberRedirect,
        replaceLocation,
        currentTarget: () => "/",
        onStateChange: vi.fn(),
        now: () => 40_000,
        sleep: async () => {},
      },
    );

    await reconciler.reconcile("focus");

    expect(clearCaches).toHaveBeenCalledTimes(1);
    expect(rememberRedirect).not.toHaveBeenCalled();
    expect(replaceLocation).not.toHaveBeenCalled();
  });
});
