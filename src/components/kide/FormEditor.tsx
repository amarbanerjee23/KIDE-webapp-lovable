import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Box,
  ChevronDown,
  ChevronUp,
  Code2,
  GitBranch,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import {
  parseActivity,
  parseCapability,
  type ActivityDiagramNode,
  type ActivityFileNode,
  type ActivityNode,
  type CapabilityFileNode,
  type CapabilityNode,
  type Diagnostic,
  type UnitTime,
  type Workspace,
} from "@/lib/dsl";
import { printActivityFile } from "@/lib/dsl/activity-printer";
import { printCapabilityFile } from "@/lib/dsl/capability-printer";
import {
  addActivity,
  connect,
  disconnect,
  isFailureOutcome,
  removeActivity,
  renameActivity,
  updateActivityMetadata,
  updateBranchOutcome,
} from "@/lib/kide/activity-graph";
import { buildCatalogue } from "@/lib/kide/catalogue";
import { Button } from "@/components/ui/button";

export interface FormEditorProps {
  kind: "cap" | "activity";
  source: string;
  workspace: Workspace;
  canEdit: boolean;
  onChange: (nextSource: string) => void;
  onSwitchToSource: () => void;
}

const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TIME_UNITS: UnitTime[] = ["secs", "mins", "hrs", "days"];

function toIdentifier(value: string): string {
  const cleaned = value
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+/, "");
  if (!cleaned) return "";
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

function cloneAst<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function countLabel(count: number): string {
  return `${count} ${count === 1 ? "item" : "items"}`;
}

function IdentifierInput({
  value,
  disabled,
  ariaLabel,
  className,
  onCommit,
}: {
  value: string;
  disabled: boolean;
  ariaLabel: string;
  className?: string;
  onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setDraft(value);
      return;
    }
    const candidate = IDENTIFIER_PATTERN.test(trimmed) ? trimmed : toIdentifier(trimmed);
    if (!candidate) {
      setDraft(value);
      return;
    }
    if (candidate !== value) onCommit(candidate);
    setDraft(candidate);
  };

  return (
    <input
      type="text"
      aria-label={ariaLabel}
      disabled={disabled}
      value={draft}
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        if (IDENTIFIER_PATTERN.test(next) && next !== value) {
          onCommit(next);
        }
      }}
      onBlur={() => commit(draft)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        }
      }}
      className={className}
    />
  );
}

