import { describe, expect, it } from "vitest";
import { parseActivity } from "@/lib/dsl";
import { printActivityFile } from "@/lib/dsl/activity-printer";
import {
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
} from "./activity-graph";

const STARTER = `ActivityDiagram TestFlow
has activities {
  Activity StepA {
    description : "Start step"
    requireCapability : DriveCap { MoveTo }
    time : 5.0 secs
  },
  Activity StepB {
    requireCapability : StopCap { Stop }
  }
}
`;

function parseDiagram(source = STARTER) {
  const parsed = parseActivity(source);
  expect(parsed.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return parsed.ast!.diagrams[0]!;
}

describe("activity graph helpers", () => {
  it("classifies failure outcomes and builds normal, conditional, and failure edges", () => {
    expect(isFailureOutcome("FaultAlarm")).toBe(true);
    expect(isFailureOutcome("TimeoutError")).toBe(true);
    expect(isFailureOutcome("Completed")).toBe(false);

    let diagram = parseDiagram();
    diagram = connect(diagram, "StepA", "StepB");
    let graph = buildGraph(diagram);
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]?.kind).toBe("normal");

    // Adding a failure outcome converts to a failure branch
    diagram = addActivity(diagram, "Recover", { kind: "capability", ref: "SafeCap" });
    diagram = connect(diagram, "StepA", "StepB", "Completed");
    diagram = connect(diagram, "StepA", "Recover", "FaultAlarm");
    graph = buildGraph(diagram);
    expect(graph.edges.find((e) => e.to === "StepB")?.kind).toBe("conditional");
    expect(graph.edges.find((e) => e.to === "Recover")?.kind).toBe("failure");

    // Source still parses cleanly
    const printed = printActivityFile({ node: "ActivityFile", diagrams: [diagram] });
    expect(parseActivity(printed).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("supports adding, renaming, disconnecting, and removing steps", () => {
    let diagram = parseDiagram();
    diagram = addActivity(diagram, "Check", { kind: "operation", ref: "Evaluate" });
    diagram = connect(diagram, "StepA", "Check");
    diagram = connect(diagram, "Check", "StepB", "Approved");

    diagram = renameActivity(diagram, "Check", "Verify");
    expect(diagram.activities.some((a) => a.name === "Verify")).toBe(true);
    expect(diagram.activities.find((a) => a.name === "StepA")?.nextActivity).toBe("Verify");

    const graph = buildGraph(diagram);
    const verifyEdge = graph.edges.find((e) => e.from === "Verify" && e.to === "StepB");
    expect(verifyEdge).toBeDefined();

    diagram = disconnect(diagram, verifyEdge!.id);
    expect(buildGraph(diagram).edges.some((e) => e.from === "Verify")).toBe(false);

    diagram = removeActivity(diagram, "Verify");
    expect(diagram.activities.some((a) => a.name === "Verify")).toBe(false);
    expect(diagram.activities.find((a) => a.name === "StepA")?.nextActivity).toBeUndefined();
  });

  it("updates step description, duration, and performer binding cleanly", () => {
    let diagram = parseDiagram();
    diagram = updateActivityMetadata(diagram, "StepA", {
      description: "Updated description",
      time: 12,
      unit: "mins",
      performer: { kind: "operation", ref: "PlanRoute" },
    });

    const stepA = diagram.activities.find((a) => a.name === "StepA")!;
    expect(stepA.description).toBe("Updated description");
    expect(stepA.time).toBe(12);
    expect(stepA.unit).toBe("mins");
    expect(stepA.requiresOperation).toEqual(["PlanRoute"]);
    expect(stepA.bindCapability).toBeUndefined();

    // Update unit only, then clear time and switch to capability
    diagram = updateActivityMetadata(diagram, "StepA", { unit: "hrs" });
    expect(diagram.activities.find((a) => a.name === "StepA")?.unit).toBe("hrs");

    diagram = updateActivityMetadata(diagram, "StepA", {
      description: "   ",
      time: null,
      performer: { kind: "capability", ref: "DriveCap", controls: ["MoveTo"] },
    });
    const updated = diagram.activities.find((a) => a.name === "StepA")!;
    expect(updated.description).toBeUndefined();
    expect(updated.time).toBeUndefined();
    expect(updated.bindCapability).toBe("DriveCap");
    expect(updated.useControlCapabilities).toEqual(["MoveTo"]);

    // Required capability placeholder and unknown step no-op
    diagram = updateActivityMetadata(diagram, "StepA", {
      performer: { kind: "requiredCapability", ref: "AnyCap" },
    });
    expect(diagram.activities.find((a) => a.name === "StepA")?.requiredCapability).toBe("AnyCap");
    expect(updateActivityMetadata(diagram, "Missing", { description: "x" })).toBe(diagram);
  });

  it("updates branch outcome labels and converts between normal and conditional/failure branches", () => {
    let diagram = parseDiagram();
    diagram = connect(diagram, "StepA", "StepB");

    // Promote normal edge to failure branch
    diagram = updateBranchOutcome(diagram, "StepA->StepB", "FaultAlarm");
    let graph = buildGraph(diagram);
    expect(graph.edges[0]?.kind).toBe("failure");
    expect(graph.edges[0]?.label).toBe("FaultAlarm");

    // Rename outcome to non-failure conditional
    diagram = updateBranchOutcome(diagram, graph.edges[0]!.id, "Completed");
    graph = buildGraph(diagram);
    expect(graph.edges[0]?.kind).toBe("conditional");
    expect(graph.edges[0]?.label).toBe("Completed");

    // Clear outcome on single branch reverts to normal branch
    diagram = updateBranchOutcome(diagram, graph.edges[0]!.id, "");
    graph = buildGraph(diagram);
    expect(graph.edges[0]?.kind).toBe("normal");
    expect(graph.edges[0]?.label).toBe("");

    // Layout is deterministic
    const layout = autoLayout(diagram);
    expect(layout["StepA"]?.x).toBeLessThan(layout["StepB"]!.x);
  });
});
