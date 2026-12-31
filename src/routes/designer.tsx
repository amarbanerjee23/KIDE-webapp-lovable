import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  CircleAlert,
  LayoutGrid,
  Plus,
  Redo2,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { EngineeringBackButton } from "@/components/kide/EngineeringBackButton";
import { parseActivity } from "@/lib/dsl";
import { printActivityFile } from "@/lib/dsl/activity-printer";
import type { ActivityFileNode, UnitTime } from "@/lib/dsl/ast";
import { useActiveProject } from "@/lib/active-project";
import { buildCatalogue } from "@/lib/kide/catalogue";
import { useWorkspaceAccess } from "@/lib/kide/workspace-access";
import { useWorkspaceSaveState } from "@/lib/kide/workspace-save-state";
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  addActivity,
  autoLayout,
  buildGraph,
  connect,
  disconnect,
  isFailureOutcome,
  removeActivity,
  renameActivity,
  updateActivityMetadata,
  updateBranchOutcome,
} from "@/lib/kide/activity-graph";
import {
  createWorkspaceFile,
  linkFrom,
  setSource,
  useWorkspaceSources,
} from "@/lib/kide/workspace-store";

const title = "Activity Designer — KIDE";
const description =
  "Lay out the workflow on a canvas: drag steps, draw normal and failure branches, drop in capabilities, and keep the activity source in sync.";

export const Route = createFileRoute("/designer")({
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
  component: Designer,
});

type Positions = Record<string, { x: number; y: number }>;
type BranchKind = "normal" | "conditional" | "failure";

const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TIME_UNITS: UnitTime[] = ["secs", "mins", "hrs", "days"];

function sanitizeIdentifier(value: string): string {
  const cleaned = value
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+/, "");
  if (!cleaned) return "";
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

