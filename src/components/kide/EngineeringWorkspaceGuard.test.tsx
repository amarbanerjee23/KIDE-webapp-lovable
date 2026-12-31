import React, { type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearActiveProject, setActiveProject } from "@/lib/active-project";
import {
  clearWorkspaceAccess,
  setWorkspaceAccess,
  setWorkspaceAccessLoading,
} from "@/lib/kide/workspace-access";
import { clearWorkspaceSaveState, setWorkspaceSaveState } from "@/lib/kide/workspace-save-state";
import { clearWorkspace } from "@/lib/kide/workspace-store";

const reloadSpy = vi.fn();
const capturedButtonHandlers = new Map<string, () => void>();

vi.mock("@/components/ui/button", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/button")>();
  return {
    ...actual,
    Button: (props: React.ComponentProps<typeof actual.Button>) => {
      if (typeof props.children === "string" && typeof props.onClick === "function") {
        capturedButtonHandlers.set(props.children, props.onClick as () => void);
      }
      return React.createElement(actual.Button, props);
    },
  };
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({ to, children, ...props }: { to: string; children?: ReactNode }) =>
      React.createElement("a", { href: to, ...props }, children),
    useRouter: () => ({ history: { back: vi.fn() } }),
    useCanGoBack: () => false,
  };
});

vi.mock("@tanstack/react-start", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-start")>();
  return {
    ...actual,
    useServerFn: () => vi.fn().mockResolvedValue({ configured: false, reachable: false }),
  };
});

vi.mock("@/lib/active-project", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/active-project")>();
  return {
    ...actual,
    useActiveProject: () => actual.getActiveProject(),
  };
});

vi.mock("@/lib/kide/workspace-reload", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/kide/workspace-reload")>();
  return {
    ...actual,
    requestWorkspaceReload: (...args: Parameters<typeof actual.requestWorkspaceReload>) => {
      reloadSpy(...args);
      return actual.requestWorkspaceReload(...args);
    },
  };
});

vi.mock("@/components/kide/useActiveProjectDetails", () => ({
  useActiveProjectDetails: () => ({
    details: {
      organizationId: "org-1",
      organizationName: "Aero Systems",
      projectId: "proj-1",
      projectName: "Flight Controls",
      status: "draft",
      currentStage: 1,
    },
    loading: false,
    error: null,
    retry: vi.fn(),
  }),
}));

vi.mock("@/components/kide/WorkspaceHeader", () => ({
  WorkspaceHeader: () => React.createElement("header", null, "Workspace header"),
}));

import { EngineeringWorkspaceGuard } from "@/components/kide/EngineeringWorkspaceGuard";
import { Route as TrustRoute } from "@/routes/trust";
import { Route as WorkbenchRoute } from "@/routes/workbench";
import { Route as DesignerRoute } from "@/routes/designer";
import { Route as CatalogueRoute } from "@/routes/catalogue";
import { Route as ScenarioRoute } from "@/routes/scenario";

