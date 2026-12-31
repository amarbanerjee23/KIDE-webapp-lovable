import { beforeEach, describe, expect, it } from "vitest";
import {
  clearWorkspaceSaveState,
  formatWorkspaceSaveLabel,
  getWorkspaceSaveState,
  isManualSaveRetryAvailable,
  isWorkspaceLoadFailure,
  setWorkspaceSaveState,
} from "@/lib/kide/workspace-save-state";

describe("workspace save state", () => {
  beforeEach(() => clearWorkspaceSaveState());

  it("never treats a failed autosave as a failed workspace load", () => {
    expect(isWorkspaceLoadFailure("load-error")).toBe(true);
    for (const status of ["error", "offline", "conflict", "saved", "saving"] as const) {
      expect(isWorkspaceLoadFailure(status)).toBe(false);
    }
    expect(isManualSaveRetryAvailable("error")).toBe(true);
    for (const status of ["load-error", "conflict", "saved", "offline"] as const) {
      expect(isManualSaveRetryAvailable(status)).toBe(false);
    }
  });

  it("starts idle", () => {
    expect(getWorkspaceSaveState()).toEqual({
      projectId: null,
      status: "idle",
      savedAt: null,
      message: null,
    });
  });

  it("records saving and failure state for the active project", () => {
    setWorkspaceSaveState({
      projectId: "project-1",
      status: "saving",
      savedAt: "2026-09-28T10:00:00.000Z",
      message: null,
    });
    expect(getWorkspaceSaveState().status).toBe("saving");

    setWorkspaceSaveState({
      projectId: "project-1",
      status: "error",
      savedAt: "2026-09-28T10:00:00.000Z",
      message: "network unavailable",
    });
    expect(getWorkspaceSaveState()).toMatchObject({
      projectId: "project-1",
      status: "error",
      message: "network unavailable",
    });
  });

  it("formats workspace save status labels consistently including load-error", () => {
    expect(formatWorkspaceSaveLabel("saving")).toBe("Saving…");
    expect(formatWorkspaceSaveLabel("saved")).toBe("Saved");
    expect(formatWorkspaceSaveLabel("read-only")).toBe("Read-only");
    expect(formatWorkspaceSaveLabel("offline")).toBe("Offline");
    expect(formatWorkspaceSaveLabel("conflict")).toBe("Save conflict");
    expect(formatWorkspaceSaveLabel("error")).toBe("Save failed");
    expect(formatWorkspaceSaveLabel("loading")).toBe("Loading…");
    expect(formatWorkspaceSaveLabel("load-error")).toBe("Load failed");
    expect(formatWorkspaceSaveLabel("idle")).toBeNull();
    expect(formatWorkspaceSaveLabel(null)).toBeNull();
    expect(formatWorkspaceSaveLabel(undefined)).toBeNull();
  });
});
