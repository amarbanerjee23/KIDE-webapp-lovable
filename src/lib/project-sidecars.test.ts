import { beforeEach, describe, expect, it } from "vitest";
import {
  clearAllProjectSidecars,
  clearProjectSidecars,
  getProjectSidecars,
  isKnowledgeSidecarPath,
  isKrlSidecarPath,
  isNotationSidecarPath,
  MAX_ARCHIVE_FILE_BYTES,
  normalizeArchivePath,
  setProjectSidecars,
  validateProjectSidecars,
} from "@/lib/project-sidecars";

const encode = (text: string) => new TextEncoder().encode(text);

describe("project sidecar store and validator", () => {
  beforeEach(() => clearAllProjectSidecars());

  it("validates and preserves .krl, .kide/knowledge, and .notation sidecars byte-for-byte", () => {
    const traces = encode('{"revision":1,"links":[]}\n');
    const krl = encode("knowledge GoldenKrl {}\n");
    const notation = new Uint8Array([0, 1, 2, 127, 255]);

    setProjectSidecars("proj-1", {
      ".kide/knowledge/traces.json": traces,
      "rules/golden.krl": krl,
      "MissionPlanning.activity.notation": notation,
    });

    // Mutate caller buffers after storing to verify defensive cloning.
    notation[0] = 99;

    const stored = getProjectSidecars("proj-1");
    expect(Object.keys(stored).sort()).toEqual([
      ".kide/knowledge/traces.json",
      "MissionPlanning.activity.notation",
      "rules/golden.krl",
    ]);
    expect(stored[".kide/knowledge/traces.json"]).toEqual(traces);
    expect(stored["rules/golden.krl"]).toEqual(krl);
    expect(stored["MissionPlanning.activity.notation"]).toEqual(
      new Uint8Array([0, 1, 2, 127, 255]),
    );

    expect(isKnowledgeSidecarPath(".kide/knowledge/traces.json")).toBe(true);
    expect(isKrlSidecarPath("rules/golden.krl")).toBe(true);
    expect(isNotationSidecarPath("MissionPlanning.activity.notation")).toBe(true);

    clearProjectSidecars("proj-1");
    expect(getProjectSidecars("proj-1")).toEqual({});
  });

  it("enforces exact KIDE archive path rejection rules", () => {
    expect(() => normalizeArchivePath("../escape.krl")).toThrow(/traversal/i);
    expect(() => normalizeArchivePath("nested/../escape.krl")).toThrow(/traversal/i);
    expect(() => normalizeArchivePath("/absolute.krl")).toThrow(/absolute/i);
    expect(() => normalizeArchivePath("C:/escape.krl")).toThrow(/absolute/i);
    expect(() => normalizeArchivePath(".metadata/workspace.properties")).toThrow(
      /workspace metadata/i,
    );
    expect(() => normalizeArchivePath("bad\\windows.krl")).toThrow(/invalid project path/i);
    expect(() => normalizeArchivePath("bad\0null.krl")).toThrow(/invalid project path/i);
    expect(() => normalizeArchivePath(`${"a".repeat(513)}.krl`)).toThrow(/invalid project path/i);
  });

  it("rejects duplicate case-insensitive paths, editable DSL paths, and oversized sidecars", () => {
    expect(() =>
      validateProjectSidecars({
        "rules/Golden.krl": encode("a"),
        "rules/golden.krl": encode("b"),
      }),
    ).toThrow(/duplicate path/i);

    expect(() =>
      validateProjectSidecars(
        { ".kide/knowledge/traces.json": encode("{}") },
        { ".KIDE/knowledge/traces.json": "conflict" },
      ),
    ).toThrow(/duplicate path/i);

    expect(() => validateProjectSidecars({ "Model.dml": encode("DataModel A {}") })).toThrow(
      /belongs in workspace sources/i,
    );

    expect(() =>
      validateProjectSidecars({
        "huge.notation": new Uint8Array(MAX_ARCHIVE_FILE_BYTES + 1),
      }),
    ).toThrow(/too large/i);
  });
});
