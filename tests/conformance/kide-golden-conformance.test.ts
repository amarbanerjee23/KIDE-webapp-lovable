import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  linkWorkspace,
  parseActivity,
  parseCapability,
  parseDml,
  parseMnc,
  parseOperation,
  type Diagnostic,
} from "@/lib/dsl";
import { parseKrl } from "@/lib/dsl/krl";
import {
  exportModelSet,
  exportProjectArchive,
  importProjectArchive,
} from "@/lib/kide/model-exchange";
import {
  formatActivityToMncSnapshot,
  generateMinimalActivityControllerMnc,
  synthesize,
} from "@/lib/kide/synthesis";

interface UpstreamPinManifest {
  repository: string;
  commit: string;
  fixtures: Record<string, string>;
}

const PIN_PATH = resolve(process.cwd(), "conformance/kide-upstream-pin.json");
const pin = JSON.parse(readFileSync(PIN_PATH, "utf8")) as UpstreamPinManifest;

function resolveUpstreamDir(): string {
  const configured = process.env["KIDE_UPSTREAM_DIR"];
  if (!configured) {
    throw new Error(
      "KIDE_UPSTREAM_DIR is required to run cross-repo conformance tests against the pinned amarbanerjee23/KIDE checkout.",
    );
  }
  const absolute = resolve(configured);
  if (!existsSync(absolute)) {
    throw new Error(`Pinned KIDE checkout directory does not exist: ${absolute}`);
  }
  return absolute;
}

const UPSTREAM_DIR = resolveUpstreamDir();

function readUpstreamFixture(relativePath: string): string {
  const fullPath = resolve(UPSTREAM_DIR, relativePath);
  if (!existsSync(fullPath)) {
    throw new Error(`Missing pinned KIDE fixture: ${relativePath} (${fullPath})`);
  }
  return readFileSync(fullPath, "utf8");
}