function SyntaxErrorGuard({
  errors,
  onSwitchToSource,
}: {
  errors: Diagnostic[];
  onSwitchToSource: () => void;
}) {
  return (
    <div className="grid h-full place-items-center overflow-auto p-6">
      <div
        role="alert"
        className="w-full max-w-lg rounded-xl border border-destructive/40 bg-destructive/5 p-5 text-left"
      >
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-destructive/30 bg-destructive/10 text-destructive">
            <AlertTriangle className="size-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-foreground">
              Syntax error — Form mode paused
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              This file currently has syntax errors. Repair it in Source mode before editing in Form
              mode so existing model details are not overwritten.
            </p>
            {errors.length > 0 ? (
              <ul className="mt-3 space-y-1.5 rounded-lg border border-destructive/20 bg-background/80 p-2.5 font-mono text-[11px] text-destructive">
                {errors.slice(0, 3).map((err, index) => (
                  <li key={`${err.code}-${index}`} className="truncate">
                    line {err.line}:{err.column} — {err.message}
                  </li>
                ))}
                {errors.length > 3 ? (
                  <li className="text-muted-foreground">
                    +{errors.length - 3} more error{errors.length - 3 === 1 ? "" : "s"}
                  </li>
                ) : null}
              </ul>
            ) : null}
            <Button size="sm" className="mt-4" onClick={onSwitchToSource}>
              <Code2 />
              Switch to Source mode
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function FormEditor({
  kind,
  source,
  workspace,
  canEdit,
  onChange,
  onSwitchToSource,
}: FormEditorProps) {
  if (kind === "cap") {
    return (
      <CapabilityFormEditor
        source={source}
        workspace={workspace}
        canEdit={canEdit}
        onChange={onChange}
        onSwitchToSource={onSwitchToSource}
      />
    );
  }

  return (
    <ActivityFormEditor
      source={source}
      workspace={workspace}
      canEdit={canEdit}
      onChange={onChange}
      onSwitchToSource={onSwitchToSource}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Capability (.cap) structured form                                   */
/* ------------------------------------------------------------------ */

type SignalKind = "event" | "alarm" | "dataPoint";
type OutcomeKind = "response" | "event" | "alarm" | "dataPoint";

function CapabilityFormEditor({
  source,
  workspace,
  canEdit,
  onChange,
  onSwitchToSource,
}: Omit<FormEditorProps, "kind">) {
  const parsed = useMemo(() => parseCapability(source), [source]);
  const catalogue = useMemo(() => buildCatalogue(workspace), [workspace]);
  const syntaxErrors = parsed.diagnostics.filter((item) => item.severity === "error");

  const [expanded, setExpanded] = useState<Record<number, boolean>>({ 0: true });
  const [commandDrafts, setCommandDrafts] = useState<Record<number, string>>({});
  const [signalDrafts, setSignalDrafts] = useState<Record<number, string>>({});
  const [signalKinds, setSignalKinds] = useState<Record<number, SignalKind>>({});
  const [outcomeDrafts, setOutcomeDrafts] = useState<Record<number, string>>({});
  const [outcomeKinds, setOutcomeKinds] = useState<Record<number, OutcomeKind>>({});

  if (!parsed.ast || syntaxErrors.length > 0) {
    return <SyntaxErrorGuard errors={syntaxErrors} onSwitchToSource={onSwitchToSource} />;
  }

  const ast = parsed.ast;
  const knownInterfaces = Array.from(workspace.symbols.interface).sort();

  const commit = (mutate: (next: CapabilityFileNode) => void) => {
    if (!canEdit) return;
    const next = cloneAst(ast);
    mutate(next);
    onChange(printCapabilityFile(next));
  };

  const addCapability = () => {
    const existing = new Set(ast.capabilities.map((cap) => cap.name));
    let name = "NewCapability";
    let suffix = 1;
    while (existing.has(name)) {
      name = `NewCapability${++suffix}`;
    }
    const defaultInterface = knownInterfaces[0] ?? "Device";
    const device = catalogue.devices.find((d) => d.name === defaultInterface);
    const defaultCommand = device?.commands[0] ?? "Execute";
    const defaultResponse = device?.responses[0] ?? "Completed";
    const newIndex = ast.capabilities.length;

    commit((next) => {
      next.capabilities.push({
        node: "Capability",
        name,
        componentInterface: [defaultInterface],
        line: 0,
        column: 0,
        offset: 0,
        length: name.length,
        providesControlCapabilities: {
          node: "ControlCapabilities",
          commands: [defaultCommand],
          events: [],
          alarms: [],
          dataPoints: [],
        },
        providesOutcomes: {
          node: "CapabilitiesOutcome",
          responses: [defaultResponse],
          events: [],
          alarms: [],
          dataPoints: [],
        },
      });
    });
    setExpanded((prev) => ({ ...prev, [newIndex]: true }));
  };

  const ensureControl = (cap: CapabilityNode) => {
    if (!cap.providesControlCapabilities) {
      cap.providesControlCapabilities = {
        node: "ControlCapabilities",
        commands: [],
        events: [],
        alarms: [],
        dataPoints: [],
      };
    }
    return cap.providesControlCapabilities;
  };

  const ensureOutcomes = (cap: CapabilityNode) => {
    if (!cap.providesOutcomes) {
      cap.providesOutcomes = {
        node: "CapabilitiesOutcome",
        responses: [],
        events: [],
        alarms: [],
        dataPoints: [],
      };
    }
    return cap.providesOutcomes;
  };

  if (ast.capabilities.length === 0) {
    return (
      <div className="grid h-full place-items-center p-8 text-center">
        <div>
          <p className="text-sm font-medium">No device capabilities yet</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Add your first device capability to define its commands, signals, and outcomes.
          </p>
          <Button size="sm" className="mt-4" disabled={!canEdit} onClick={addCapability}>
            <Plus />
            Add capability
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto px-6 py-6">
      <div className="mx-auto max-w-3xl space-y-4">
        {ast.capabilities.map((capability, ci) => {
          const isExpanded = expanded[ci] ?? ci === 0;
          const boundInterface = capability.componentInterface[0] ?? "Device";
          const interfaceOptions = knownInterfaces.includes(boundInterface)
            ? knownInterfaces
            : [boundInterface, ...knownInterfaces];
          const device = catalogue.devices.find((item) => item.name === boundInterface);

          const commands = capability.providesControlCapabilities?.commands ?? [];
          const controlEvents = capability.providesControlCapabilities?.events ?? [];
          const controlAlarms = capability.providesControlCapabilities?.alarms ?? [];
          const controlDataPoints = capability.providesControlCapabilities?.dataPoints ?? [];
          const signals: Array<{ name: string; kind: SignalKind; index: number }> = [
            ...controlEvents.map((name, index) => ({ name, kind: "event" as const, index })),
            ...controlAlarms.map((name, index) => ({ name, kind: "alarm" as const, index })),
            ...controlDataPoints.map((name, index) => ({
              name,
              kind: "dataPoint" as const,
              index,
            })),
          ];

          const outcomeResponses = capability.providesOutcomes?.responses ?? [];
          const outcomeEvents = capability.providesOutcomes?.events ?? [];
          const outcomeAlarms = capability.providesOutcomes?.alarms ?? [];
          const outcomeDataPoints = capability.providesOutcomes?.dataPoints ?? [];
          const outcomes: Array<{ name: string; kind: OutcomeKind; index: number }> = [
            ...outcomeResponses.map((name, index) => ({ name, kind: "response" as const, index })),
            ...outcomeEvents.map((name, index) => ({ name, kind: "event" as const, index })),
            ...outcomeAlarms.map((name, index) => ({ name, kind: "alarm" as const, index })),
            ...outcomeDataPoints.map((name, index) => ({
              name,
              kind: "dataPoint" as const,
              index,
            })),
          ];

          const selectedSignalKind = signalKinds[ci] ?? "event";
          const selectedOutcomeKind = outcomeKinds[ci] ?? "response";

          if (!isExpanded) {
            return (
              <section
                key={`${capability.name}-${ci}`}
                className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 transition-colors hover:border-primary/40"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary text-muted-foreground">
                    <Box className="size-4" />
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono text-sm font-medium text-foreground">
                      {capability.name}
                    </span>
                    <span className="text-muted-foreground">bound to</span>
                    <span className="rounded bg-primary/10 px-2 py-0.5 font-mono text-[11px] text-primary">
                      {boundInterface}
                    </span>
                    {commands[0] ? (
                      <>
                        <span className="text-muted-foreground">· command</span>
                        <span className="rounded border border-border bg-secondary px-2 py-0.5 font-mono text-[11px] text-foreground">
                          {commands[0]}
                        </span>
                      </>
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={`Expand ${capability.name}`}
                    title="Expand capability"
                    onClick={() => setExpanded((prev) => ({ ...prev, [ci]: true }))}
                  >
                    <ChevronDown className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground hover:text-destructive"
                    disabled={!canEdit}
                    aria-label={`Delete ${capability.name}`}
                    title="Delete capability"
                    onClick={() => commit((next) => next.capabilities.splice(ci, 1))}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </section>
            );
          }

          return (
            <section
              key={`${capability.name}-${ci}`}
              className="overflow-hidden rounded-xl border border-border bg-card"
            >
              <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-secondary/40 px-4 py-3">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-primary/15 text-primary">
                    <Box className="size-4" />
                  </div>
                  <IdentifierInput
                    value={capability.name}
                    disabled={!canEdit}
                    ariaLabel={`Device capability name for ${capability.name}`}
                    className="h-8 w-52 rounded-lg border border-input bg-background px-2.5 font-mono text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                    onCommit={(nextName) =>
                      commit((next) => {
                        const target = next.capabilities[ci];
                        if (target) target.name = nextName;
                      })
                    }
                  />
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span>bound to</span>
                    <select
                      aria-label={`Device interface for ${capability.name}`}
                      disabled={!canEdit}
                      value={boundInterface}
                      onChange={(event) =>
                        commit((next) => {
                          const target = next.capabilities[ci];
                          if (target) target.componentInterface = [event.target.value];
                        })
                      }
                      className="h-8 rounded-lg border border-input bg-background px-2.5 font-mono text-xs text-primary outline-none focus-visible:border-primary disabled:opacity-50"
                    >
                      {interfaceOptions.map((iface) => (
                        <option key={iface} value={iface}>
                          {iface}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={`Collapse ${capability.name}`}
                    title="Collapse capability"
                    onClick={() => setExpanded((prev) => ({ ...prev, [ci]: false }))}
                  >
                    <ChevronUp className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground hover:text-destructive"
                    disabled={!canEdit}
                    aria-label={`Delete ${capability.name}`}
                    title="Delete capability"
                    onClick={() => commit((next) => next.capabilities.splice(ci, 1))}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </header>

              <div className="space-y-5 p-4">
                {/* 1. Commands */}
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">Commands</span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {countLabel(commands.length)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {commands.map((cmd, idx) => (
                      <span
                        key={`${cmd}-${idx}`}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-secondary/70 px-2.5 py-1 font-mono text-xs text-foreground"
                      >
                        <span>{cmd}</span>
                        <button
                          type="button"
                          disabled={!canEdit}
                          aria-label={`Remove command ${cmd}`}
                          onClick={() =>
                            commit((next) => {
                              next.capabilities[ci]?.providesControlCapabilities?.commands.splice(
                                idx,
                                1,
                              );
                            })
                          }
                          className="text-muted-foreground transition-colors hover:text-destructive disabled:opacity-40"
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                  <form
                    className="mt-2.5 flex flex-wrap items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const candidate = toIdentifier(commandDrafts[ci] ?? "");
                      if (!candidate) return;
                      commit((next) => {
                        const control = ensureControl(next.capabilities[ci]!);
                        if (!control.commands.includes(candidate)) {
                          control.commands.push(candidate);
                        }
                      });
                      setCommandDrafts((prev) => ({ ...prev, [ci]: "" }));
                    }}
                  >
                    <input
                      type="text"
                      list={`cap-commands-${ci}`}
                      disabled={!canEdit}
                      aria-label={`New command for ${capability.name}`}
                      placeholder="e.g. SetEcoMode"
                      value={commandDrafts[ci] ?? ""}
                      onChange={(event) =>
                        setCommandDrafts((prev) => ({ ...prev, [ci]: event.target.value }))
                      }
                      className="h-8 w-52 rounded-lg border border-input bg-background px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                    />
                    {device && device.commands.length > 0 ? (
                      <datalist id={`cap-commands-${ci}`}>
                        {device.commands.map((cmd) => (
                          <option key={cmd} value={cmd} />
                        ))}
                      </datalist>
                    ) : null}
                    <Button type="submit" variant="outline" size="sm" disabled={!canEdit}>
                      <Plus className="size-3.5" />
                      Add command
                    </Button>
                  </form>
                </div>

                <div className="border-t border-border/60" />

                {/* 2. Events & Alarms */}
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">Events &amp; Alarms</span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {countLabel(signals.length)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {signals.map((signal) => (
                      <span
                        key={`${signal.kind}-${signal.name}-${signal.index}`}
                        className="inline-flex items-center gap-2 rounded-lg border border-border bg-secondary/70 px-2.5 py-1 font-mono text-xs text-foreground"
                      >
                        <span>{signal.name}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] ${
                            signal.kind === "alarm"
                              ? "bg-destructive/15 text-destructive"
                              : signal.kind === "event"
                                ? "bg-primary/15 text-primary"
                                : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {signal.kind === "dataPoint" ? "data" : signal.kind}
                        </span>
                        <button
                          type="button"
                          disabled={!canEdit}
                          aria-label={`Remove ${signal.kind} ${signal.name}`}
                          onClick={() =>
                            commit((next) => {
                              const control = next.capabilities[ci]?.providesControlCapabilities;
                              if (!control) return;
                              if (signal.kind === "event") control.events.splice(signal.index, 1);
                              else if (signal.kind === "alarm")
                                control.alarms.splice(signal.index, 1);
                              else control.dataPoints.splice(signal.index, 1);
                            })
                          }
                          className="text-muted-foreground transition-colors hover:text-destructive disabled:opacity-40"
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                  <form
                    className="mt-2.5 flex flex-wrap items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const candidate = toIdentifier(signalDrafts[ci] ?? "");
                      if (!candidate) return;
                      commit((next) => {
                        const control = ensureControl(next.capabilities[ci]!);
                        const list =
                          selectedSignalKind === "event"
                            ? control.events
                            : selectedSignalKind === "alarm"
                              ? control.alarms
                              : control.dataPoints;
                        if (!list.includes(candidate)) list.push(candidate);
                      });
                      setSignalDrafts((prev) => ({ ...prev, [ci]: "" }));
                    }}
                  >
                    <input
                      type="text"
                      list={`cap-signals-${ci}`}
                      disabled={!canEdit}
                      aria-label={`New signal for ${capability.name}`}
                      placeholder="e.g. ZoneConditioned"
                      value={signalDrafts[ci] ?? ""}
                      onChange={(event) =>
                        setSignalDrafts((prev) => ({ ...prev, [ci]: event.target.value }))
                      }
                      className="h-8 w-48 rounded-lg border border-input bg-background px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                    />
                    {device ? (
                      <datalist id={`cap-signals-${ci}`}>
                        {(selectedSignalKind === "event"
                          ? device.events
                          : selectedSignalKind === "alarm"
                            ? device.alarms
                            : device.dataPoints
                        ).map((item) => (
                          <option key={item} value={item} />
                        ))}
                      </datalist>
                    ) : null}
                    <select
                      aria-label={`Signal type for ${capability.name}`}
                      disabled={!canEdit}
                      value={selectedSignalKind}
                      onChange={(event) =>
                        setSignalKinds((prev) => ({
                          ...prev,
                          [ci]: event.target.value as SignalKind,
                        }))
                      }
                      className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                    >
                      <option value="event">event</option>
                      <option value="alarm">alarm</option>
                      <option value="dataPoint">data</option>
                    </select>
                    <Button type="submit" variant="outline" size="sm" disabled={!canEdit}>
                      <Plus className="size-3.5" />
                      Add signal
                    </Button>
                  </form>
                </div>

                <div className="border-t border-border/60" />

                {/* 3. Outcomes */}
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">Outcomes</span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {countLabel(outcomes.length)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {outcomes.map((item) => (
                      <span
                        key={`${item.kind}-${item.name}-${item.index}`}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-secondary/70 px-2.5 py-1 font-mono text-xs text-foreground"
                      >
                        <span>{item.name}</span>
                        {item.kind !== "response" ? (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {item.kind === "dataPoint" ? "data" : item.kind}
                          </span>
                        ) : null}
                        <button
                          type="button"
                          disabled={!canEdit}
                          aria-label={`Remove outcome ${item.name}`}
                          onClick={() =>
                            commit((next) => {
                              const out = next.capabilities[ci]?.providesOutcomes;
                              if (!out) return;
                              if (item.kind === "response") out.responses.splice(item.index, 1);
                              else if (item.kind === "event") out.events.splice(item.index, 1);
                              else if (item.kind === "alarm") out.alarms.splice(item.index, 1);
                              else out.dataPoints.splice(item.index, 1);
                            })
                          }
                          className="text-muted-foreground transition-colors hover:text-destructive disabled:opacity-40"
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                  <form
                    className="mt-2.5 flex flex-wrap items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const candidate = toIdentifier(outcomeDrafts[ci] ?? "");
                      if (!candidate) return;
                      commit((next) => {
                        const out = ensureOutcomes(next.capabilities[ci]!);
                        const list =
                          selectedOutcomeKind === "response"
                            ? out.responses
                            : selectedOutcomeKind === "event"
                              ? out.events
                              : selectedOutcomeKind === "alarm"
                                ? out.alarms
                                : out.dataPoints;
                        if (!list.includes(candidate)) list.push(candidate);
                      });
                      setOutcomeDrafts((prev) => ({ ...prev, [ci]: "" }));
                    }}
                  >
                    <input
                      type="text"
                      list={`cap-outcomes-${ci}`}
                      disabled={!canEdit}
                      aria-label={`New outcome for ${capability.name}`}
                      placeholder="e.g. ConditioningAccepted"
                      value={outcomeDrafts[ci] ?? ""}
                      onChange={(event) =>
                        setOutcomeDrafts((prev) => ({ ...prev, [ci]: event.target.value }))
                      }
                      className="h-8 w-48 rounded-lg border border-input bg-background px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                    />
                    {device ? (
                      <datalist id={`cap-outcomes-${ci}`}>
                        {(selectedOutcomeKind === "response"
                          ? device.responses
                          : selectedOutcomeKind === "event"
                            ? device.events
                            : selectedOutcomeKind === "alarm"
                              ? device.alarms
                              : device.dataPoints
                        ).map((item) => (
                          <option key={item} value={item} />
                        ))}
                      </datalist>
                    ) : null}
                    <select
                      aria-label={`Outcome type for ${capability.name}`}
                      disabled={!canEdit}
                      value={selectedOutcomeKind}
                      onChange={(event) =>
                        setOutcomeKinds((prev) => ({
                          ...prev,
                          [ci]: event.target.value as OutcomeKind,
                        }))
                      }
                      className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                    >
                      <option value="response">response</option>
                      <option value="event">event</option>
                      <option value="alarm">alarm</option>
                      <option value="dataPoint">data</option>
                    </select>
                    <Button type="submit" variant="outline" size="sm" disabled={!canEdit}>
                      <Plus className="size-3.5" />
                      Add outcome
                    </Button>
                  </form>
                </div>
              </div>
            </section>
          );
        })}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canEdit}
            onClick={addCapability}
          >
            <Plus />
            Add capability
          </Button>
          <p className="text-[11px] text-muted-foreground">
            Form edits stay in sync with Source mode, reformat canonical DSL output, and do not
            preserve inline comments.
          </p>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Activity workflow (.activity) structured form                       */
/* ------------------------------------------------------------------ */

type BranchChoice = "normal" | "conditional" | "failure";

function performerSummary(activity: ActivityNode): string {
  if (activity.bindCapability) return activity.bindCapability;
  if (activity.requiredCapability) return activity.requiredCapability;
  if (activity.requiresOperation.length > 0) return activity.requiresOperation.join(", ");
  if (activity.childActivityDiagram) return activity.childActivityDiagram;
  return "Unassigned";
}

function ActivityFormEditor({
  source,
  workspace,
  canEdit,
  onChange,
  onSwitchToSource,
}: Omit<FormEditorProps, "kind">) {
  const parsed = useMemo(() => parseActivity(source), [source]);
  const catalogue = useMemo(() => buildCatalogue(workspace), [workspace]);
  const syntaxErrors = parsed.diagnostics.filter((item) => item.severity === "error");

  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [branchKindDraft, setBranchKindDraft] = useState<Record<string, BranchChoice>>({});
  const [branchTargetDraft, setBranchTargetDraft] = useState<Record<string, string>>({});
  const [branchOutcomeDraft, setBranchOutcomeDraft] = useState<Record<string, string>>({});

  if (!parsed.ast || syntaxErrors.length > 0) {
    return <SyntaxErrorGuard errors={syntaxErrors} onSwitchToSource={onSwitchToSource} />;
  }

  const ast = parsed.ast;
  const knownCapabilities = Array.from(workspace.symbols.capability).sort();
  const knownOperations = Array.from(workspace.symbols.operation).sort();

  const commit = (mutate: (next: ActivityFileNode) => void) => {
    if (!canEdit) return;
    const next = cloneAst(ast);
    mutate(next);
    onChange(printActivityFile(next));
  };

  const updateDiagram = (
    diagramIndex: number,
    producer: (diagram: ActivityDiagramNode) => ActivityDiagramNode,
  ) => {
    commit((next) => {
      const current = next.diagrams[diagramIndex];
      if (!current) return;
      next.diagrams[diagramIndex] = producer(current);
    });
  };

  const addStep = (diagramIndex: number, diagram: ActivityDiagramNode) => {
    const stepName = "Step";
    let suffix = diagram.activities.length + 1;
    while (diagram.activities.some((item) => item.name === `${stepName}${suffix}`)) {
      suffix += 1;
    }
    const finalName = `${stepName}${suffix}`;
    const firstCap = knownCapabilities[0];
    const entry = firstCap ? catalogue.capabilities.find((c) => c.name === firstCap) : null;

    updateDiagram(diagramIndex, (current) => {
      if (firstCap) {
        return addActivity(current, finalName, {
          kind: "capability",
          ref: firstCap,
          controls: entry?.commands.slice(0, 2) ?? [],
        });
      }
      const next = addActivity(current, finalName, {
        kind: "capability",
        ref: "PrimaryCapability",
      });
      const added = next.activities[next.activities.length - 1];
      if (added) {
        delete added.bindCapability;
        added.requiredCapability = "PrimaryCapability";
      }
      return next;
    });
    setExpandedSteps((prev) => ({ ...prev, [`${diagramIndex}:${finalName}`]: true }));
  };

  if (ast.diagrams.length === 0) {
    return (
      <div className="grid h-full place-items-center p-8 text-center">
        <div>
          <p className="text-sm font-medium">No workflow diagram declared</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Create a starter workflow diagram to start adding steps and branches.
          </p>
          <Button
            size="sm"
            className="mt-4"
            disabled={!canEdit}
            onClick={() =>
              commit((next) => {
                next.diagrams.push({
                  node: "ActivityDiagram",
                  name: "Workflow",
                  line: 0,
                  column: 0,
                  offset: 0,
                  length: 8,
                  dataObjects: [],
                  contextDataModel: [],
                  physicalContext: [],
                  results: [],
                  activities: [
                    {
                      node: "Activity",
                      name: "StartWorkflow",
                      description: "Initial workflow step",
                      requiredCapability: "PrimaryCapability",
                      time: 10,
                      unit: "secs",
                      line: 0,
                      column: 0,
                      offset: 0,
                      length: 13,
                      inputParameters: [],
                      useControlCapabilities: [],
                      requiresOperation: [],
                      conditionalActivity: [],
                      interruptedBy: [],
                      interrupts: [],
                    },
                  ],
                });
              })
            }
          >
            <Plus />
            Create workflow
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto px-6 py-6">
      <div className="mx-auto max-w-3xl space-y-6">
        {ast.diagrams.map((diagram, di) => {
          const stepNames = diagram.activities.map((item) => item.name);
          return (
            <div key={`${diagram.name}-${di}`} className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
                <div className="flex items-center gap-3">
                  <span className="text-xs font-medium text-muted-foreground">Workflow name</span>
                  <IdentifierInput
                    value={diagram.name}
                    disabled={!canEdit}
                    ariaLabel="Workflow diagram name"
                    className="h-8 w-56 rounded-lg border border-input bg-background px-2.5 font-mono text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                    onCommit={(nextName) =>
                      updateDiagram(di, (current) => ({ ...current, name: nextName }))
                    }
                  />
                </div>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {diagram.activities.length} {diagram.activities.length === 1 ? "step" : "steps"}
                </span>
              </div>

              {diagram.activities.map((activity, ai) => {
                const stepKey = `${di}:${activity.name}`;
                const isExpanded = expandedSteps[stepKey] ?? ai === 0;
                const performerValue = activity.bindCapability
                  ? `cap:${activity.bindCapability}`
                  : activity.requiresOperation[0]
                    ? `op:${activity.requiresOperation[0]}`
                    : activity.requiredCapability
                      ? `req:${activity.requiredCapability}`
                      : "";

                const otherSteps = stepNames.filter((name) => name !== activity.name);
                const selectedBranchKind = branchKindDraft[stepKey] ?? "normal";
                const selectedTarget = branchTargetDraft[stepKey] ?? otherSteps[0] ?? "";
                const defaultOutcome =
                  selectedBranchKind === "failure" ? "FaultAlarm" : "Completed";
                const outcomeValue = branchOutcomeDraft[stepKey] ?? defaultOutcome;

                const outgoingBranches: Array<{
                  id: string;
                  to: string;
                  label: string;
                  kind: BranchChoice;
                }> = [];
                if (activity.nextActivity) {
                  outgoingBranches.push({
                    id: `${activity.name}->${activity.nextActivity}`,
                    to: activity.nextActivity,
                    label: "",
                    kind: "normal",
                  });
                }
                activity.conditionalActivity.forEach((condition, idx) => {
                  if (!condition.onTrueNextActivity) return;
                  const label = condition.outcomes[0]?.capabilityOutcome ?? "Completed";
                  outgoingBranches.push({
                    id: `${activity.name}-c${idx}->${condition.onTrueNextActivity}`,
                    to: condition.onTrueNextActivity,
                    label,
                    kind: isFailureOutcome(label) ? "failure" : "conditional",
                  });
                });

                if (!isExpanded) {
                  return (
                    <section
                      key={stepKey}
                      className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 transition-colors hover:border-primary/40"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary text-muted-foreground">
                          <GitBranch className="size-4" />
                        </div>
                        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono text-sm font-medium text-foreground">
                            {activity.name}
                          </span>
                          <span className="rounded bg-primary/10 px-2 py-0.5 font-mono text-[11px] text-primary">
                            {performerSummary(activity)}
                          </span>
                          {activity.time !== undefined && activity.unit ? (
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {activity.time} {activity.unit}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7"
                          aria-label={`Expand ${activity.name}`}
                          onClick={() => setExpandedSteps((prev) => ({ ...prev, [stepKey]: true }))}
                        >
                          <ChevronDown className="size-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7 text-muted-foreground hover:text-destructive"
                          disabled={!canEdit}
                          aria-label={`Delete ${activity.name}`}
                          onClick={() =>
                            updateDiagram(di, (current) => removeActivity(current, activity.name))
                          }
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    </section>
                  );
                }

                return (
                  <section
                    key={stepKey}
                    className="overflow-hidden rounded-xl border border-border bg-card"
                  >
                    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-secondary/40 px-4 py-3">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
                        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-primary/15 text-primary">
                          <GitBranch className="size-4" />
                        </div>
                        <IdentifierInput
                          value={activity.name}
                          disabled={!canEdit}
                          ariaLabel={`Step name for ${activity.name}`}
                          className="h-8 w-52 rounded-lg border border-input bg-background px-2.5 font-mono text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                          onCommit={(nextName) => {
                            if (
                              nextName !== activity.name &&
                              diagram.activities.some((other) => other.name === nextName)
                            ) {
                              return;
                            }
                            updateDiagram(di, (current) =>
                              renameActivity(current, activity.name, nextName),
                            );
                            setExpandedSteps((prev) => ({
                              ...prev,
                              [`${di}:${nextName}`]: true,
                            }));
                          }}
                        />
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7"
                          aria-label={`Collapse ${activity.name}`}
                          onClick={() =>
                            setExpandedSteps((prev) => ({ ...prev, [stepKey]: false }))
                          }
                        >
                          <ChevronUp className="size-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7 text-muted-foreground hover:text-destructive"
                          disabled={!canEdit}
                          aria-label={`Delete ${activity.name}`}
                          onClick={() =>
                            updateDiagram(di, (current) => removeActivity(current, activity.name))
                          }
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    </header>

                    <div className="space-y-4 p-4">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="space-y-1 text-xs">
                          <span className="block font-medium text-foreground">Description</span>
                          <input
                            type="text"
                            disabled={!canEdit}
                            value={activity.description ?? ""}
                            placeholder="What this step accomplishes"
                            onChange={(event) =>
                              updateDiagram(di, (current) =>
                                updateActivityMetadata(current, activity.name, {
                                  description: event.target.value,
                                }),
                              )
                            }
                            className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                          />
                        </label>

                        <label className="space-y-1 text-xs">
                          <span className="block font-medium text-foreground">
                            Device capability / performer
                          </span>
                          <select
                            disabled={!canEdit}
                            value={performerValue}
                            onChange={(event) => {
                              const raw = event.target.value;
                              if (raw.startsWith("cap:")) {
                                const capName = raw.slice(4);
                                const entry = catalogue.capabilities.find(
                                  (item) => item.name === capName,
                                );
                                updateDiagram(di, (current) =>
                                  updateActivityMetadata(current, activity.name, {
                                    performer: {
                                      kind: "capability",
                                      ref: capName,
                                      controls: entry?.commands.slice(0, 2) ?? [],
                                    },
                                  }),
                                );
                              } else if (raw.startsWith("op:")) {
                                updateDiagram(di, (current) =>
                                  updateActivityMetadata(current, activity.name, {
                                    performer: { kind: "operation", ref: raw.slice(3) },
                                  }),
                                );
                              } else if (raw.startsWith("req:")) {
                                updateDiagram(di, (current) =>
                                  updateActivityMetadata(current, activity.name, {
                                    performer: { kind: "requiredCapability", ref: raw.slice(4) },
                                  }),
                                );
                              }
                            }}
                            className="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-xs text-primary outline-none focus-visible:border-primary disabled:opacity-50"
                          >
                            {activity.requiredCapability ? (
                              <option value={`req:${activity.requiredCapability}`}>
                                {activity.requiredCapability} (placeholder)
                              </option>
                            ) : null}
                            {knownCapabilities.length > 0 ? (
                              <optgroup label="Device capabilities">
                                {knownCapabilities.map((cap) => (
                                  <option key={cap} value={`cap:${cap}`}>
                                    {cap}
                                  </option>
                                ))}
                              </optgroup>
                            ) : null}
                            {knownOperations.length > 0 ? (
                              <optgroup label="Operations">
                                {knownOperations.map((op) => (
                                  <option key={op} value={`op:${op}`}>
                                    {op}
                                  </option>
                                ))}
                              </optgroup>
                            ) : null}
                          </select>
                        </label>
                      </div>

                      <div className="flex flex-wrap items-end gap-2">
                        <label className="space-y-1 text-xs">
                          <span className="block font-medium text-foreground">Duration</span>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            disabled={!canEdit}
                            value={activity.time ?? ""}
                            placeholder="10"
                            onChange={(event) => {
                              const raw = event.target.value;
                              updateDiagram(di, (current) =>
                                updateActivityMetadata(current, activity.name, {
                                  time: raw === "" ? null : Number(raw),
                                  unit: activity.unit ?? "secs",
                                }),
                              );
                            }}
                            className="h-8 w-28 rounded-lg border border-input bg-background px-2.5 font-mono text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                          />
                        </label>
                        <select
                          aria-label={`Duration unit for ${activity.name}`}
                          disabled={!canEdit}
                          value={activity.unit ?? "secs"}
                          onChange={(event) =>
                            updateDiagram(di, (current) =>
                              updateActivityMetadata(current, activity.name, {
                                unit: event.target.value as UnitTime,
                              }),
                            )
                          }
                          className="h-8 rounded-lg border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                        >
                          {TIME_UNITS.map((unit) => (
                            <option key={unit} value={unit}>
                              {unit}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="border-t border-border/60 pt-3">
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-xs font-medium text-foreground">
                            Outgoing branches
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {countLabel(outgoingBranches.length)}
                          </span>
                        </div>
                        <div className="space-y-2">
                          {outgoingBranches.map((branch) => (
                            <div
                              key={branch.id}
                              className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
                            >
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                  branch.kind === "failure"
                                    ? "bg-destructive/15 text-destructive"
                                    : branch.kind === "conditional"
                                      ? "bg-amber-500/15 text-amber-400"
                                      : "bg-secondary text-muted-foreground"
                                }`}
                              >
                                {branch.kind === "failure"
                                  ? "Failure branch"
                                  : branch.kind === "conditional"
                                    ? "Conditional branch"
                                    : "Normal branch"}
                              </span>
                              {branch.kind !== "normal" ? (
                                <IdentifierInput
                                  value={branch.label}
                                  disabled={!canEdit}
                                  ariaLabel={`Branch outcome for ${branch.to}`}
                                  className="h-7 w-36 rounded border border-input bg-card px-2 font-mono text-[11px] text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                                  onCommit={(nextOutcome) =>
                                    updateDiagram(di, (current) =>
                                      updateBranchOutcome(current, branch.id, nextOutcome),
                                    )
                                  }
                                />
                              ) : null}
                              <span className="font-mono text-muted-foreground">→ {branch.to}</span>
                              <button
                                type="button"
                                disabled={!canEdit}
                                aria-label={`Remove branch to ${branch.to}`}
                                onClick={() =>
                                  updateDiagram(di, (current) => disconnect(current, branch.id))
                                }
                                className="ml-auto text-muted-foreground transition-colors hover:text-destructive disabled:opacity-40"
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>

                        {otherSteps.length > 0 ? (
                          <form
                            className="mt-2.5 flex flex-wrap items-center gap-2"
                            onSubmit={(event) => {
                              event.preventDefault();
                              if (!selectedTarget) return;
                              const outcome =
                                selectedBranchKind === "normal"
                                  ? undefined
                                  : toIdentifier(outcomeValue) || defaultOutcome;
                              updateDiagram(di, (current) =>
                                connect(current, activity.name, selectedTarget, outcome),
                              );
                            }}
                          >
                            <select
                              aria-label={`New branch type for ${activity.name}`}
                              disabled={!canEdit}
                              value={selectedBranchKind}
                              onChange={(event) => {
                                const nextKind = event.target.value as BranchChoice;
                                setBranchKindDraft((prev) => ({ ...prev, [stepKey]: nextKind }));
                                setBranchOutcomeDraft((prev) => ({
                                  ...prev,
                                  [stepKey]: nextKind === "failure" ? "FaultAlarm" : "Completed",
                                }));
                              }}
                              className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                            >
                              <option value="normal">Normal branch</option>
                              <option value="conditional">Conditional branch</option>
                              <option value="failure">Failure branch</option>
                            </select>
                            {selectedBranchKind !== "normal" ? (
                              <input
                                type="text"
                                disabled={!canEdit}
                                aria-label={`New branch outcome for ${activity.name}`}
                                value={outcomeValue}
                                onChange={(event) =>
                                  setBranchOutcomeDraft((prev) => ({
                                    ...prev,
                                    [stepKey]: event.target.value,
                                  }))
                                }
                                className="h-8 w-36 rounded-lg border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                              />
                            ) : null}
                            <select
                              aria-label={`Target step for ${activity.name}`}
                              disabled={!canEdit}
                              value={selectedTarget}
                              onChange={(event) =>
                                setBranchTargetDraft((prev) => ({
                                  ...prev,
                                  [stepKey]: event.target.value,
                                }))
                              }
                              className="h-8 rounded-lg border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-primary disabled:opacity-50"
                            >
                              {otherSteps.map((name) => (
                                <option key={name} value={name}>
                                  → {name}
                                </option>
                              ))}
                            </select>
                            <Button type="submit" variant="outline" size="sm" disabled={!canEdit}>
                              <Plus className="size-3.5" />
                              Add branch
                            </Button>
                          </form>
                        ) : null}
                      </div>
                    </div>
                  </section>
                );
              })}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!canEdit}
                  onClick={() => addStep(di, diagram)}
                >
                  <Plus />
                  Add step
                </Button>
                <p className="text-[11px] text-muted-foreground">
                  Form edits stay in sync with Source mode, reformat canonical DSL output, and do
                  not preserve inline comments.
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
