import { describe, expect, it } from "vitest";
import type { ActiveProject } from "@/lib/active-project";
import type { WorkspaceAccessState } from "@/lib/kide/workspace-access";
import {
  deriveEngineeringWorkspaceReadiness,
  workspaceReadinessSubtitle,
} from "@/lib/kide/workspace-readiness";
import type { WorkspaceSaveState } from "@/lib/kide/workspace-save-state";

const PROJECT: ActiveProject = {
  projectId: "proj-1",
  organizationId: "org-1",
};

const IDLE_ACCESS: WorkspaceAccessState = {
  projectId: null,
  status: "idle",
  canEdit: false,
};

const IDLE_SAVE: WorkspaceSaveState = {
  projectId: null,
  status: "idle",
  savedAt: null,
  message: null,
};

describe("deriveEngineeringWorkspaceReadiness", () => {
  it("returns no-project when no active project is selected", () => {
    expect(deriveEngineeringWorkspaceReadiness(null, IDLE_ACCESS, IDLE_SAVE)).toEqual({
      status: "no-project",
      projectId: null,
      canEdit: false,
      message: null,
    });
  });

  it("returns loading while the active project working copy is being fetched", () => {
    expect(
      deriveEngineeringWorkspaceReadiness(
        PROJECT,
        { projectId: "proj-1", status: "loading", canEdit: false },
        { projectId: "proj-1", status: "loading", savedAt: null, message: null },
      ),
    ).toEqual({
      status: "loading",
      projectId: "proj-1",
      canEdit: false,
      message: null,
    });
  });

  it("returns load-error when loadProjectWorkingCopy fails while online", () => {
    expect(
      deriveEngineeringWorkspaceReadiness(PROJECT, IDLE_ACCESS, {
        projectId: "proj-1",
        status: "load-error",
        savedAt: null,
        message: "Database connection timed out.",
      }),
    ).toEqual({
      status: "load-error",
      projectId: "proj-1",
      canEdit: false,
      message: "Database connection timed out.",
    });
  });

  it("returns offline when the browser is disconnected during initial load", () => {
    expect(
      deriveEngineeringWorkspaceReadiness(PROJECT, IDLE_ACCESS, {
        projectId: "proj-1",
        status: "offline",
        savedAt: null,
        message: "Browser is offline.",
      }),
    ).toEqual({
      status: "offline",
      projectId: "proj-1",
      canEdit: false,
      message: "Browser is offline.",
    });
  });

  it("returns ready when workspace access is ready for the active project", () => {
    expect(
      deriveEngineeringWorkspaceReadiness(
        PROJECT,
        { projectId: "proj-1", status: "ready", canEdit: true },
        {
          projectId: "proj-1",
          status: "saved",
          savedAt: "2026-12-30T00:00:00.000Z",
          message: null,
        },
      ),
    ).toEqual({
      status: "ready",
      projectId: "proj-1",
      canEdit: true,
      message: null,
    });
  });

  it("never hides an already loaded workspace when autosave fails, conflicts, or goes offline", () => {
    const readyAccess: WorkspaceAccessState = {
      projectId: "proj-1",
      status: "ready",
      canEdit: true,
    };

    for (const status of ["error", "conflict", "offline", "saving"] as const) {
      expect(
        deriveEngineeringWorkspaceReadiness(PROJECT, readyAccess, {
          projectId: "proj-1",
          status,
          savedAt: "2026-12-30T00:00:00.000Z",
          message: "Transient write error",
        }),
      ).toEqual({
        status: "ready",
        projectId: "proj-1",
        canEdit: true,
        message: null,
      });
    }
  });

  it("does not treat save error status as a load failure when access is not ready", () => {
    expect(
      deriveEngineeringWorkspaceReadiness(PROJECT, IDLE_ACCESS, {
        projectId: "proj-1",
        status: "error",
        savedAt: null,
        message: "Save failed",
      }),
    ).toEqual({
      status: "loading",
      projectId: "proj-1",
      canEdit: false,
      message: "Save failed",
    });
  });

  it("ignores stale workspace access and save state from another project", () => {
    expect(
      deriveEngineeringWorkspaceReadiness(
        PROJECT,
        { projectId: "proj-other", status: "ready", canEdit: true },
        {
          projectId: "proj-other",
          status: "load-error",
          savedAt: null,
          message: "Stale error",
        },
      ),
    ).toEqual({
      status: "loading",
      projectId: "proj-1",
      canEdit: false,
      message: null,
    });
  });

  it("provides concise header subtitles for every readiness status", () => {
    expect(workspaceReadinessSubtitle("no-project")).toBe("No project selected");
    expect(workspaceReadinessSubtitle("loading")).toBe("Loading workspace…");
    expect(workspaceReadinessSubtitle("load-error")).toBe("Workspace unavailable");
    expect(workspaceReadinessSubtitle("offline")).toBe("Workspace unavailable");
    expect(workspaceReadinessSubtitle("ready")).toBe("Workspace ready");
  });
});
