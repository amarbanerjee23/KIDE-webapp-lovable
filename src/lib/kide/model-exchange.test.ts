import { describe, expect, it } from "vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import {
  exportModelSet,
  exportProjectArchive,
  importModelSet,
  importProjectArchive,
  isAcceptableArchiveSize,
  isAcceptableModelSetSize,
  MAX_ARCHIVE_BYTES,
  MAX_ARCHIVE_FILE_BYTES,
  MAX_ARCHIVE_FILES,
  MAX_MODEL_SET_IMPORT_BYTES,
} from "@/lib/kide/model-exchange";
import { sha256 } from "@/lib/kide/sha256";

describe("verified model-set exchange", () => {
  const custom = {
    "custom/Sensors.dml": "DataModel Sensors {\n}\n",
    "robot/Control.mncspec": "Model Robot\n\nInterfaceDescription Device {\n}\n",
  };

  it("round-trips arbitrary customer-authored model paths without sample filenames", () => {
    const exported = exportModelSet(custom, "2026-10-10T00:00:00Z");
    expect(exported.files).toHaveLength(2);
    const imported = importModelSet(JSON.stringify(exported));
    expect(imported).toMatchObject({
      ok: true,
      problems: [],
      sources: custom,
      fileCount: 2,
    });
  });

  it("rejects missing checksums rather than accepting unverified content", () => {
    const exported = exportModelSet(custom);
    const [first] = exported.files;
    expect(first).toBeDefined();
    delete (first as { sha256?: string }).sha256;
    const imported = importModelSet(JSON.stringify(exported));
    expect(imported.ok).toBe(false);
    expect(imported.problems.join(" ")).toContain("SHA-256");
    expect(imported.sources).toEqual({});
  });

  it("rejects content corruption and reports no partial import", () => {
    const exported = exportModelSet(custom);
    exported.files[0]!.source += "unexpected";
    const imported = importModelSet(JSON.stringify(exported));
    expect(imported.ok).toBe(false);
    expect(imported.problems.join(" ")).toContain("checksum does not match");
    expect(imported.sources).toEqual({});
  });

  it("rejects duplicate paths including case-insensitive aliases", () => {
    const exported = exportModelSet(custom);
    exported.files.push({
      ...exported.files[0]!,
      path: exported.files[0]!.path.toUpperCase().replace(".DML", ".dml"),
    });
    const imported = importModelSet(JSON.stringify(exported));
    expect(imported.ok).toBe(false);
    expect(imported.problems.join(" ")).toContain("Duplicate model file");
  });

  it("round-trips uppercase extensions supported by the editor and PostgreSQL", () => {
    const sources = {
      "nested/Controller.MNCSPEC": "Model Controller",
      "PLANT.DML": "DataModel Plant {}",
    };
    const exported = exportModelSet(sources);
    expect(exported.files.map((file) => file.kind).sort()).toEqual(["dml", "mncspec"]);
    expect(importModelSet(JSON.stringify(exported))).toMatchObject({
      ok: true,
      sources,
      fileCount: 2,
    });
  });

  it("enforces the same 100-file limit before replacing a project", () => {
    const sources = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [`models/${index}.dml`, "DataModel Test {}"]),
    );
    const exported = exportModelSet(sources);
    expect(importModelSet(JSON.stringify(exported))).toMatchObject({
      ok: true,
      fileCount: 100,
      sources,
    });

    expect(() => exportModelSet({ ...sources, "extra.dml": "DataModel Extra {}" })).toThrow(
      "at most 100 files",
    );
    exported.files.push({ ...exported.files[0]!, path: "extra.dml" });
    const imported = importModelSet(JSON.stringify(exported));
    expect(imported).toMatchObject({ ok: false, sources: {}, fileCount: 0 });
    expect(imported.problems.join(" ")).toContain("at most 100 files");
  });

  it("refuses a checksum-valid model that exceeds the per-file storage limit", () => {
    const file = exportModelSet({ "large.dml": "x".repeat(1_000_000) });
    file.files[0]!.source += "y";
    file.files[0]!.sha256 = sha256(file.files[0]!.source);
    const outcome = importModelSet(JSON.stringify(file));
    expect(outcome).toMatchObject({ ok: false, sources: {}, fileCount: 0 });
    expect(outcome.problems.join(" ")).toContain("storage limit");
  });

  it("refuses a checksum-valid model set that exceeds the aggregate storage limit", () => {
    const source = "x".repeat(900_000);
    const large = {
      format: "kide.modelset/1",
      exportedAt: "2026-10-10T00:00:00Z",
      files: Array.from({ length: 6 }, (_, index) => ({
        path: `models/${index}.dml`,
        kind: "dml",
        source,
        sha256: sha256(source),
      })),
    };
    expect(() =>
      exportModelSet(Object.fromEntries(large.files.map((file) => [file.path, file.source]))),
    ).toThrow("total storage limit");
    const outcome = importModelSet(JSON.stringify(large));
    expect(outcome).toMatchObject({ ok: false, sources: {}, fileCount: 0 });
    expect(outcome.problems.join(" ")).toContain("total storage limit");
  });

  it("screens large upload sizes before loading or parsing the file", () => {
    expect(isAcceptableModelSetSize(0)).toBe(true);
    expect(isAcceptableModelSetSize(MAX_MODEL_SET_IMPORT_BYTES)).toBe(true);
    for (const size of [-1, Number.NaN, 1.5, MAX_MODEL_SET_IMPORT_BYTES + 1]) {
      expect(isAcceptableModelSetSize(size)).toBe(false);
    }
  });

  it("rejects malformed paths, wrong languages and unsupported formats", () => {
    const traversal = exportModelSet(custom);
    traversal.files[0]!.path = "../bad.dml";
    expect(importModelSet(JSON.stringify(traversal)).ok).toBe(false);

    const mismatched = exportModelSet(custom);
    mismatched.files[0]!.kind = "activity";
    expect(importModelSet(JSON.stringify(mismatched)).ok).toBe(false);

    const unsupported = exportModelSet(custom);
    unsupported.format = "other/999";
    expect(importModelSet(JSON.stringify(unsupported)).ok).toBe(false);
  });
});

