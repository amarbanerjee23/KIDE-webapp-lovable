import { describe, expect, it } from "vitest";
import { parseDsl, type DslKind } from "@/lib/dsl";
import {
  assertWorkspacePathAvailable,
  normalizeWorkspaceFilePath,
  starterSourceForKind,
} from "./workspace-files";

describe("browser workspace file lifecycle", () => {
  it("normalizes nested model paths and appends the selected extension", () => {
    expect(normalizeWorkspaceFilePath(" controls/main ", "mncspec")).toBe("controls/main.mncspec");
    expect(normalizeWorkspaceFilePath("\\controls\\main", "dml")).toBe("controls/main.dml");
    expect(normalizeWorkspaceFilePath("///controls//main", "cap")).toBe("controls/main.cap");
    expect(normalizeWorkspaceFilePath("knowledge/golden", "krl")).toBe("knowledge/golden.krl");
    expect(normalizeWorkspaceFilePath("MODEL.DML", "dml")).toBe("MODEL.DML");
  });

  it("rejects traversal, unsupported characters and language-extension mismatches", () => {
    expect(() => normalizeWorkspaceFilePath("", "dml")).toThrow("Enter a model file name");
    expect(() => normalizeWorkspaceFilePath("../secret", "dml")).toThrow("invalid segment");
    expect(() => normalizeWorkspaceFilePath("a/./b", "dml")).toThrow("invalid segment");
    expect(() => normalizeWorkspaceFilePath("a/../b", "dml")).toThrow("invalid segment");
    expect(() => normalizeWorkspaceFilePath("bad name", "dml")).toThrow("letters, numbers");
    expect(() => normalizeWorkspaceFilePath("bad:name", "dml")).toThrow("letters, numbers");
    expect(() => normalizeWorkspaceFilePath("model.cap", "dml")).toThrow("does not match");
    expect(() => normalizeWorkspaceFilePath(`${"a".repeat(513)}`, "dml")).toThrow("too long");
  });

  it("detects duplicate paths case-insensitively", () => {
    expect(() =>
      assertWorkspacePathAvailable({ "models/Plant.dml": "" }, "models/plant.dml"),
    ).toThrow("already exists");
  });

  it("allows a rename to keep the same path", () => {
    expect(() =>
      assertWorkspacePathAvailable(
        { "models/Plant.dml": "" },
        "models/Plant.dml",
        "models/Plant.dml",
      ),
    ).not.toThrow();
  });

  it("still rejects collisions with another file while renaming", () => {
    expect(() =>
      assertWorkspacePathAvailable(
        { "models/Plant.dml": "", "models/Other.dml": "" },
        "models/other.dml",
        "models/Plant.dml",
      ),
    ).toThrow("already exists");
  });

  it("creates deterministic starter source for each DSL kind", () => {
    expect(starterSourceForKind("dml", "plant.dml")).toContain("DataModel Plant");
    expect(starterSourceForKind("op", "estimate-arrival.op")).toContain(
      "Operation EstimateArrival",
    );
    expect(starterSourceForKind("mncspec", "plant.mncspec")).toContain("Model Plant");
    expect(starterSourceForKind("cap", "navigate.cap")).toContain("Capability Navigate");
    expect(starterSourceForKind("activity", "mission.activity")).toContain(
      "ActivityDiagram Mission",
    );
    expect(starterSourceForKind("krl", "golden.krl")).toContain("knowledge Golden");
  });

  it.each([
    ["dml", "plant.dml"],
    ["op", "estimate-arrival.op"],
    ["mncspec", "plant.mncspec"],
    ["cap", "navigate.cap"],
    ["activity", "mission.activity"],
    ["krl", "golden.krl"],
  ] as Array<[DslKind, string]>)("generates a parseable %s starter", (kind, path) => {
    const result = parseDsl(kind, starterSourceForKind(kind, path));
    expect(result.diagnostics.filter((item) => item.severity === "error")).toEqual([]);
  });
});