describe("EngineeringWorkspaceGuard", () => {
  beforeEach(() => {
    clearActiveProject();
    clearWorkspaceAccess();
    clearWorkspaceSaveState();
    clearWorkspace();
    reloadSpy.mockClear();
    capturedButtonHandlers.clear();
  });

  it("renders the no-project card when no project is selected", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        EngineeringWorkspaceGuard,
        null,
        React.createElement("div", null, "Protected content"),
      ),
    );
    expect(html).toContain("Choose a project first");
    expect(html).toContain("Choose project");
    expect(html).not.toContain("Protected content");
  });

  it("renders the loading card while the workspace is loading", () => {
    setActiveProject({ projectId: "proj-1", organizationId: "org-1" });
    setWorkspaceAccessLoading("proj-1");
    setWorkspaceSaveState({
      projectId: "proj-1",
      status: "loading",
      savedAt: null,
      message: null,
    });

    const html = renderToStaticMarkup(
      React.createElement(
        EngineeringWorkspaceGuard,
        null,
        React.createElement("div", null, "Protected content"),
      ),
    );
    expect(html).toContain("Loading project workspace…");
    expect(html).not.toContain("Protected content");
  });

  it("renders the load-error recovery card with Retry loading and Choose another project", () => {
    setActiveProject({ projectId: "proj-1", organizationId: "org-1" });
    clearWorkspaceAccess();
    setWorkspaceSaveState({
      projectId: "proj-1",
      status: "load-error",
      savedAt: null,
      message: "Could not reach PostgreSQL.",
    });

    const html = renderToStaticMarkup(
      React.createElement(
        EngineeringWorkspaceGuard,
        null,
        React.createElement("div", null, "Protected content"),
      ),
    );
    expect(html).toContain("Project workspace could not be loaded");
    expect(html).toContain("Could not reach PostgreSQL.");
    expect(html).toContain("Retry loading");
    expect(html).toContain("Choose another project");
    expect(html).not.toContain("Protected content");

    const retryHandler = capturedButtonHandlers.get("Retry loading");
    expect(retryHandler).toBeTypeOf("function");
    retryHandler?.();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("renders the offline card with Retry loading while offline", () => {
    setActiveProject({ projectId: "proj-1", organizationId: "org-1" });
    clearWorkspaceAccess();
    setWorkspaceSaveState({
      projectId: "proj-1",
      status: "offline",
      savedAt: null,
      message: "Browser is offline. KIDE will retry workspace loading after connectivity returns.",
    });

    const html = renderToStaticMarkup(
      React.createElement(
        EngineeringWorkspaceGuard,
        null,
        React.createElement("div", null, "Protected content"),
      ),
    );
    expect(html).toContain("Project workspace is unavailable offline");
    expect(html).toContain("Retry loading");
    expect(html).not.toContain("Protected content");

    const retryHandler = capturedButtonHandlers.get("Retry loading");
    expect(retryHandler).toBeTypeOf("function");
    retryHandler?.();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("renders children when workspace access is ready, even if autosave later enters error status", () => {
    setActiveProject({ projectId: "proj-1", organizationId: "org-1" });
    setWorkspaceAccess("proj-1", true);
    setWorkspaceSaveState({
      projectId: "proj-1",
      status: "error",
      savedAt: "2026-12-30T00:00:00.000Z",
      message: "Autosave failed",
    });

    const html = renderToStaticMarkup(
      React.createElement(
        EngineeringWorkspaceGuard,
        null,
        React.createElement("div", null, "Protected content"),
      ),
    );
    expect(html).toContain("Protected content");
    expect(html).not.toContain("Project workspace could not be loaded");
  });
});

describe("newly guarded engineering routes", () => {
  const routes = [
    {
      name: "/trust",
      Component: TrustRoute.options.component!,
      forbiddenOnNotReady: ["Release blocked", "Ready for release", "Release gates"],
      expectedOnEmptyReady: "Release gates",
    },
    {
      name: "/workbench",
      Component: WorkbenchRoute.options.component!,
      forbiddenOnNotReady: ["Empty", "Engineering flow", "No model files yet"],
      expectedOnEmptyReady: "No model files yet",
    },
    {
      name: "/designer",
      Component: DesignerRoute.options.component!,
      forbiddenOnNotReady: ["No activity workflow in this project"],
      expectedOnEmptyReady: "No activity workflow in this project",
    },
    {
      name: "/catalogue",
      Component: CatalogueRoute.options.component!,
      forbiddenOnNotReady: [
        "No capability matches that search.",
        "No capabilities are authored in this project yet.",
      ],
      expectedOnEmptyReady: "No capabilities are authored in this project yet.",
    },
    {
      name: "/scenario",
      Component: ScenarioRoute.options.component!,
      forbiddenOnNotReady: ["No workflow · 0 steps", "Workflow steps"],
      expectedOnEmptyReady: "No workflow · 0 steps",
    },
  ];

  beforeEach(() => {
    clearActiveProject();
    clearWorkspaceAccess();
    clearWorkspaceSaveState();
    clearWorkspace();
  });

  for (const route of routes) {
    it(`${route.name} renders no-project guidance and withholds empty/blocker states when unselected`, () => {
      const html = renderToStaticMarkup(React.createElement(route.Component));
      expect(html).toContain("Choose a project first");
      for (const forbidden of route.forbiddenOnNotReady) {
        expect(html).not.toContain(forbidden);
      }
    });

    it(`${route.name} renders load-error recovery and withholds empty/blocker states on load-error`, () => {
      setActiveProject({ projectId: "proj-1", organizationId: "org-1" });
      clearWorkspaceAccess();
      setWorkspaceSaveState({
        projectId: "proj-1",
        status: "load-error",
        savedAt: null,
        message: "Working copy load failed.",
      });

      const html = renderToStaticMarkup(React.createElement(route.Component));
      expect(html).toContain("Project workspace could not be loaded");
      expect(html).toContain("Retry loading");
      expect(html).toContain("Choose another project");
      for (const forbidden of route.forbiddenOnNotReady) {
        expect(html).not.toContain(forbidden);
      }
    });

    it(`${route.name} renders offline recovery and withholds empty/blocker states when offline`, () => {
      setActiveProject({ projectId: "proj-1", organizationId: "org-1" });
      clearWorkspaceAccess();
      setWorkspaceSaveState({
        projectId: "proj-1",
        status: "offline",
        savedAt: null,
        message: "Browser is offline.",
      });

      const html = renderToStaticMarkup(React.createElement(route.Component));
      expect(html).toContain("Project workspace is unavailable offline");
      expect(html).toContain("Retry loading");
      for (const forbidden of route.forbiddenOnNotReady) {
        expect(html).not.toContain(forbidden);
      }
    });

    it(`${route.name} withholds empty/blocker states while loading`, () => {
      setActiveProject({ projectId: "proj-1", organizationId: "org-1" });
      setWorkspaceAccessLoading("proj-1");
      setWorkspaceSaveState({
        projectId: "proj-1",
        status: "loading",
        savedAt: null,
        message: null,
      });

      const html = renderToStaticMarkup(React.createElement(route.Component));
      expect(html).toContain("Loading project workspace…");
      for (const forbidden of route.forbiddenOnNotReady) {
        expect(html).not.toContain(forbidden);
      }
    });

    it(`${route.name} renders normal empty-project state when ready with zero files`, () => {
      setActiveProject({ projectId: "proj-1", organizationId: "org-1" });
      setWorkspaceAccess("proj-1", true);
      setWorkspaceSaveState({
        projectId: "proj-1",
        status: "saved",
        savedAt: null,
        message: null,
      });

      const html = renderToStaticMarkup(React.createElement(route.Component));
      expect(html).toContain(route.expectedOnEmptyReady);
      expect(html).not.toContain("Project workspace could not be loaded");
      expect(html).not.toContain("Loading project workspace…");
    });
  }
});