function Designer() {
  const activeProject = useActiveProject();
  const workspaceAccess = useWorkspaceAccess();
  const saveState = useWorkspaceSaveState();
  const sources = useWorkspaceSources();
  const workspace = useMemo(() => linkFrom(sources), [sources]);
  const activityFile = workspace.files.find((file) => file.kind === "activity") ?? null;
  const activityPath = activityFile?.path ?? null;
  const source = activityPath ? (sources[activityPath] ?? "") : "";
  const parsed = useMemo(() => parseActivity(source), [source]);
  const diagram = parsed.ast?.diagrams[0] ?? null;
  const catalogue = useMemo(() => buildCatalogue(workspace), [workspace]);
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
                  : null;

  const [positions, setPositions] = useState<Positions>({});
  const [selectedRaw, setSelected] = useState<string | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [pendingLink, setPendingLink] = useState<{ from: string; to: string } | null>(null);
  const [branchKind, setBranchKind] = useState<BranchKind>("normal");
  const [branchOutcome, setBranchOutcome] = useState("Completed");
  const [stepNameDraft, setStepNameDraft] = useState("");
  const [edgeOutcomeDrafts, setEdgeOutcomeDrafts] = useState<Record<string, string>>({});
  const [zoom, setZoom] = useState(1);
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const dragging = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const surface = useRef<HTMLDivElement | null>(null);

  const graphSource = useMemo(
    () => (diagram ? buildGraph(diagram, positions) : { nodes: [], edges: [], finals: [] }),
    [diagram, positions],
  );

  const graph = graphSource;
  const selected =
    selectedRaw && graph.nodes.some((node) => node.id === selectedRaw) ? selectedRaw : null;
  const selectedActivity = useMemo(
    () =>
      selected && diagram ? (diagram.activities.find((a) => a.name === selected) ?? null) : null,
    [diagram, selected],
  );

  useEffect(() => {
    setStepNameDraft(selected ?? "");
  }, [selected]);

  useEffect(() => {
    if (!selected) {
      setEdgeOutcomeDrafts({});
      return;
    }
    const nextDrafts: Record<string, string> = {};
    for (const edge of graph.edges) {
      if (edge.from === selected) {
        nextDrafts[edge.id] = edge.label;
      }
    }
    setEdgeOutcomeDrafts(nextDrafts);
  }, [graph.edges, selected]);

  useEffect(() => {
    if (!linking && !pendingLink) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLinking(null);
        setPendingLink(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [linking, pendingLink]);

  const commit = useCallback(
    (next: ActivityFileNode) => {
      if (!activityPath || !canEdit) return;
      setUndoStack((stack) => [...stack, source]);
      setRedoStack([]);
      setSource(activityPath, printActivityFile(next));
    },
    [activityPath, canEdit, source],
  );

  const mutate = useCallback(
    (producer: (current: NonNullable<typeof diagram>) => NonNullable<typeof diagram>) => {
      if (!canEdit || !parsed.ast || !diagram) return;
      const next: ActivityFileNode = {
        ...parsed.ast,
        diagrams: parsed.ast.diagrams.map((item, index) =>
          index === 0 ? producer(diagram) : item,
        ),
      };
      commit(next);
    },
    [canEdit, commit, diagram, parsed.ast],
  );

  const undo = () => {
    if (!canEdit) return;
    const previous = undoStack[undoStack.length - 1];
    if (previous === undefined) return;
    setUndoStack((stack) => stack.slice(0, -1));
    setRedoStack((stack) => [...stack, source]);
    if (activityPath) setSource(activityPath, previous);
  };

  const redo = () => {
    if (!canEdit) return;
    const nextSource = redoStack[redoStack.length - 1];
    if (nextSource === undefined) return;
    setRedoStack((stack) => stack.slice(0, -1));
    setUndoStack((stack) => [...stack, source]);
    if (activityPath) setSource(activityPath, nextSource);
  };

  const outcomesForStep = useCallback(
    (stepName: string): { normal: string[]; failure: string[] } => {
      const activity = diagram?.activities.find((item) => item.name === stepName);
      const capName = activity?.bindCapability ?? activity?.requiredCapability;
      const entry = capName ? catalogue.capabilities.find((item) => item.name === capName) : null;
      const all = Array.from(new Set([...(entry?.outcomes ?? []), ...(entry?.alarms ?? [])]));
      const failure = all.filter((label) => isFailureOutcome(label));
      const normal = all.filter((label) => !isFailureOutcome(label));
      return { normal, failure };
    },
    [catalogue.capabilities, diagram],
  );

  const onPointerDown = (event: React.PointerEvent, id: string, x: number, y: number) => {
    event.stopPropagation();
    setSelected(id);
    if (!canEdit) return;
    if (linking && linking !== id) {
      const hints = outcomesForStep(linking);
      setPendingLink({ from: linking, to: id });
      setBranchKind("normal");
      setBranchOutcome(hints.normal[0] ?? "Completed");
      setLinking(null);
      return;
    }
    const rect = surface.current?.getBoundingClientRect();
    if (!rect) return;
    dragging.current = {
      id,
      dx: (event.clientX - rect.left) / zoom - x,
      dy: (event.clientY - rect.top) / zoom - y,
    };
    (event.target as Element).setPointerCapture?.(event.pointerId);
  };

  const confirmPendingLink = () => {
    if (!pendingLink || !canEdit) return;
    const outcome =
      branchKind === "normal"
        ? undefined
        : sanitizeIdentifier(branchOutcome) ||
          (branchKind === "failure" ? "FaultAlarm" : "Completed");
    mutate((current) => connect(current, pendingLink.from, pendingLink.to, outcome));
    setPendingLink(null);
  };

  const createStarterWorkflow = () => {
    if (!canEdit) return;
    try {
      const created = createWorkspaceFile("Workflow.activity", "activity");
      toast.success(`Created ${created}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create starter workflow.");
    }
  };

  const onPointerMove = (event: React.PointerEvent) => {
    if (!canEdit) return;
    const drag = dragging.current;
    const rect = surface.current?.getBoundingClientRect();
    if (!drag || !rect) return;
    const x = Math.max(0, Math.round(((event.clientX - rect.left) / zoom - drag.dx) / 10) * 10);
    const y = Math.max(0, Math.round(((event.clientY - rect.top) / zoom - drag.dy) / 10) * 10);
    setPositions((current) => ({ ...current, [drag.id]: { x, y } }));
  };

  const endDrag = () => {
    dragging.current = null;
  };

  const addFromCapability = (name: string) => {
    if (!canEdit || !diagram) return;
    let stepName = name;
    let suffix = 1;
    while (diagram.activities.some((activity) => activity.name === stepName)) {
      stepName = `${name}${++suffix}`;
    }
    const entry = catalogue.capabilities.find((item) => item.name === name);
    mutate((current) =>
      addActivity(current, stepName, {
        kind: "capability",
        ref: name,
        controls: entry?.commands.slice(0, 2) ?? [],
      }),
    );
    setSelected(stepName);
  };

  const width = Math.max(1200, ...graph.nodes.map((node) => node.x + NODE_WIDTH + 80));
  const height = Math.max(640, ...graph.nodes.map((node) => node.y + NODE_HEIGHT + 80));
  const errors = parsed.diagnostics.filter((item) => item.severity === "error");

  if (!activeProject) {
    return (
      <main className="grid min-h-screen place-items-center bg-background p-8 text-foreground">
        <div className="max-w-md text-center">
          <h1 className="text-lg font-semibold">Select a project first</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            The activity designer only displays source files from the active project. KIDE does not
            inject a demo workflow automatically.
          </p>
          <Button asChild className="mt-5">
            <Link to="/projects">Choose project</Link>
          </Button>
        </div>
      </main>
    );
  }

  if (!activityFile) {
    return (
      <main className="grid min-h-screen place-items-center bg-background p-8 text-foreground">
        <div className="max-w-md text-center">
          <h1 className="text-lg font-semibold">No activity workflow in this project</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {canEdit
              ? "Create a starter workflow to begin laying out steps and normal or failure branches on the canvas immediately."
              : "This project has no .activity workflow yet. Your project role is read-only, so a workflow cannot be created here."}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Button onClick={createStarterWorkflow} disabled={!canEdit}>
              <Plus />
              Create starter workflow
            </Button>
            <Button asChild variant="outline">
              <Link to="/models">Open model editor</Link>
            </Button>
            <Button asChild variant="ghost">
              <Link to="/projects">Projects</Link>
            </Button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="flex h-screen flex-col bg-background text-foreground">
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-b border-border bg-card px-4 py-2">
        <EngineeringBackButton />
        <div>
          <h1 className="text-sm font-semibold">Activity designer</h1>
          <p className="text-[10px] text-muted-foreground">
            {diagram?.name ?? "No diagram"} · {graph.nodes.length} steps · {graph.edges.length}{" "}
            branches
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          {saveLabel ? (
            <span
              aria-live="polite"
              title={activeSaveState?.message ?? undefined}
              className={`mr-1 rounded border px-2 py-1 text-[11px] ${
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
          <Button
            variant="ghost"
            size="sm"
            onClick={undo}
            disabled={!canEdit || undoStack.length === 0}
          >
            <Undo2 />
            Undo
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={redo}
            disabled={!canEdit || redoStack.length === 0}
          >
            <Redo2 />
            Redo
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => diagram && setPositions(autoLayout(diagram))}
          >
            <LayoutGrid />
            Auto-layout
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setZoom((z) => Math.max(0.5, z - 0.1))}
          >
            <ZoomOut />
          </Button>
          <span className="w-10 text-center text-[11px] tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setZoom((z) => Math.min(1.6, z + 0.1))}
          >
            <ZoomIn />
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside className="flex max-h-48 w-full shrink-0 flex-col gap-3 overflow-auto border-b border-border bg-card/40 p-3 lg:max-h-none lg:w-64 lg:border-b-0 lg:border-r">
          <div>
            <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Capabilities
            </h2>
            <div className="space-y-1">
              {catalogue.capabilities.map((entry) => (
                <button
                  key={entry.name}
                  type="button"
                  onClick={() => addFromCapability(entry.name)}
                  disabled={!canEdit || !entry.eligible}
                  className="flex w-full items-start gap-2 rounded-md border border-border bg-background p-2 text-left text-xs hover:border-primary disabled:opacity-50"
                  title={
                    !canEdit
                      ? "Your project role is read-only."
                      : entry.eligible
                        ? "Add as a workflow step"
                        : entry.reasons.join(" ")
                  }
                >
                  <Plus className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  <span>
                    <span className="block font-medium">{entry.name}</span>
                    <span className="block text-[10px] text-muted-foreground">
                      {entry.componentInterface ?? "no device"} · {entry.commands.length} commands
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Problems
            </h2>
            {parsed.diagnostics.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">No problems in this workflow.</p>
            ) : (
              <ul className="space-y-1">
                {parsed.diagnostics.map((item, index) => (
                  <li
                    key={`${item.code}-${index}`}
                    className={`flex gap-1.5 rounded border p-1.5 text-[10px] ${
                      item.severity === "error"
                        ? "border-destructive/40 text-destructive"
                        : "border-border text-muted-foreground"
                    }`}
                  >
                    <CircleAlert className="mt-0.5 size-3 shrink-0" />
                    <span>
                      {item.message}
                      <span className="block opacity-70">
                        line {item.line}:{item.column}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>

        <section className="relative min-h-[28rem] min-w-0 flex-1 overflow-auto bg-[radial-gradient(circle,hsl(var(--border))_1px,transparent_1px)] [background-size:20px_20px]">
          {linking ? (
            <div className="sticky left-4 top-3 z-20 inline-flex items-center gap-2 rounded-lg border border-amber-500/40 bg-card/95 px-3 py-1.5 text-xs shadow-md backdrop-blur">
              <span>
                Drawing branch from <strong className="font-mono">{linking}</strong> — click a
                target step
              </span>
              <button
                type="button"
                onClick={() => setLinking(null)}
                className="text-muted-foreground hover:text-foreground"
                aria-label="Cancel linking"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ) : null}

          {pendingLink ? (
            <div
              role="dialog"
              aria-label="Choose branch outcome"
              onClick={(event) => event.stopPropagation()}
              className="sticky left-4 top-3 z-30 w-full max-w-md rounded-xl border border-border bg-card p-4 shadow-lg"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold">
                  Connect <span className="font-mono text-primary">{pendingLink.from}</span> →{" "}
                  <span className="font-mono text-primary">{pendingLink.to}</span>
                </p>
                <button
                  type="button"
                  onClick={() => setPendingLink(null)}
                  className="text-muted-foreground hover:text-foreground"
                  aria-label="Close branch picker"
                >
                  <X className="size-3.5" />
                </button>
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Choose how this branch is triggered. Failure branches render as dashed red lines.
              </p>
              <div
                className="mt-3 grid grid-cols-3 gap-1.5"
                role="radiogroup"
                aria-label="Branch type"
              >
                {(
                  [
                    { id: "normal", label: "Normal branch" },
                    { id: "conditional", label: "Conditional branch" },
                    { id: "failure", label: "Failure branch" },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={branchKind === option.id}
                    onClick={() => {
                      const hints = outcomesForStep(pendingLink.from);
                      setBranchKind(option.id);
                      if (option.id === "failure") {
                        setBranchOutcome(hints.failure[0] ?? "FaultAlarm");
                      } else if (option.id === "conditional") {
                        setBranchOutcome(hints.normal[0] ?? "Completed");
                      }
                    }}
                    className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                      branchKind === option.id
                        ? option.id === "failure"
                          ? "border-destructive bg-destructive/15 text-destructive"
                          : option.id === "conditional"
                            ? "border-amber-400 bg-amber-500/15 text-amber-400"
                            : "border-primary bg-primary/15 text-primary"
                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {branchKind !== "normal" ? (
                <div className="mt-3 space-y-1">
                  <label className="block text-[11px] font-medium text-foreground">
                    {branchKind === "failure" ? "Failure outcome / alarm" : "Condition outcome"}
                  </label>
                  <input
                    type="text"
                    list="pending-link-outcomes"
                    value={branchOutcome}
                    onChange={(event) => setBranchOutcome(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") confirmPendingLink();
                    }}
                    placeholder={branchKind === "failure" ? "FaultAlarm" : "Completed"}
                    className="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-xs text-foreground outline-none focus-visible:border-primary"
                  />
                  <datalist id="pending-link-outcomes">
                    {(branchKind === "failure"
                      ? outcomesForStep(pendingLink.from).failure
                      : outcomesForStep(pendingLink.from).normal
                    ).map((item) => (
                      <option key={item} value={item} />
                    ))}
                  </datalist>
                </div>
              ) : null}
              <div className="mt-3 flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setPendingLink(null)}
                >
                  Cancel
                </Button>
                <Button type="button" size="sm" disabled={!canEdit} onClick={confirmPendingLink}>
                  Create branch
                </Button>
              </div>
            </div>
          ) : null}

          <div
            ref={surface}
            className="relative origin-top-left"
            style={{ width, height, transform: `scale(${zoom})` }}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerLeave={endDrag}
            onClick={() => {
              setLinking(null);
              setPendingLink(null);
            }}
          >
            <svg className="pointer-events-none absolute inset-0" width={width} height={height}>
              <defs>
                <marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">
                  <path d="M0,0 L0,6 L7,3 z" fill="currentColor" />
                </marker>
              </defs>
              {graph.edges.map((edge, edgeIndex) => {
                const parallel = graph.edges.filter(
                  (other) => other.from === edge.from && other.to === edge.to,
                );
                const rank = parallel.indexOf(edge) - (parallel.length - 1) / 2;
                const from = graph.nodes.find((node) => node.id === edge.from);
                const to = graph.nodes.find((node) => node.id === edge.to);
                if (!from || !to) return null;
                const x1 = from.x + NODE_WIDTH;
                const y1 = from.y + NODE_HEIGHT / 2;
                const x2 = to.x;
                const y2 = to.y + NODE_HEIGHT / 2;
                const bend = rank * 34;
                const mid = (x1 + x2) / 2;
                const color =
                  edge.kind === "failure"
                    ? "text-destructive"
                    : edge.kind === "conditional"
                      ? "text-amber-400"
                      : "text-muted-foreground";
                return (
                  <g key={`${edge.id}-${edgeIndex}`} className={color}>
                    <path
                      d={`M${x1},${y1} C${mid},${y1 + bend} ${mid},${y2 + bend} ${x2},${y2}`}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.5}
                      strokeDasharray={edge.kind === "failure" ? "5 4" : undefined}
                      markerEnd="url(#arrow)"
                    />
                    {edge.label ? (
                      <text
                        x={mid}
                        y={(y1 + y2) / 2 + bend - 6}
                        textAnchor="middle"
                        className="fill-current text-[10px]"
                      >
                        {edge.label}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </svg>

            {graph.nodes.map((node) => (
              <div
                key={node.id}
                onPointerDown={(event) => onPointerDown(event, node.id, node.x, node.y)}
                style={{ left: node.x, top: node.y, width: NODE_WIDTH, height: NODE_HEIGHT }}
                className={`absolute cursor-grab select-none rounded-md border bg-card p-2 shadow-sm ${
                  selected === node.id ? "border-primary ring-1 ring-primary" : "border-border"
                } ${linking === node.id ? "ring-2 ring-amber-400" : ""}`}
              >
                <div className="flex items-start justify-between gap-1">
                  <span className="text-xs font-semibold">{node.id}</span>
                  {node.duration ? (
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {node.duration}
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 truncate text-[10px] text-muted-foreground">
                  {node.description || node.performerKind}
                </p>
                <p className="mt-1 truncate font-mono text-[10px] text-primary">{node.performer}</p>
                <button
                  type="button"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (canEdit) setLinking(linking === node.id ? null : node.id);
                  }}
                  disabled={!canEdit}
                  title={canEdit ? "Draw a branch from this step" : "Read-only project"}
                  className="absolute -right-2 top-1/2 size-4 -translate-y-1/2 rounded-full border border-border bg-background text-[9px] leading-none hover:border-primary"
                >
                  →
                </button>
              </div>
            ))}
          </div>
        </section>

        <aside className="flex max-h-56 w-full shrink-0 flex-col gap-3 overflow-auto border-t border-border bg-card/40 p-3 lg:max-h-none lg:w-72 lg:border-l lg:border-t-0">
          <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            {selected ? `Step: ${selected}` : "Select a step"}
          </h2>
          {selected && selectedActivity ? (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setLinking(selected)}
                className="justify-start"
                disabled={!canEdit}
              >
                Draw branch from here
              </Button>

              <div className="space-y-2.5">
                <label className="block space-y-1 text-[11px]">
                  <span className="font-medium text-muted-foreground">Step name</span>
                  <input
                    type="text"
                    aria-label="Step name"
                    disabled={!canEdit}
                    value={stepNameDraft}
                    onChange={(event) => setStepNameDraft(event.target.value)}
                    onBlur={() => {
                      if (!canEdit || !diagram) return;
                      const trimmed = stepNameDraft.trim();
                      const candidate = IDENTIFIER_PATTERN.test(trimmed)
                        ? trimmed
                        : sanitizeIdentifier(trimmed);
                      if (!candidate || candidate === selected) {
                        setStepNameDraft(selected);
                        return;
                      }
                      if (diagram.activities.some((item) => item.name === candidate)) {
                        toast.error(`A step named '${candidate}' already exists.`);
                        setStepNameDraft(selected);
                        return;
                      }
                      mutate((current) => renameActivity(current, selected, candidate));
                      setPositions((prev) => {
                        if (!prev[selected]) return prev;
                        const next = { ...prev, [candidate]: prev[selected] };
                        delete next[selected];
                        return next;
                      });
                      setSelected(candidate);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                    }}
                    className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                  />
                </label>

                <label className="block space-y-1 text-[11px]">
                  <span className="font-medium text-muted-foreground">Description</span>
                  <input
                    type="text"
                    aria-label="Step description"
                    disabled={!canEdit}
                    value={selectedActivity.description ?? ""}
                    placeholder="Describe this step"
                    onChange={(event) =>
                      mutate((current) =>
                        updateActivityMetadata(current, selected, {
                          description: event.target.value,
                        }),
                      )
                    }
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                  />
                </label>

                <div className="space-y-1 text-[11px]">
                  <span className="block font-medium text-muted-foreground">Duration</span>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      min={0}
                      step="any"
                      aria-label="Step duration"
                      disabled={!canEdit}
                      value={selectedActivity.time ?? ""}
                      placeholder="10"
                      onChange={(event) => {
                        const raw = event.target.value;
                        mutate((current) =>
                          updateActivityMetadata(current, selected, {
                            time: raw === "" ? null : Number(raw),
                            unit: selectedActivity.unit ?? "secs",
                          }),
                        );
                      }}
                      className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                    />
                    <select
                      aria-label="Step duration unit"
                      disabled={!canEdit}
                      value={selectedActivity.unit ?? "secs"}
                      onChange={(event) =>
                        mutate((current) =>
                          updateActivityMetadata(current, selected, {
                            unit: event.target.value as UnitTime,
                          }),
                        )
                      }
                      className="h-8 rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                    >
                      {TIME_UNITS.map((unit) => (
                        <option key={unit} value={unit}>
                          {unit}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <label className="block space-y-1 text-[11px]">
                  <span className="font-medium text-muted-foreground">Performer binding</span>
                  <select
                    aria-label="Step performer binding"
                    disabled={!canEdit}
                    value={
                      selectedActivity.bindCapability
                        ? `cap:${selectedActivity.bindCapability}`
                        : selectedActivity.requiresOperation[0]
                          ? `op:${selectedActivity.requiresOperation[0]}`
                          : selectedActivity.requiredCapability
                            ? `req:${selectedActivity.requiredCapability}`
                            : ""
                    }
                    onChange={(event) => {
                      const raw = event.target.value;
                      if (raw.startsWith("cap:")) {
                        const capName = raw.slice(4);
                        const entry = catalogue.capabilities.find((item) => item.name === capName);
                        mutate((current) =>
                          updateActivityMetadata(current, selected, {
                            performer: {
                              kind: "capability",
                              ref: capName,
                              controls: entry?.commands.slice(0, 2) ?? [],
                            },
                          }),
                        );
                      } else if (raw.startsWith("op:")) {
                        mutate((current) =>
                          updateActivityMetadata(current, selected, {
                            performer: { kind: "operation", ref: raw.slice(3) },
                          }),
                        );
                      } else if (raw.startsWith("req:")) {
                        mutate((current) =>
                          updateActivityMetadata(current, selected, {
                            performer: { kind: "requiredCapability", ref: raw.slice(4) },
                          }),
                        );
                      }
                    }}
                    className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs text-primary outline-none focus-visible:border-primary disabled:opacity-50"
                  >
                    {selectedActivity.requiredCapability ? (
                      <option value={`req:${selectedActivity.requiredCapability}`}>
                        {selectedActivity.requiredCapability} (placeholder)
                      </option>
                    ) : null}
                    {catalogue.capabilities.length > 0 ? (
                      <optgroup label="Device capabilities">
                        {catalogue.capabilities.map((cap) => (
                          <option key={cap.name} value={`cap:${cap.name}`}>
                            {cap.name}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    {workspace.symbols.operation.size > 0 ? (
                      <optgroup label="Operations">
                        {Array.from(workspace.symbols.operation)
                          .sort()
                          .map((op) => (
                            <option key={op} value={`op:${op}`}>
                              {op}
                            </option>
                          ))}
                      </optgroup>
                    ) : null}
                  </select>
                </label>
              </div>

              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-muted-foreground">Outgoing branches</p>
                {graph.edges
                  .filter((edge) => edge.from === selected)
                  .map((edge) => (
                    <div
                      key={edge.id}
                      className="space-y-1.5 rounded border border-border bg-background p-2 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className={
                            edge.kind === "failure"
                              ? "font-medium text-destructive"
                              : edge.kind === "conditional"
                                ? "font-medium text-amber-400"
                                : "text-muted-foreground"
                          }
                        >
                          {edge.kind === "failure"
                            ? "Failure branch"
                            : edge.kind === "conditional"
                              ? "Conditional branch"
                              : "Normal branch"}{" "}
                          → <span className="font-mono text-foreground">{edge.to}</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => mutate((current) => disconnect(current, edge.id))}
                          disabled={!canEdit}
                          className="text-muted-foreground hover:text-destructive disabled:opacity-40"
                          aria-label={`Remove branch to ${edge.to}`}
                        >
                          <Trash2 className="size-3" />
                        </button>
                      </div>
                      <input
                        type="text"
                        aria-label={`Outcome label for branch to ${edge.to}`}
                        disabled={!canEdit}
                        value={edgeOutcomeDrafts[edge.id] ?? edge.label}
                        placeholder="Always (normal branch)"
                        onChange={(event) =>
                          setEdgeOutcomeDrafts((prev) => ({
                            ...prev,
                            [edge.id]: event.target.value,
                          }))
                        }
                        onBlur={() => {
                          if (!canEdit) return;
                          const draft = (edgeOutcomeDrafts[edge.id] ?? "").trim();
                          if (draft === edge.label) return;
                          const normalized = draft ? sanitizeIdentifier(draft) : "";
                          mutate((current) => updateBranchOutcome(current, edge.id, normalized));
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") event.currentTarget.blur();
                        }}
                        className="h-7 w-full rounded border border-input bg-card px-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                      />
                    </div>
                  ))}
                {graph.finals
                  .filter((final) => final.from === selected)
                  .map((final) => (
                    <div
                      key={final.id}
                      className="rounded border border-emerald-500/40 bg-background px-2 py-1 text-[11px] text-emerald-400"
                    >
                      finishes: {final.label}
                    </div>
                  ))}
              </div>
              <Button
                variant="outline"
                size="sm"
                className="justify-start text-destructive"
                disabled={!canEdit}
                onClick={() => {
                  mutate((current) => removeActivity(current, selected));
                  setSelected(null);
                }}
              >
                <Trash2 />
                Delete step
              </Button>
            </>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              {canEdit
                ? "Drag steps to arrange them, use the arrow handle to draw a branch, and add a capability from the left to create a new step. Dashed red branches are failure paths."
                : "Your project role is read-only. You can inspect the workflow, problems, layout, and source without changing project content."}
            </p>
          )}

          <div className="mt-auto space-y-1">
            <p className="text-[11px] text-muted-foreground">
              {errors.length === 0
                ? "Workflow source is valid."
                : `${errors.length} error(s) in the workflow source.`}
            </p>
            <Button asChild variant="ghost" size="sm" className="w-full justify-start">
              <Link to="/models">Open the source editor</Link>
            </Button>
          </div>
        </aside>
      </div>
    </main>
  );
}
