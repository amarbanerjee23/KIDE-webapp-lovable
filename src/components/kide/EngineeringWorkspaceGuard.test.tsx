import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setActiveProject } from "@/lib/active-project";
import {
  clearWorkspaceAccess,
  setWorkspaceAccess,
  setWorkspaceAccessLoading,
} from "@/lib/kide/workspace-access";
import { clearWorkspaceSaveState, setWorkspaceSaveState } from "@/lib/kide/workspace-save-state";
import { EngineeringWorkspaceGuard } from "@/components/kide/EngineeringWorkspaceGuard";

vi.mock("@/lib/active-project", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/active-project")>();
  return {
    ...actual,
    useActiveProject: () => actual.getActiveProject(),
  };
});

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...props }: { to: string; children: ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

const PROJECT = { projectId: "project-1", organizationId: "org-1" };

function renderGuard() {
  return renderToStaticMarkup(
    <EngineeringWorkspaceGuard>
      <div>Engineering view content</div>
    </EngineeringWorkspaceGuard>,
  );
}

describe("EngineeringWorkspaceGuard", () => {
  beforeEach(() => {
    setActiveProject(null, { force: true });
    clearWorkspaceAccess();
    clearWorkspaceSaveState();
  });

  it("prompts to choose a project when no active project is selected", () => {
    const html = renderGuard();
    expect(html).toContain("Choose a project first");
    expect(html).toContain("Choose project");
    expect(html).not.toContain("Engineering view content");
  });

  it("renders the load error card with Retry loading on load-error", () => {
    setActiveProject(PROJECT, { force: true });
    setWorkspaceSaveState({
      projectId: PROJECT.projectId,
      status: "load-error",
      savedAt: null,
      message: "Could not load project working copy.",
    });

    const html = renderGuard();
    expect(html).toContain("Project workspace could not be loaded");
    expect(html).toContain("Could not load project working copy.");
    expect(html).toContain("Retry loading");
    expect(html).toContain("Choose another project");
    expect(html).not.toContain("Loading project workspace");
    expect(html).not.toContain("Engineering view content");
  });

  it("renders the offline card when workspace load is blocked offline", () => {
    setActiveProject(PROJECT, { force: true });
    setWorkspaceSaveState({
      projectId: PROJECT.projectId,
      status: "offline",
      savedAt: null,
      message: "Browser is offline. KIDE will retry workspace loading after connectivity returns.",
    });

    const html = renderGuard();
    expect(html).toContain("Project workspace is unavailable offline");
    expect(html).toContain("Browser is offline.");
    expect(html).not.toContain("Engineering view content");
  });

  it("renders the loading card while workspace access is loading", () => {
    setActiveProject(PROJECT, { force: true });
    setWorkspaceAccessLoading(PROJECT.projectId);
    setWorkspaceSaveState({
      projectId: PROJECT.projectId,
      status: "loading",
      savedAt: null,
      message: null,
    });

    const html = renderGuard();
    expect(html).toContain("Loading project workspace…");
    expect(html).not.toContain("Project workspace could not be loaded");
    expect(html).not.toContain("Engineering view content");
  });

  it("renders children when workspace access is ready, even during autosave error or conflict", () => {
    setActiveProject(PROJECT, { force: true });
    setWorkspaceAccess(PROJECT.projectId, true);

    for (const status of ["saved", "error", "conflict", "offline"] as const) {
      setWorkspaceSaveState({
        projectId: PROJECT.projectId,
        status,
        savedAt: "2026-09-28T10:00:00.000Z",
        message: "status detail",
      });
      const html = renderGuard();
      expect(html).toContain("Engineering view content");
      expect(html).not.toContain("Project workspace could not be loaded");
    }
  });
});
