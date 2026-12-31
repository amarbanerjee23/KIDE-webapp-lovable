import { createFileRoute, Link, useLocation } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ArrowLeft,
  Check,
  CircleAlert,
  Download,
  FileCode2,
  Play,
  RotateCcw,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import { MonacoDslEditor } from "@/components/kide/MonacoDslEditor";
import { WorkspaceFileActions } from "@/components/kide/WorkspaceFileActions";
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
import {
  DEFAULT_EXAMPLE_WORKSPACE_ID,
  DSL_LANGUAGES,
  EXAMPLE_WORKSPACES,
  type Diagnostic,
  type WorkspaceFile,
} from "@/lib/dsl";
import { buildWorkspaceLanguageIndex } from "@/lib/dsl/workspace-language-service";
import {
  KrlLspClient,
  resolveKrlLspConfig,
  type KrlLspStatusSnapshot,
} from "@/lib/dsl/krl-lsp-client";
import { useActiveProject } from "@/lib/active-project";
import { useWorkspaceAccess } from "@/lib/kide/workspace-access";
import {
  isManualSaveRetryAvailable,
  isWorkspaceLoadFailure,
  useWorkspaceSaveState,
} from "@/lib/kide/workspace-save-state";
import { requestWorkspaceSaveRetry } from "@/lib/kide/workspace-save-retry";
import { exportModelSet } from "@/lib/kide/model-exchange";
import { buildEngineeringDiagramBundle } from "@/lib/kide/engineering-diagrams";
import { requestWorkspaceReload } from "@/lib/kide/workspace-reload";
import {
  linkFrom,
  loadExampleWorkspace,
  setSource,
  useWorkspaceSources,
} from "@/lib/kide/workspace-store";

const title = "KIDE Model Languages — Data, Operations, MNC, Capabilities, Activities, KRL";
const description =
  "Edit all six KIDE modelling languages with completion, hover documentation, live cross-model checking, and Xtext KRL validation.";

export const Route = createFileRoute("/models")({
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
  component: ModelLanguages,
});

