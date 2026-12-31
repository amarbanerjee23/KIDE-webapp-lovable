import { useActiveProject, type ActiveProject } from "@/lib/active-project";
import { useWorkspaceAccess, type WorkspaceAccessState } from "@/lib/kide/workspace-access";
import {
  isWorkspaceLoadFailure,
  useWorkspaceSaveState,
  type WorkspaceSaveState,
} from "@/lib/kide/workspace-save-state";

export type EngineeringWorkspaceReadinessStatus =
  "no-project" | "loading" | "load-error" | "offline" | "ready";

export interface EngineeringWorkspaceReadiness {
  status: EngineeringWorkspaceReadinessStatus;
  projectId: string | null;
  canEdit: boolean;
  message: string | null;
}

export function deriveEngineeringWorkspaceReadiness(
  activeProject: ActiveProject | null,
  workspaceAccess: WorkspaceAccessState,
  saveState: WorkspaceSaveState,
): EngineeringWorkspaceReadiness {
  if (!activeProject) {
    return {
      status: "no-project",
      projectId: null,
      canEdit: false,
      message: null,
    };
  }

  if (workspaceAccess.status === "ready" && workspaceAccess.projectId === activeProject.projectId) {
    return {
      status: "ready",
      projectId: activeProject.projectId,
      canEdit: workspaceAccess.canEdit,
      message: null,
    };
  }

  const activeSaveState = saveState.projectId === activeProject.projectId ? saveState : null;

  if (activeSaveState && isWorkspaceLoadFailure(activeSaveState.status)) {
    return {
      status: "load-error",
      projectId: activeProject.projectId,
      canEdit: false,
      message: activeSaveState.message,
    };
  }

  if (activeSaveState?.status === "offline") {
    return {
      status: "offline",
      projectId: activeProject.projectId,
      canEdit: false,
      message: activeSaveState.message,
    };
  }

  return {
    status: "loading",
    projectId: activeProject.projectId,
    canEdit: false,
    message: activeSaveState?.message ?? null,
  };
}

export function useEngineeringWorkspaceReadiness(): EngineeringWorkspaceReadiness {
  const activeProject = useActiveProject();
  const workspaceAccess = useWorkspaceAccess();
  const saveState = useWorkspaceSaveState();

  return deriveEngineeringWorkspaceReadiness(activeProject, workspaceAccess, saveState);
}

export function workspaceReadinessSubtitle(status: EngineeringWorkspaceReadinessStatus): string {
  switch (status) {
    case "no-project":
      return "No project selected";
    case "loading":
      return "Loading workspace…";
    case "load-error":
    case "offline":
      return "Workspace unavailable";
    case "ready":
      return "Workspace ready";
  }
}
