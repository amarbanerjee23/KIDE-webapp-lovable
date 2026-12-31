import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EXAMPLE_WORKSPACES, linkWorkspace } from "@/lib/dsl";
import { buildAssurance } from "./assurance";
import {
  CODEGEN_IR_FORMAT,
  CODEGEN_TARGETS,
  CODEGEN_TARGET_VERSIONS,
  generateCode,
  generateCodeFromIr,
  isSafeRelativeOutputPath,
  validateCodegenIr,
  type CodegenTarget,
  type SemanticCodegenModel,
} from "./codegen";
import {
  ENGINEERING_GRAPH_FORMAT,
  renderEngineeringSvg,
  validateCanonicalEngineeringGraph,
  type CanonicalEngineeringGraph,
} from "./engineering-diagrams";
import { projectEngineeringGraphToStandards } from "./engineering-model-standards";
import { buildRelease } from "./release";
import { sha256 } from "./sha256";
import { synthesize } from "./synthesis";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

function readJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(resolve(REPO_ROOT, relativePath), "utf8")) as T;
}

describe("canonical IR schemas and dual-runtime parity", () => {
  it("publishes valid kide.codegen-ir/1 and kide.engineering-graph/1 JSON schemas", () => {
    const codegenSchema = readJson<{
      $id: string;
      properties: { format: { const: string } };
      required: string[];
    }>("docs/schemas/kide.codegen-ir.v1.schema.json");
    const graphSchema = readJson<{
      $id: string;
      properties: { format: { const: string } };
      required: string[];
    }>("docs/schemas/kide.engineering-graph.v1.schema.json");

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
    expect(graphSchema.properties.format.const).toBe(ENGINEERING_GRAPH_FORMAT);
    expect(graphSchema.required).toEqual(
      expect.arrayContaining(["format", "title", "subtitle", "nodes", "edges"]),
    );
  });

  it("matches golden checksums across all four deployment targets from kide.codegen-ir/1", () => {
    const ir = readJson<SemanticCodegenModel>("tests/fixtures/canonical-ir/codegen-ir-v1.json");
    const expected = readJson<{
      codegenIrFingerprint: string;
      targets: Record<
        CodegenTarget,
        {
          targetVersion: string;
          modelFingerprint: string;
          bundleFingerprint: string;
          artifacts: Array<{ path: string; mediaType: string; bytes: number; sha256: string }>;
        }
      >;
    }>("tests/fixtures/canonical-ir/expected-checksums.json");

    expect(validateCodegenIr(ir).ready).toBe(true);
    expect(ir.fingerprint).toBe(expected.codegenIrFingerprint);
    expect(CODEGEN_TARGETS).toEqual(["java", "ros2-python", "iec61131-st", "zetta-node"]);

    for (const target of CODEGEN_TARGETS) {
      const bundle = generateCodeFromIr(ir, target);
      const golden = expected.targets[target];
      expect(bundle.validation.ready).toBe(true);
      expect(bundle.targetVersion).toBe(CODEGEN_TARGET_VERSIONS[target]);
      expect(bundle.targetVersion).toBe(golden.targetVersion);
      expect(bundle.modelFingerprint).toBe(golden.modelFingerprint);
      expect(bundle.bundleFingerprint).toBe(golden.bundleFingerprint);
      expect(
        bundle.artifacts.map(({ path, mediaType, bytes, sha256: hash }) => ({
          path,
          mediaType,
          bytes,
          sha256: hash,
        })),
      ).toEqual(golden.artifacts);
    }
  });

  it("matches golden checksums for SVG, UML 2.5.1 XMI, SysML v2.0, and trace from kide.engineering-graph/1", () => {
    const graph = readJson<CanonicalEngineeringGraph>(
      "tests/fixtures/canonical-ir/engineering-graph-v1.json",
    );
    const expected = readJson<{
      engineeringGraph: {
        title: string;
        nodeCount: number;
        edgeCount: number;
        svgSha256: string;
        umlXmiSha256: string;
        sysmlV2Sha256: string;
        traceJsonSha256: string;
      };
    }>("tests/fixtures/canonical-ir/expected-checksums.json");

    expect(validateCanonicalEngineeringGraph(graph)).toEqual([]);
    const svg = renderEngineeringSvg(graph);
    const projection = projectEngineeringGraphToStandards(graph);
    const traceJson = JSON.stringify(projection.trace, null, 2) + "\n";

    expect(graph.title).toBe(expected.engineeringGraph.title);
    expect(graph.nodes).toHaveLength(expected.engineeringGraph.nodeCount);
    expect(graph.edges).toHaveLength(expected.engineeringGraph.edgeCount);
    expect(sha256(svg)).toBe(expected.engineeringGraph.svgSha256);
    expect(sha256(projection.umlXmi)).toBe(expected.engineeringGraph.umlXmiSha256);
    expect(sha256(projection.sysmlV2)).toBe(expected.engineeringGraph.sysmlV2Sha256);
    expect(sha256(traceJson)).toBe(expected.engineeringGraph.traceJsonSha256);
  });

  it("integrates generated Java target bundles into the checksummed release manifest", () => {
    const example = EXAMPLE_WORKSPACES[0]!;
    const workspace = linkWorkspace(example.files.map((file) => ({ ...file })));
    const report = synthesize(workspace);
    const candidate = report.candidates[0]!;
    const assurance = buildAssurance(workspace, report, candidate.id);
    const javaBundle = generateCode(workspace, candidate, "java");

    expect(javaBundle.validation.ready).toBe(true);
    expect(javaBundle.targetVersion).toBe("1");
    expect(javaBundle.artifacts[0]?.path).toMatch(
      /^java\/com\/kide\/generated\/.+Controller\.java$/,
    );
    expect(javaBundle.artifacts[0]?.mediaType).toBe("text/x-java-source");

    const release = buildRelease(workspace, report, assurance, "1.0.0", {
      codegenBundles: [javaBundle],
      approvalCurrent: true,
    });

    expect(release.releasable).toBe(true);
    expect(release.artifacts.some((a) => a.path === "evidence/codegen-java.json")).toBe(true);
    expect(release.artifacts.some((a) => a.path.startsWith("deploy/java/"))).toBe(true);
    const manifest = JSON.parse(release.manifest) as {
      codegen: Array<{ target: string; targetVersion: string; bundleFingerprint: string }>;
    };
    expect(manifest.codegen).toEqual([
      expect.objectContaining({
        target: "java",
        targetVersion: "1",
        bundleFingerprint: javaBundle.bundleFingerprint,
      }),
    ]);
  });

  it("fails closed on tampered IR fingerprints, unsafe paths, and malformed graphs", () => {
    const ir = readJson<SemanticCodegenModel>("tests/fixtures/canonical-ir/codegen-ir-v1.json");
    const tampered: SemanticCodegenModel = { ...ir, fingerprint: "0".repeat(64) };
    const bundle = generateCodeFromIr(tampered, "java");
    expect(bundle.validation.ready).toBe(false);
    expect(bundle.artifacts).toEqual([]);

    expect(isSafeRelativeOutputPath("java/com/kide/generated/Controller.java")).toBe(true);
    expect(isSafeRelativeOutputPath("../escape.java")).toBe(false);
    expect(isSafeRelativeOutputPath("/etc/passwd")).toBe(false);
    expect(isSafeRelativeOutputPath("dir\\file.java")).toBe(false);
    expect(isSafeRelativeOutputPath(".kide/internal.java")).toBe(false);
    expect(isSafeRelativeOutputPath("bad\0path.java")).toBe(false);

    const badGraph: CanonicalEngineeringGraph = {
      format: ENGINEERING_GRAPH_FORMAT,
      title: "Broken",
      subtitle: "",
      nodes: [
        { id: "n0", label: "A", description: "", lane: 0, kind: "root" },
        { id: "n0", label: "B", description: "", lane: 1, kind: "data" },
      ],
      edges: [{ from: "n0", to: "n999", label: "dangling" }],
    };
    const errors = validateCanonicalEngineeringGraph(badGraph);
    expect(errors.some((e) => e.includes("Duplicate graph node ID"))).toBe(true);
    expect(errors.some((e) => e.includes("Dangling edge"))).toBe(true);
  });
});
