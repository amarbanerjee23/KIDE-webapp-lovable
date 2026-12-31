import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CODEGEN_IR_FORMAT,
  CODEGEN_TARGETS,
  generateCodeFromIr,
  isSafeRelativeArtifactPath,
  validateCodegenIr,
  type CodegenTarget,
  type SemanticCodegenModel,
} from "./codegen";
import {
  ENGINEERING_GRAPH_FORMAT,
  renderEngineeringSvg,
  validateEngineeringGraph,
  type Graph,
} from "./engineering-diagrams";
import { projectEngineeringGraphToStandards } from "./engineering-model-standards";
import { sha256 } from "./sha256";

const ROOT = resolve(process.cwd());
const readJson = <T>(relativePath: string): T =>
  JSON.parse(readFileSync(resolve(ROOT, relativePath), "utf8")) as T;

interface GoldenChecksums {
  format: string;
  codegenIrFingerprint: string;
  codegen: Record<
    CodegenTarget,
    {
      targetVersion: string;
      generator: string;
      modelFingerprint: string;
      bundleFingerprint: string;
      artifacts: Array<{ path: string; mediaType: string; bytes: number; sha256: string }>;
    }
  >;
  standards: {
    umlXmiSha256: string;
    sysmlV2Sha256: string;
    traceSha256: string;
    svgSha256: string;
  };
}

describe("canonical IR and engineering graph dual-runtime parity", () => {
  it("publishes valid JSON schemas for kide.codegen-ir/1 and kide.engineering-graph/1", () => {
    const codegenSchema = readJson<{
      properties: { format: { const: string } };
      required: string[];
    }>("schemas/kide.codegen-ir.v1.schema.json");
    expect(codegenSchema.properties.format.const).toBe(CODEGEN_IR_FORMAT);
    expect(codegenSchema.required).toEqual(
      expect.arrayContaining([
        "format",
        "version",
        "candidateId",
        "candidateName",
        "candidateFingerprint",
        "nodes",
        "fingerprint",
      ]),
    );

    const graphSchema = readJson<{
      properties: { format: { const: string } };
      required: string[];
    }>("schemas/kide.engineering-graph.v1.schema.json");
    expect(graphSchema.properties.format.const).toBe(ENGINEERING_GRAPH_FORMAT);
    expect(graphSchema.required).toEqual(
      expect.arrayContaining(["format", "title", "subtitle", "nodes", "edges"]),
    );
  });

  it("matches golden checksums across all four codegen targets", () => {
    const goldenIr = readJson<SemanticCodegenModel>("schemas/fixtures/golden-codegen-ir.json");
    const checksums = readJson<GoldenChecksums>("schemas/fixtures/golden-checksums.json");

    expect(validateCodegenIr(goldenIr)).toEqual({ ready: true, errors: [], warnings: [] });
    expect(goldenIr.fingerprint).toBe(checksums.codegenIrFingerprint);
    expect(CODEGEN_TARGETS).toEqual(
      expect.arrayContaining(["java", "ros2-python", "iec61131-st", "zetta-node"]),
    );

    for (const target of CODEGEN_TARGETS) {
      const expected = checksums.codegen[target];
      const bundle = generateCodeFromIr(goldenIr, target);
      expect(bundle.validation.ready).toBe(true);
      expect(bundle.targetVersion).toBe(expected.targetVersion);
      expect(bundle.generator).toBe(expected.generator);
      expect(bundle.modelFingerprint).toBe(expected.modelFingerprint);
      expect(bundle.bundleFingerprint).toBe(expected.bundleFingerprint);
      expect(
        bundle.artifacts.map(({ path, mediaType, bytes, sha256: hash }) => ({
          path,
          mediaType,
          bytes,
          sha256: hash,
        })),
      ).toEqual(expected.artifacts);
    }
  });

  it("matches golden checksums for UML 2.5.1 XMI, SysML v2.0, trace sidecar, and SVG", () => {
    const goldenGraph = readJson<Graph>("schemas/fixtures/golden-engineering-graph.json");
    const checksums = readJson<GoldenChecksums>("schemas/fixtures/golden-checksums.json");

    expect(validateEngineeringGraph(goldenGraph)).toEqual({ valid: true, errors: [] });

    const projection = projectEngineeringGraphToStandards(goldenGraph);
    const traceJson = `${JSON.stringify(projection.trace, null, 2)}\n`;
    const svg = renderEngineeringSvg(goldenGraph);

    expect(projection.trace.format).toBe("kide.standard-model-trace/1");
    expect(projection.trace.fidelity).toBe("structural-trace-projection");
    expect(sha256(projection.umlXmi)).toBe(checksums.standards.umlXmiSha256);
    expect(sha256(projection.sysmlV2)).toBe(checksums.standards.sysmlV2Sha256);
    expect(sha256(traceJson)).toBe(checksums.standards.traceSha256);
    expect(sha256(svg)).toBe(checksums.standards.svgSha256);
  });

  it("fails closed on malformed IR, tampered fingerprints, invalid graphs, and unsafe paths", () => {
    const goldenIr = readJson<SemanticCodegenModel>("schemas/fixtures/golden-codegen-ir.json");
    const tampered = { ...goldenIr, candidateName: "Tampered" };
    const tamperedResult = generateCodeFromIr(tampered, "java");
    expect(tamperedResult.validation.ready).toBe(false);
    expect(tamperedResult.artifacts).toEqual([]);

    const missingInterface = {
      ...goldenIr,
      nodes: [{ ...goldenIr.nodes[0]!, componentInterface: "" }],
    };
    expect(validateCodegenIr(missingInterface).ready).toBe(false);

    const invalidGraph = {
      format: ENGINEERING_GRAPH_FORMAT,
      title: "Bad",
      subtitle: "",
      nodes: [{ id: "n0", label: "Node", description: "", lane: 0, kind: "root" }],
      edges: [{ from: "n0", to: "missing", label: "uses" }],
    };
    expect(validateEngineeringGraph(invalidGraph).valid).toBe(false);

    expect(isSafeRelativeArtifactPath("java/com/kide/generated/App.java")).toBe(true);
    expect(isSafeRelativeArtifactPath("../escape.java")).toBe(false);
    expect(isSafeRelativeArtifactPath("/etc/passwd")).toBe(false);
    expect(isSafeRelativeArtifactPath("a\\b.java")).toBe(false);
    expect(isSafeRelativeArtifactPath(".kide/secret.json")).toBe(false);
    expect(isSafeRelativeArtifactPath("bad\0path.java")).toBe(false);
  });
});
