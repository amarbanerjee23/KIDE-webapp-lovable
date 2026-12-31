import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useActiveProject } from "@/lib/active-project";
import { exportModelSet } from "@/lib/kide/model-exchange";
import { useWorkspaceAccess } from "@/lib/kide/workspace-access";
import { requestWorkspaceReload } from "@/lib/kide/workspace-reload";
import { requestWorkspaceSaveRetry } from "@/lib/kide/workspace-save-retry";
import {
  isManualSaveRetryAvailable,
  useWorkspaceSaveState,
  type WorkspaceSaveStatus,
} from "@/lib/kide/workspace-save-state";
import { useWorkspaceSources } from "@/lib/kide/workspace-store";

const RECOVERY_BANNER_STATUSES = new Set<WorkspaceSaveStatus>(["error", "offline", "conflict"]);

export function exportWorkspaceLocalBackup(sources: Record<string, string>): boolean {
  try {
    if (Object.keys(sources).length === 0) {
      toast.error("This workspace has no models to export.");
      return false;
    }
    const doc = exportModelSet(sources);
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "kide-unsaved-model-backup.json";
    link.click();
    URL.revokeObjectURL(url);
    toast.success("Local model backup exported. Keep this file until your project is saved.");
    return true;
  } catch (error) {
    toast.error(error instanceof Error ? error.message : "Could not export model backup.");
    return false;
  }
}

export function WorkspaceSaveRecoveryBanner() {
  const activeProject = useActiveProject();
  const workspaceAccess = useWorkspaceAccess();
  const saveState = useWorkspaceSaveState();
  const sources = useWorkspaceSources();
  const [confirmReload, setConfirmReload] = useState(false);

  const accessReady =
    Boolean(activeProject) &&
    workspaceAccess.status === "ready" &&
    workspaceAccess.projectId === activeProject?.projectId;
  const activeSaveState =
    activeProject && saveState.projectId === activeProject.projectId ? saveState : null;

  if (!accessReady || !activeSaveState || !RECOVERY_BANNER_STATUSES.has(activeSaveState.status)) {
    return null;
  }

  const isConflict = activeSaveState.status === "conflict";
  const detailMessage =
    activeSaveState.message ??
    (isConflict
      ? "Another session saved a newer version of this project. Export a backup of your local edits, then reload the latest project to resume autosave."
      : "Save your local models before leaving this project.");

  const handleConfirmReload = () => {
    setConfirmReload(false);
    requestWorkspaceReload();
  };

  return (
    <>
      <div
        role="alert"
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-destructive/40 bg-destructive/10 px-4 py-2.5 text-xs text-foreground"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-semibold text-foreground">
              These models are still in this browser and are not safely saved.
            </p>
            <p className="mt-0.5 text-muted-foreground">{detailMessage}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {isManualSaveRetryAvailable(activeSaveState.status) && (
            <Button variant="outline" size="sm" onClick={requestWorkspaceSaveRetry}>
              Retry save (keep edits)
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => exportWorkspaceLocalBackup(sources)}>
            Export local backup
          </Button>
          {isConflict && (
            <Button variant="destructive" size="sm" onClick={() => setConfirmReload(true)}>
              Reload project
            </Button>
          )}
        </div>
      </div>

      <AlertDialog open={confirmReload} onOpenChange={setConfirmReload}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reload latest project version?</AlertDialogTitle>
            <AlertDialogDescription>
              Reloading replaces the unsaved edits in this browser with the latest saved version of
              this project and resumes autosave. Export a local backup first if you want to keep
              your current changes.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep local edits</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmReload}>Reload project</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
