import { describe, expect, it } from "vitest";
import { linkWorkspace } from "./index";
import { SAMPLE_WORKSPACE } from "./samples";
import {
  buildWorkspaceLanguageIndex,
  findDefinitions,
  findReferences,
} from "./workspace-language-service";

const workspace = linkWorkspace(SAMPLE_WORKSPACE);
const index = buildWorkspaceLanguageIndex(workspace);

function referenceOffset(path: string, name: string): number {
  const file = workspace.files.find((entry) => entry.path === path);
  if (!file) throw new Error(`Missing workspace file ${path}`);

  const reference = file.result.references.find(
    (entry) => entry.name === name || entry.name.endsWith(`.${name}`),
  );
  if (!reference) throw new Error(`Missing reference ${name} in ${path}`);

  return reference.offset;
}

describe("workspace language service", () => {
  it("indexes declarations across all five DSLs", () => {
    expect(
      index.definitions.some((entry) => entry.kind === "dataModel" && entry.name === "Telemetry"),
    ).toBe(true);
    expect(
      index.definitions.some(
        (entry) => entry.kind === "operation" && entry.name === "EstimateArrival",
      ),
    ).toBe(true);
    expect(
      index.definitions.some((entry) => entry.kind === "interface" && entry.name === "Vehicle"),
    ).toBe(true);
    expect(
      index.definitions.some((entry) => entry.kind === "capability" && entry.name === "Navigate"),
    ).toBe(true);
    expect(
      index.definitions.some((entry) => entry.kind === "activity" && entry.name === "PlanRoute"),
    ).toBe(true);
  });

  it("resolves a capability reference to its declaration", () => {
    const offset = referenceOffset("MissionPlanning.activity", "Navigate");
    const definitions = findDefinitions(index, "MissionPlanning.activity", offset);

    expect(definitions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "capability",
          name: "Navigate",
          path: "Ecre.cap",
        }),
      ]),
    );
  });

  it("resolves interface-item aliases to concrete command declarations", () => {
    const offset = referenceOffset("MissionPlanning.activity", "MoveTo");
    const definitions = findDefinitions(index, "MissionPlanning.activity", offset);

    expect(definitions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "MoveTo",
          path: "Ecre.mncspec",
        }),
      ]),
    );
  });

  it("finds cross-file references for an operation", () => {
    const offset = referenceOffset("MissionPlanning.activity", "EstimateArrival");
    const references = findReferences(index, "MissionPlanning.activity", offset, true);

    expect(references).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          declaration: true,
          kind: "operation",
          name: "EstimateArrival",
          path: "Ecre.op",
        }),
        expect.objectContaining({
          declaration: false,
          kind: "operation",
          name: "EstimateArrival",
          path: "MissionPlanning.activity",
        }),
      ]),
    );
  });

  it("returns no navigation target outside a symbol range", () => {
    expect(findDefinitions(index, "Ecre.dml", 0)).toEqual([]);
  });

  it("indexes KRL namespaces, queries, and templates and resolves definitions and references", () => {
    const krlSource = `knowledge GoldenKrl {
  namespace kide = "https://kide.dev/ontology/v1#";
  fact kide:Camera kide:providesCapability iri "urn:kide:capability:Observe";
  query FindObserve(capability: iri) {
    match ?device kide:providesCapability ?capability;
    select ?device;
  }
  template JavaBinding(name: string, resource: iri) for java
    body "public final class \${name} {}";
  target ObserveBinding type java {
    template JavaBinding;
    output "generated/ObserveBinding.java";
    bind name: string = string "ObserveBinding";
    bind resource: iri = query FindObserve(iri "urn:kide:capability:Observe").device;
  }
}`;
    const krlWorkspace = linkWorkspace([{ path: "golden.krl", kind: "krl", source: krlSource }]);
    const krlIndex = buildWorkspaceLanguageIndex(krlWorkspace);

    expect(
      krlIndex.definitions.some((entry) => entry.kind === "namespace" && entry.name === "kide"),
    ).toBe(true);
    expect(
      krlIndex.definitions.some((entry) => entry.kind === "query" && entry.name === "FindObserve"),
    ).toBe(true);
    expect(
      krlIndex.definitions.some(
        (entry) => entry.kind === "template" && entry.name === "JavaBinding",
      ),
    ).toBe(true);

    const krlFile = krlWorkspace.files[0]!;
    const templateRef = krlFile.result.references.find((ref) => ref.kind === "template")!;
    const queryRef = krlFile.result.references.find((ref) => ref.kind === "query")!;

    expect(findDefinitions(krlIndex, "golden.krl", templateRef.offset)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "template", name: "JavaBinding", path: "golden.krl" }),
      ]),
    );
    expect(findDefinitions(krlIndex, "golden.krl", queryRef.offset)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "query", name: "FindObserve", path: "golden.krl" }),
      ]),
    );
    expect(findReferences(krlIndex, "golden.krl", queryRef.offset, true)).toHaveLength(2);
  });
});
