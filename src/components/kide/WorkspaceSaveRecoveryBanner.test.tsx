import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setActiveProject } from "@/lib/active-project";
import {
  clearWorkspaceAccess,
  setWorkspaceAccess,
  setWorkspaceAccessLoading,
} from "@/lib/kide/workspace-access";
import { clearWorkspaceSaveState, setWorkspaceSaveState } from "@/lib/kide/workspace-save-state";
import { clearWorkspace, replaceWorkspaceSources } from "@/lib/kide/workspace-store";
import {
  WorkspaceSaveRecoveryBanner,
  exportWorkspaceLocalBackup,
} from "@/components/kide/WorkspaceSaveRecoveryBanner";

const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock("@/lib/active-project", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/active-project")>();
  return {
    ...actual,
    useActiveProject: () => actual.getActiveProject(),
  };
});

vi.mock("sonner", () => ({
  toast: toastMocks,
}));

const PROJECT = { projectId: "project-1", organizationId: "org-1" };

function renderBanner() {
  return renderToStaticMarkup(<WorkspaceSaveRecoveryBanner />);
}

describe("WorkspaceSaveRecoveryBanner", () => {
  beforeEach(() => {
    setActiveProject(null, { force: true });
    clearWorkspaceAccess();
    clearWorkspaceSaveState();
    clearWorkspace();
    toastMocks.error.mockReset();
    toastMocks.success.mockReset();
  });

  it("does not render when workspace is not ready or status is healthy", () => {
    setActiveProject(PROJECT, { force: true });
    setWorkspaceAccessLoading(PROJECT.projectId);
    setWorkspaceSaveState({
      projectId: PROJECT.projectId,
      status: "error",
      savedAt: null,
      message: "network error",
    });
    expect(renderBanner()).toBe("");

    setWorkspaceAccess(PROJECT.projectId, true);
    for (const status of [
      "idle",
      "loading",
      "load-error",
      "saving",
      "saved",
      "read-only",
    ] as const) {
      setWorkspaceSaveState({
        projectId: PROJECT.projectId,
        status,
        savedAt: "2026-09-28T10:00:00.000Z",
        message: null,
      });
      expect(renderBanner()).toBe("");
    }
  });

  it("renders Retry save and Export local backup on error", () => {
    setActiveProject(PROJECT, { force: true });
    setWorkspaceAccess(PROJECT.projectId, true);
    setWorkspaceSaveState({
      projectId: PROJECT.projectId,
      status: "error",
      savedAt: "2026-09-28T10:00:00.000Z",
      message: "Save failed due to network error.",
    });

    const html = renderBanner();
    expect(html).toContain('role="alert"');
    expect(html).toContain("These models are still in this browser and are not safely saved.");
    expect(html).toContain("Save failed due to network error.");
    expect(html).toContain("Retry save (keep edits)");
    expect(html).toContain("Export local backup");
    expect(html).not.toContain("Reload project");
  });

  it("renders Export local backup without retry or reload on offline", () => {
    setActiveProject(PROJECT, { force: true });
    setWorkspaceAccess(PROJECT.projectId, true);
    setWorkspaceSaveState({
      projectId: PROJECT.projectId,
      status: "offline",
      savedAt: "2026-09-28T10:00:00.000Z",
      message: "Browser is offline. Unsaved changes will retry when connectivity returns.",
    });

    const html = renderBanner();
    expect(html).toContain('role="alert"');
    expect(html).toContain("Browser is offline.");
    expect(html).toContain("Export local backup");
    expect(html).not.toContain("Retry save (keep edits)");
    expect(html).not.toContain("Reload project");
  });

  it("renders Export local backup and Reload project without retry on conflict", () => {
    setActiveProject(PROJECT, { force: true });
    setWorkspaceAccess(PROJECT.projectId, true);
    replaceWorkspaceSources({ "models/Zone.dml": "data Zone { temp: number }" });
    setWorkspaceSaveState({
      projectId: PROJECT.projectId,
      status: "conflict",
      savedAt: "2026-09-28T10:00:00.000Z",
      message:
        "This project changed in another browser session. Your local edits are preserved; reload before saving again.",
    });

    const html = renderBanner();
    expect(html).toContain('role="alert"');
    expect(html).toContain("This project changed in another browser session.");
    expect(html).toContain("Export local backup");
    expect(html).toContain("Reload project");
    expect(html).not.toContain("Retry save (keep edits)");
  });

  it("reports an error when exporting an empty workspace backup", () => {
    expect(exportWorkspaceLocalBackup({})).toBe(false);
    expect(toastMocks.error).toHaveBeenCalledWith("This workspace has no models to export.");
  });

  it("exports a verified JSON backup download when workspace sources exist", () => {
    const click = vi.fn();
    const createObjectURL = vi.fn(() => "blob:backup");
    const revokeObjectURL = vi.fn();
    const fakeLink = { href: "", download: "", click };

    vi.stubGlobal("document", { createElement: vi.fn(() => fakeLink) });
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;

    try {
      expect(exportWorkspaceLocalBackup({ "Zone.dml": "data Zone { temp: number }" })).toBe(true);
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(fakeLink.href).toBe("blob:backup");
      expect(fakeLink.download).toBe("kide-unsaved-model-backup.json");
      expect(click).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:backup");
      expect(toastMocks.success).toHaveBeenCalledTimes(1);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      vi.unstubAllGlobals();
    }
  });
});