describe("native KIDE ZIP archive exchange", () => {
  const fullDslSources = {
    "models/golden.dml": "Package Golden\nDataModel Payload {\n  primitives { int value }\n}\n",
    "models/golden.op": "Operation Inspect() {\n}\n",
    "models/golden.mncspec":
      "Model Golden\nInterfaceDescription Device {\n  commands {\n    Start[]\n  }\n  events {\n    Publish Ready[]\n  }\n}\n",
    "models/golden.cap":
      "Capability Observe compatible component interface Device {\n  providesControlCapabilities {\n    fireable commands : Start\n    receivable events : Ready\n  }\n}\n",
    "models/golden.activity":
      "ActivityDiagram GoldenWorkflow\nhas activities {\n  Activity ObserveStep {\n    requireCapability : Observe { Start, Ready }\n    nextActivity : ObserveStep\n  }\n}\n",
  };

  it("round-trips all six DSL extensions, .kide/knowledge/traces.json, and .notation sidecars byte-for-byte", () => {
    const krlBytes = strToU8(
      'knowledge GoldenKrl {\n  namespace kide = "https://kide.dev/ontology/v1#";\n}\n',
    );
    const tracesBytes = strToU8(
      JSON.stringify({ revision: 3, links: [{ id: "t1", modelPath: "models/golden.activity" }] }),
    );
    const notationBytes = new Uint8Array([
      0x7b, 0x22, 0x78, 0x22, 0x3a, 0x34, 0x32, 0x7d, 0x00, 0xff,
    ]);

    const initialZip = zipSync(
      {
        "models/golden.dml": strToU8(fullDslSources["models/golden.dml"]),
        "models/golden.op": strToU8(fullDslSources["models/golden.op"]),
        "models/golden.mncspec": strToU8(fullDslSources["models/golden.mncspec"]),
        "models/golden.cap": strToU8(fullDslSources["models/golden.cap"]),
        "models/golden.activity": strToU8(fullDslSources["models/golden.activity"]),
        "models/golden.krl": krlBytes,
        ".kide/knowledge/traces.json": tracesBytes,
        "models/golden.activity.notation": notationBytes,
      },
      { level: 6 },
    );

    const imported = importProjectArchive(initialZip);
    expect(imported.ok).toBe(true);
    expect(imported.problems).toEqual([]);
    expect(imported.fileCount).toBe(5);
    expect(imported.sidecarCount).toBe(3);
    expect(imported.sources).toEqual(fullDslSources);
    expect(imported.sidecars["models/golden.krl"]).toEqual(krlBytes);
    expect(imported.sidecars[".kide/knowledge/traces.json"]).toEqual(tracesBytes);
    expect(imported.sidecars["models/golden.activity.notation"]).toEqual(notationBytes);

    // Edit an editable model and export back to ZIP; sidecars must remain identical.
    const editedSources = {
      ...imported.sources,
      "models/golden.op": "Operation InspectUpdated() {\n}\n",
    };
    const reexported = exportProjectArchive(editedSources, imported.sidecars);
    const unpacked = unzipSync(reexported);
    expect(Object.keys(unpacked).sort()).toEqual([
      ".kide/knowledge/traces.json",
      "models/golden.activity",
      "models/golden.activity.notation",
      "models/golden.cap",
      "models/golden.dml",
      "models/golden.krl",
      "models/golden.mncspec",
      "models/golden.op",
    ]);
    expect(unpacked["models/golden.krl"]).toEqual(krlBytes);
    expect(unpacked[".kide/knowledge/traces.json"]).toEqual(tracesBytes);
    expect(unpacked["models/golden.activity.notation"]).toEqual(notationBytes);
    expect(new TextDecoder().decode(unpacked["models/golden.op"])).toBe(
      "Operation InspectUpdated() {\n}\n",
    );
  });

  it("rejects malformed ZIPs, path traversal, absolute paths, and .metadata/ entries", () => {
    const malformed = importProjectArchive(strToU8("not a zip archive"));
    expect(malformed.ok).toBe(false);
    expect(malformed.problems[0]).toMatch(/not a valid KIDE ZIP archive/i);

    const traversal = importProjectArchive(zipSync({ "../escape.dml": strToU8("DataModel A {}") }));
    expect(traversal.ok).toBe(false);
    expect(traversal.problems[0]).toMatch(/traversal/i);

    const absolute = importProjectArchive(zipSync({ "/abs.dml": strToU8("DataModel A {}") }));
    expect(absolute.ok).toBe(false);
    expect(absolute.problems[0]).toMatch(/absolute/i);

    const metadata = importProjectArchive(
      zipSync({ ".metadata/workspace.properties": strToU8("k=v") }),
    );
    expect(metadata.ok).toBe(false);
    expect(metadata.problems[0]).toMatch(/workspace metadata/i);

    const duplicate = importProjectArchive(
      zipSync({ "a/Model.dml": strToU8("a"), "a/model.dml": strToU8("b") }),
    );
    expect(duplicate.ok).toBe(false);
    expect(duplicate.problems[0]).toMatch(/duplicate path/i);
  });

  it("enforces KIDE compressed, per-file, expanded, and file-count archive limits", () => {
    expect(isAcceptableArchiveSize(0)).toBe(true);
    expect(isAcceptableArchiveSize(MAX_ARCHIVE_BYTES)).toBe(true);
    expect(isAcceptableArchiveSize(MAX_ARCHIVE_BYTES + 1)).toBe(false);
    expect(isAcceptableArchiveSize(-1)).toBe(false);

    // >10 MiB compressed limit
    const oversizedCompressed = new Uint8Array(MAX_ARCHIVE_BYTES + 1);
    oversizedCompressed[0] = 0x50;
    oversizedCompressed[1] = 0x4b;
    oversizedCompressed[2] = 0x03;
    oversizedCompressed[3] = 0x04;
    const tooLargeZip = importProjectArchive(oversizedCompressed);
    expect(tooLargeZip.ok).toBe(false);
    expect(tooLargeZip.problems[0]).toMatch(/10 MiB/i);

    // >2 MiB per-file limit (compresses tiny because of repeated bytes)
    const oversizedEntry = zipSync(
      { "big.notation": new Uint8Array(MAX_ARCHIVE_FILE_BYTES + 1) },
      { level: 1 },
    );
    const tooLargeEntry = importProjectArchive(oversizedEntry);
    expect(tooLargeEntry.ok).toBe(false);
    expect(tooLargeEntry.problems[0]).toMatch(/too large/i);

    // >20 MiB expanded limit (11 files * 2 MiB = 22 MiB expanded, tiny compressed)
    const expandedEntries: Record<string, Uint8Array> = {};
    const twoMiB = new Uint8Array(MAX_ARCHIVE_FILE_BYTES);
    for (let i = 0; i < 11; i += 1) {
      expandedEntries[`sidecar-${i}.notation`] = twoMiB;
    }
    const tooExpanded = importProjectArchive(zipSync(expandedEntries, { level: 1 }));
    expect(tooExpanded.ok).toBe(false);
    expect(tooExpanded.problems[0]).toMatch(/20 MiB/i);

    // >1000 files limit
    const manyEntries: Record<string, Uint8Array> = {};
    const tiny = strToU8("x");
    for (let i = 0; i < MAX_ARCHIVE_FILES + 1; i += 1) {
      manyEntries[`s/f${i}.notation`] = tiny;
    }
    const tooManyFiles = importProjectArchive(zipSync(manyEntries, { level: 0 }));
    expect(tooManyFiles.ok).toBe(false);
    expect(tooManyFiles.problems[0]).toMatch(/too many files/i);
  }, 20_000);
});