function sha256Buffer(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

const errorDiagnostics = (diagnostics: Diagnostic[]) =>
  diagnostics.filter((diagnostic) => diagnostic.severity === "error");

describe("pinned amarbanerjee23/KIDE fixture integrity", () => {
  it("matches every pinned SHA-256 digest in conformance/kide-upstream-pin.json", () => {
    expect(pin.repository).toBe("amarbanerjee23/KIDE");
    expect(pin.commit).toMatch(/^[0-9a-f]{40}$/);

    const fixtureEntries = Object.entries(pin.fixtures);
    expect(fixtureEntries).toHaveLength(13);

    for (const [relativePath, expectedSha256] of fixtureEntries) {
      const fullPath = resolve(UPSTREAM_DIR, relativePath);
      expect(existsSync(fullPath), `Missing upstream fixture ${relativePath}`).toBe(true);
      const actualSha256 = sha256Buffer(readFileSync(fullPath));
      expect(actualSha256, `Fixture digest drift for ${relativePath}`).toBe(expectedSha256);
    }
  });
});

describe("KIDE golden language fixtures (12 fixtures: 6 valid + 6 invalid)", () => {
  const validFixtures = {
    dml: readUpstreamFixture("qualification/golden/languages/valid/golden.dml"),
    op: readUpstreamFixture("qualification/golden/languages/valid/golden.op"),
    mncspec: readUpstreamFixture("qualification/golden/languages/valid/golden.mncspec"),
    cap: readUpstreamFixture("qualification/golden/languages/valid/golden.cap"),
    activity: readUpstreamFixture("qualification/golden/languages/valid/golden.activity"),
    krl: readUpstreamFixture("qualification/golden/languages/valid/golden.krl"),
  };

  const invalidFixtures = {
    dml: readUpstreamFixture("qualification/golden/languages/invalid/golden.dml"),
    op: readUpstreamFixture("qualification/golden/languages/invalid/golden.op"),
    mncspec: readUpstreamFixture("qualification/golden/languages/invalid/golden.mncspec"),
    cap: readUpstreamFixture("qualification/golden/languages/invalid/golden.cap"),
    activity: readUpstreamFixture("qualification/golden/languages/invalid/golden.activity"),
    krl: readUpstreamFixture("qualification/golden/languages/invalid/golden.krl"),
  };

  it("accepts all 6 valid golden language fixtures without errors", () => {
    expect(errorDiagnostics(parseDml(validFixtures.dml).diagnostics)).toEqual([]);
    expect(errorDiagnostics(parseOperation(validFixtures.op).diagnostics)).toEqual([]);
    expect(errorDiagnostics(parseMnc(validFixtures.mncspec).diagnostics)).toEqual([]);
    expect(errorDiagnostics(parseCapability(validFixtures.cap).diagnostics)).toEqual([]);
    expect(errorDiagnostics(parseActivity(validFixtures.activity).diagnostics)).toEqual([]);
    expect(errorDiagnostics(parseKrl(validFixtures.krl).diagnostics)).toEqual([]);
  });

  it("links the 5 valid golden DSL fixtures together and synthesizes cleanly", () => {
    const workspace = linkWorkspace([
      { path: "golden.dml", kind: "dml", source: validFixtures.dml },
      { path: "golden.op", kind: "op", source: validFixtures.op },
      { path: "golden.mncspec", kind: "mncspec", source: validFixtures.mncspec },
      { path: "golden.cap", kind: "cap", source: validFixtures.cap },
      { path: "golden.activity", kind: "activity", source: validFixtures.activity },
    ]);
    expect(workspace.errorCount).toBe(0);

    const report = synthesize(workspace);
    expect(report.ready).toBe(true);
    expect(report.diagram).toBe("GoldenWorkflow");
    expect(report.candidates.length).toBeGreaterThan(0);
    for (const candidate of report.candidates) {
      expect(candidate.validation.errors).toBe(0);
    }
  });

  it("rejects all 6 invalid golden language fixtures with error diagnostics", () => {
    expect(errorDiagnostics(parseDml(invalidFixtures.dml).diagnostics).length).toBeGreaterThan(0);
    expect(errorDiagnostics(parseOperation(invalidFixtures.op).diagnostics).length).toBeGreaterThan(
      0,
    );
    expect(errorDiagnostics(parseMnc(invalidFixtures.mncspec).diagnostics).length).toBeGreaterThan(
      0,
    );
    expect(
      errorDiagnostics(parseCapability(invalidFixtures.cap).diagnostics).length,
    ).toBeGreaterThan(0);
    expect(
      errorDiagnostics(parseActivity(invalidFixtures.activity).diagnostics).length,
    ).toBeGreaterThan(0);

    const krlResult = parseKrl(invalidFixtures.krl);
    const krlCodes = errorDiagnostics(krlResult.diagnostics).map((d) => d.code);
    expect(krlCodes).toContain("krl.invalidNamespace");
    expect(krlCodes).toContain("krl.unsafeOutput");
    expect(krlCodes).toContain("krl.templateTargetMismatch");
  });
});

describe("KIDE activity-to-mnc golden synthesis snapshot", () => {
  it("matches KIDE/com.smr.activity.activity2mnc.tests/golden/activity-to-mnc.snapshot byte-for-byte", () => {
    const expectedSnapshot = readUpstreamFixture(
      "com.smr.activity.activity2mnc.tests/golden/activity-to-mnc.snapshot",
    );
    const generatedMnc = generateMinimalActivityControllerMnc("GoldenWorkflow");
    const actualSnapshot = formatActivityToMncSnapshot(generatedMnc);
    expect(actualSnapshot).toBe(expectedSnapshot);
  });
});

describe("ZIP exchange round-trip conformance with KIDE archive format", () => {
  it("preserves all 6 DSL extensions, .kide/knowledge/traces.json, and .notation sidecars byte-for-byte", () => {
    const dmlBytes = readFileSync(
      resolve(UPSTREAM_DIR, "qualification/golden/languages/valid/golden.dml"),
    );
    const opBytes = readFileSync(
      resolve(UPSTREAM_DIR, "qualification/golden/languages/valid/golden.op"),
    );
    const mncBytes = readFileSync(
      resolve(UPSTREAM_DIR, "qualification/golden/languages/valid/golden.mncspec"),
    );
    const capBytes = readFileSync(
      resolve(UPSTREAM_DIR, "qualification/golden/languages/valid/golden.cap"),
    );
    const activityBytes = readFileSync(
      resolve(UPSTREAM_DIR, "qualification/golden/languages/valid/golden.activity"),
    );
    const krlBytes = readFileSync(
      resolve(UPSTREAM_DIR, "qualification/golden/languages/valid/golden.krl"),
    );
    const tracesBytes = strToU8(
      JSON.stringify(
        {
          revision: 1,
          etag: "sha256:golden-traces",
          links: [
            {
              id: "trace-observe-1",
              knowledgeIri: "urn:kide:capability:Observe",
              modelPath: "golden.activity",
              semanticId: "GoldenWorkflow.ObserveStep",
              relation: "SATISFIES",
            },
          ],
        },
        null,
        2,
      ) + "\n",
    );
    const notationBytes = strToU8(
      JSON.stringify({
        diagramId: "GoldenWorkflow",
        bounds: { ObserveStep: { x: 120, y: 80, width: 180, height: 64 } },
      }),
    );

    const kideZip = zipSync(
      {
        "golden.dml": new Uint8Array(dmlBytes),
        "golden.op": new Uint8Array(opBytes),
        "golden.mncspec": new Uint8Array(mncBytes),
        "golden.cap": new Uint8Array(capBytes),
        "golden.activity": new Uint8Array(activityBytes),
        "golden.krl": new Uint8Array(krlBytes),
        ".kide/knowledge/traces.json": tracesBytes,
        "golden.activity.notation": notationBytes,
      },
      { level: 6 },
    );

    const imported = importProjectArchive(kideZip);
    expect(imported.ok).toBe(true);
    expect(imported.problems).toEqual([]);
    expect(imported.fileCount).toBe(5);
    expect(imported.sidecarCount).toBe(3);

    const reexportedZip = exportProjectArchive(imported.sources, imported.sidecars);
    const unpacked = unzipSync(reexportedZip);

    expect(Object.keys(unpacked).sort()).toEqual([
      ".kide/knowledge/traces.json",
      "golden.activity",
      "golden.activity.notation",
      "golden.cap",
      "golden.dml",
      "golden.krl",
      "golden.mncspec",
      "golden.op",
    ]);

    expect(unpacked["golden.dml"]).toEqual(new Uint8Array(dmlBytes));
    expect(unpacked["golden.op"]).toEqual(new Uint8Array(opBytes));
    expect(unpacked["golden.mncspec"]).toEqual(new Uint8Array(mncBytes));
    expect(unpacked["golden.cap"]).toEqual(new Uint8Array(capBytes));
    expect(unpacked["golden.activity"]).toEqual(new Uint8Array(activityBytes));
    expect(unpacked["golden.krl"]).toEqual(new Uint8Array(krlBytes));
    expect(unpacked[".kide/knowledge/traces.json"]).toEqual(tracesBytes);
    expect(unpacked["golden.activity.notation"]).toEqual(notationBytes);

    // Also verify legacy kide.modelset/1 JSON export remains valid for the 5 DSLs.
    const jsonExport = exportModelSet(imported.sources, "2026-10-10T00:00:00Z");
    expect(jsonExport.format).toBe("kide.modelset/1");
    expect(jsonExport.files).toHaveLength(5);
  });
});