function ModelLanguages() {
  const hash = useLocation({ select: (location) => location.hash });
  const activeProject = useActiveProject();
  const workspaceAccess = useWorkspaceAccess();
  const saveState = useWorkspaceSaveState();
  const sources = useWorkspaceSources();
  const requestedPath = decodeURIComponent(hash.replace(/^#/, ""));
  const workspace = useMemo(() => linkFrom(sources), [sources]);
  const languageIndex = useMemo(() => buildWorkspaceLanguageIndex(workspace), [workspace]);
  const editorFiles = useMemo<WorkspaceFile[]>(
    () =>
      workspace.files.map((file) => ({
        path: file.path,
        kind: file.kind,
        source: file.source,
      })),
    [workspace.files],
  );
  const initialPath = workspace.files.some((file) => file.path === requestedPath)
    ? requestedPath
    : (workspace.files[0]?.path ?? "");
  const [activePath, setActivePath] = useState(initialPath);
  const [selectedExampleId, setSelectedExampleId] = useState(DEFAULT_EXAMPLE_WORKSPACE_ID);
  const [confirmExampleLoad, setConfirmExampleLoad] = useState(false);
  const [krlDiagnostics, setKrlDiagnostics] = useState<Record<string, Diagnostic[]>>({});
  const [krlLspStatus, setKrlLspStatus] = useState<KrlLspStatusSnapshot | null>(null);
  const krlLspRef = useRef<KrlLspClient | null>(null);
  const krlFiles = useMemo(
    () => workspace.files.filter((file) => file.kind === "krl"),
    [workspace.files],
  );
  const hasKrlFiles = krlFiles.length > 0;

  useEffect(() => {
    if (!hasKrlFiles) {
      krlLspRef.current?.dispose();
      krlLspRef.current = null;
      setKrlLspStatus(null);
      setKrlDiagnostics({});
      return;
    }

    const client = new KrlLspClient(
      resolveKrlLspConfig(
        activeProject?.projectId ? { workspaceId: activeProject.projectId } : {},
      ),
    );
    krlLspRef.current = client;
    const unsubStatus = client.onStatusChange(setKrlLspStatus);
    const unsubDiagnostics = client.onDiagnostics((path, diagnostics) => {
      setKrlDiagnostics((prev) => ({ ...prev, [path]: diagnostics }));
    });
    void client.connect();

    return () => {
      unsubStatus();
      unsubDiagnostics();
      client.dispose();
      if (krlLspRef.current === client) krlLspRef.current = null;
    };
  }, [hasKrlFiles, activeProject?.projectId]);

  useEffect(() => {
    const client = krlLspRef.current;
    if (!client) return;
    for (const file of krlFiles) {
      client.syncDocument(file.path, file.source);
    }
  }, [krlFiles]);
  const selectedExample =
    EXAMPLE_WORKSPACES.find((example) => example.id === selectedExampleId) ?? EXAMPLE_WORKSPACES[0];

  const exportLocalBackup = () => {
    try {
      if (Object.keys(sources).length === 0) {
        toast.error("This workspace has no models to export.");
        return;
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
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not export model backup.");
    }
  };

  const downloadEngineeringDiagrams = () => {
    if (!activeProject || !accessReady) {
      toast.error("Select a fully loaded engineering project before downloading diagrams.");
      return;
    }
    try {
      const bundle = buildEngineeringDiagramBundle(workspace, {
        projectId: activeProject.projectId,
        organizationId: activeProject.organizationId,
        saveStatus: activeSaveState?.status ?? "unknown",
      });
      const data = bundle.bytes.buffer.slice(
        bundle.bytes.byteOffset,
        bundle.bytes.byteOffset + bundle.bytes.byteLength,
      ) as ArrayBuffer;
      const url = URL.createObjectURL(new Blob([data], { type: "application/zip" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = bundle.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast.success(
        `Downloaded ${bundle.manifest.diagrams.length} SVG, UML and SysML model views.`,
      );
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not export engineering diagrams.",
      );
    }
  };

  const applySelectedExample = () => {
    loadExampleWorkspace(selectedExampleId);
    setActivePath("");
    setConfirmExampleLoad(false);
  };

  const requestExampleLoad = () => {
    if (workspace.files.length === 0) {
      applySelectedExample();
      return;
    }
    setConfirmExampleLoad(true);
  };

  useEffect(() => {
    if (workspace.files.some((file) => file.path === activePath)) return;

    const nextPath = workspace.files.some((file) => file.path === requestedPath)
      ? requestedPath
      : (workspace.files[0]?.path ?? "");
    setActivePath(nextPath);
  }, [activePath, requestedPath, workspace.files]);

  const activeFile = workspace.files.find((file) => file.path === activePath);
  const language = DSL_LANGUAGES.find((entry) => entry.kind === activeFile?.kind);
  const accessReady =
    Boolean(activeProject) &&
    workspaceAccess.status === "ready" &&
    workspaceAccess.projectId === activeProject?.projectId;
  const canEdit = accessReady && workspaceAccess.canEdit;
  const activeSaveState =
    activeProject && saveState.projectId === activeProject.projectId ? saveState : null;
  const saveLabel =
    activeSaveState?.status === "saving"
      ? "Saving…"
      : activeSaveState?.status === "saved"
        ? "Saved"
        : activeSaveState?.status === "read-only"
          ? "Read-only"
          : activeSaveState?.status === "offline"
            ? "Offline"
            : activeSaveState?.status === "conflict"
              ? "Save conflict"
              : activeSaveState?.status === "error"
                ? "Save failed"
                : activeSaveState?.status === "loading"
                  ? "Loading…"
                  : activeSaveState?.status === "load-error"
                    ? "Load failed"
                    : null;

  const diagnosticsForFile = (filePath: string, localDiagnostics: Diagnostic[]): Diagnostic[] => {
    const remote = krlDiagnostics[filePath];
    return remote && remote.length > 0 ? [...localDiagnostics, ...remote] : localDiagnostics;
  };

  const allProblems = workspace.files.flatMap((file) =>
    diagnosticsForFile(file.path, file.diagnostics).map((diagnostic) => ({
      path: file.path,
      diagnostic,
    })),
  );
  const totalErrorCount = allProblems.filter((entry) => entry.diagnostic.severity === "error").length;
  const totalWarningCount = allProblems.filter(
    (entry) => entry.diagnostic.severity === "warning",
  ).length;

  return (
    <main className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-b border-border bg-card px-4 py-2">
        <Button asChild variant="ghost" size="sm">
          <Link to="/projects">
            <ArrowLeft />
            Projects
          </Link>
        </Button>
        <div className="min-w-0">
          <h1 className="truncate text-sm font-semibold">Model languages</h1>
          <p className="text-[10px] text-muted-foreground">
            {activeProject
              ? `${workspace.files.length} project model${workspace.files.length === 1 ? "" : "s"}`
              : "No active project"}
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <WorkspaceFileActions
            enabled={canEdit}
            activeFile={activeFile ? { path: activeFile.path, kind: activeFile.kind } : null}
            onActivePath={setActivePath}
          />
          {saveLabel ? (
            <span
              aria-live="polite"
              title={activeSaveState?.message ?? undefined}
              className={`rounded border px-2 py-1 text-[11px] ${
                activeSaveState?.status === "error" || activeSaveState?.status === "conflict"
                  ? "border-destructive/40 bg-destructive/10 text-destructive"
                  : activeSaveState?.status === "saving" || activeSaveState?.status === "offline"
                    ? "border-warning/40 bg-warning/10 text-warning"
                    : "border-border bg-secondary text-muted-foreground"
              }`}
            >
              {saveLabel}
            </span>
          ) : null}
          <span
            className={`flex items-center gap-1.5 rounded border px-2 py-1 text-[11px] ${
              totalErrorCount > 0
                ? "border-destructive/40 bg-destructive/10 text-destructive"
                : "border-primary/30 bg-primary/10 text-primary"
            }`}
          >
            {totalErrorCount > 0 ? (
              <CircleAlert className="size-3.5" />
            ) : (
              <Check className="size-3.5" />
            )}
            {totalErrorCount > 0 ? `${totalErrorCount} errors` : "All models consistent"}
          </span>
          <select
            value={selectedExampleId}
            onChange={(event) => setSelectedExampleId(event.target.value)}
            disabled={!canEdit}
            aria-label="Reference example workspace"
            className="h-8 max-w-64 rounded-md border border-input bg-background px-2 text-xs disabled:opacity-50"
          >
            {EXAMPLE_WORKSPACES.map((example) => (
              <option key={example.id} value={example.id}>
                {example.domain} — {example.title}
              </option>
            ))}
          </select>
          <Button variant="outline" size="sm" onClick={requestExampleLoad} disabled={!canEdit}>
            <RotateCcw />
            Load selected
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!accessReady || workspace.files.length === 0}
            onClick={downloadEngineeringDiagrams}
            title="Download SVG diagrams, UML 2.5.1 XMI, SysML v2 models, and source traceability (ZIP)"
          >
            <Download />
            Download diagrams
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link to="/scenario">
              <Play />
              Run scenario
            </Link>
          </Button>
          <Button asChild size="sm">
            <Link to="/synthesis">
              <Sparkles />
              Synthesize
            </Link>
          </Button>
        </div>
      </header>

      {activeSaveState &&
        ["error", "offline", "conflict"].includes(activeSaveState.status) &&
        workspaceAccess.status === "ready" && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 border-b border-destructive/30 bg-destructive/5 px-4 py-3 text-xs text-foreground"
          >
            <p className="min-w-0 flex-1">
              <strong>These models are still in this browser and are not safely saved.</strong>{" "}
              {activeSaveState.message ?? "Save your local models before leaving this project."}
            </p>
            {isManualSaveRetryAvailable(activeSaveState.status) && (
              <Button variant="outline" size="sm" onClick={requestWorkspaceSaveRetry}>
                Retry save (keep edits)
              </Button>
            )}
            {workspace.files.length > 0 && (
              <Button variant="outline" size="sm" onClick={exportLocalBackup}>
                Export local backup
              </Button>
            )}
          </div>
        )}

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[250px_minmax(0,1fr)]">
        <aside className="overflow-auto border-r border-border bg-sidebar p-3">
          <p className="mb-2 px-1 text-[10px] font-semibold text-muted-foreground uppercase">
            Models
          </p>
          {workspace.files.map((file) => {
            const meta = DSL_LANGUAGES.find((entry) => entry.kind === file.kind);
            const mergedDiagnostics = diagnosticsForFile(file.path, file.diagnostics);
            const fileErrors = mergedDiagnostics.filter((d) => d.severity === "error").length;
            const fileWarnings = mergedDiagnostics.filter((d) => d.severity === "warning").length;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => setActivePath(file.path)}
                className={`mb-1 w-full rounded-md border px-2.5 py-2 text-left transition-colors ${
                  file.path === activePath
                    ? "border-primary/40 bg-sidebar-accent"
                    : "border-transparent hover:border-border hover:bg-sidebar-accent/50"
                }`}
              >
                <span className="flex items-center gap-2 font-mono text-[11px]">
                  <FileCode2 className="size-3.5 text-capability" />
                  {file.path}
                </span>
                <span className="mt-1 flex items-center gap-2 text-[10px] text-muted-foreground">
                  {meta?.label}
                  {fileErrors > 0 && <span className="text-destructive">{fileErrors} errors</span>}
                  {fileErrors === 0 && fileWarnings > 0 && (
                    <span className="text-warning">{fileWarnings} warnings</span>
                  )}
                </span>
              </button>
            );
          })}
          <p className="mt-5 px-1 text-[10px] leading-relaxed text-muted-foreground">
            Press Ctrl+Space for workspace suggestions, F12 or Ctrl+Click for definition, Shift+F12
            for references, and hover for documentation. Names that do not exist anywhere in the
            workspace are reported below.
          </p>
          {selectedExample ? (
            <div className="mt-5 rounded-md border border-border bg-card/60 p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Reference example
              </p>
              <p className="mt-1 text-xs font-semibold">{selectedExample.title}</p>
              <p className="mt-0.5 text-[10px] text-primary">{selectedExample.domain}</p>
              <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">
                {selectedExample.summary}
              </p>
              <p className="mt-2 text-[10px] font-medium">Engineering challenge</p>
              <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">
                {selectedExample.engineeringChallenge}
              </p>
              <div className="mt-2 flex flex-wrap gap-1">
                {selectedExample.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded border border-border bg-background px-1.5 py-0.5 text-[9px] text-muted-foreground"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </aside>

        <section className="flex min-h-0 flex-col">
          <div className="border-b border-border bg-card/80 px-4 py-2">
            <p className="text-xs font-semibold">
              {language?.label} · <span className="font-mono">{activePath}</span>
            </p>
            <p className="text-[11px] text-muted-foreground">{language?.description}</p>
          </div>

          {activeFile?.kind === "krl" && krlLspStatus && krlLspStatus.status !== "connected" && (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-wrap items-center gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-foreground"
            >
              <TriangleAlert className="size-3.5 shrink-0 text-warning" />
              <span className="font-medium">KIDE Xtext LSP ({krlLspStatus.status}):</span>
              <span className="min-w-0 flex-1 text-muted-foreground">{krlLspStatus.message}</span>
            </div>
          )}

          <div className="min-h-0 flex-1">
            {!activeProject ? (
              <div className="grid h-full place-items-center p-8 text-center">
                <div className="max-w-md">
                  <p className="text-sm font-semibold">Select a project first</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    KIDE does not create or display demo engineering data until you explicitly ask
                    for an example workspace.
                  </p>
                  <Button asChild className="mt-4" size="sm">
                    <Link to="/projects">Choose project</Link>
                  </Button>
                </div>
              </div>
            ) : activeSaveState?.status === "loading" ? (
              <div className="grid h-full place-items-center p-8 text-center">
                <div className="max-w-md">
                  <p className="text-sm font-semibold">Loading project workspace…</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    KIDE is loading the saved working copy before showing project model state.
                  </p>
                </div>
              </div>
            ) : activeSaveState && isWorkspaceLoadFailure(activeSaveState.status) ? (
              <div className="grid h-full place-items-center p-8 text-center">
                <div className="max-w-md">
                  <p className="text-sm font-semibold">Project workspace could not be loaded</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {activeSaveState.message ??
                      "KIDE could not load the saved working copy. The editor is staying empty rather than showing misleading project state."}
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    <Button size="sm" onClick={requestWorkspaceReload}>
                      Retry loading
                    </Button>
                    <Button asChild size="sm" variant="outline">
                      <Link to="/projects">Choose another project</Link>
                    </Button>
                  </div>
                </div>
              </div>
            ) : activeSaveState?.status === "offline" && workspace.files.length === 0 ? (
              <div className="grid h-full place-items-center p-8 text-center">
                <div className="max-w-md">
                  <p className="text-sm font-semibold">Project workspace is unavailable offline</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {activeSaveState.message ??
                      "Reconnect to load this project. KIDE will retry automatically when connectivity returns."}
                  </p>
                </div>
              </div>
            ) : workspace.files.length === 0 ? (
              <div className="grid h-full place-items-center p-8 text-center">
                <div className="max-w-md">
                  <p className="text-sm font-semibold">This project has no model files yet</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {canEdit
                      ? "Use New model in the toolbar to create a DSL file, or load the example workspace only if you want reference starter content."
                      : "This project is empty. Your project role is read-only, so no model files can be created here."}
                  </p>
                  <Button
                    className="mt-4"
                    size="sm"
                    variant="outline"
                    onClick={requestExampleLoad}
                    disabled={!canEdit}
                  >
                    Load {selectedExample?.title ?? "selected example"}
                  </Button>
                </div>
              </div>
            ) : activeFile ? (
              <MonacoDslEditor
                path={activeFile.path}
                kind={activeFile.kind}
                value={sources[activeFile.path] ?? ""}
                diagnostics={diagnosticsForFile(activeFile.path, activeFile.diagnostics)}
                getSymbols={() => workspace.symbols}
                getLanguageIndex={() => languageIndex}
                getKrlLspClient={() => krlLspRef.current}
                workspaceFiles={editorFiles}
                onOpenPath={setActivePath}
                onChange={(next) => {
                  if (!canEdit) return false;
                  try {
                    setSource(activeFile.path, next);
                    return true;
                  } catch (error) {
                    toast.error(
                      error instanceof Error ? error.message : "Could not update model.",
                      { id: "workspace-model-limit" },
                    );
                    return false;
                  }
                }}
                readOnly={!canEdit}
              />
            ) : null}
          </div>

          <div className="h-28 shrink-0 overflow-auto border-t border-border bg-card px-4 py-3 sm:h-48">
            <div className="flex items-center gap-3 text-[11px]">
              <span className="font-semibold">Problems</span>
              <span className={totalErrorCount ? "text-destructive" : "text-muted-foreground"}>
                {totalErrorCount} errors
              </span>
              <span className={totalWarningCount ? "text-warning" : "text-muted-foreground"}>
                {totalWarningCount} warnings
              </span>
              <span className="ml-auto text-muted-foreground">
                Grammar check + cross-model resolution
              </span>
            </div>

            {allProblems.length === 0 ? (
              <p className="mt-2 flex items-center gap-2 text-xs text-primary">
                <Check className="size-3.5" />
                Every model parses and every reference resolves.
              </p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {allProblems.map(({ path, diagnostic }, index) => (
                  <ProblemRow
                    key={`${path}-${index}`}
                    path={path}
                    diagnostic={diagnostic}
                    onSelect={() => setActivePath(path)}
                  />
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      <AlertDialog open={confirmExampleLoad} onOpenChange={setConfirmExampleLoad}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace this project workspace?</AlertDialogTitle>
            <AlertDialogDescription>
              Loading {selectedExample?.title ?? "the selected example"} replaces every model file
              currently open in this project. KIDE autosaves workspace changes, so the replacement
              can be persisted to the active project. Use a checkpoint first if you may need the
              current model set later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep current workspace</AlertDialogCancel>
            <AlertDialogAction onClick={applySelectedExample}>
              Replace with example
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}

function ProblemRow({
  path,
  diagnostic,
  onSelect,
}: {
  path: string;
  diagnostic: Diagnostic;
  onSelect: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className="flex w-full items-start gap-2 rounded px-1 py-0.5 text-left text-xs hover:bg-secondary/50"
      >
        {diagnostic.severity === "error" ? (
          <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" />
        ) : (
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />
        )}
        <span className="font-mono text-[10px] text-muted-foreground">
          {path}:{diagnostic.line}:{diagnostic.column}
        </span>
        <span className="min-w-0 flex-1">{diagnostic.message}</span>
        <span className="font-mono text-[10px] text-muted-foreground">{diagnostic.code}</span>
      </button>
    </li>
  );
}
