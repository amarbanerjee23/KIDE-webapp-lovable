import { describe, expect, it } from "vitest";
import { EXAMPLE_WORKSPACES, linkWorkspace } from "@/lib/dsl";
import { buildAssurance } from "./assurance";
import { buildRelease } from "./release";
import { sha256 } from "./sha256";
import { synthesize } from "./synthesis";
import {
  buildSemanticCodegenModel,
  CODEGEN_TARGETS,
  generateCode,
  summarizeKrlTargets,
  type CodegenTarget,
} from "./codegen";

describe("semantic multi-target code generation", () => {
  for (const example of EXAMPLE_WORKSPACES) {
    it.each(CODEGEN_TARGETS)(
      `generates deterministic %s artifacts for ${example.domain}: ${example.title}`,
      (target: CodegenTarget) => {
        const workspace = linkWorkspace(example.files.map((file) => ({ ...file })));
        const report = synthesize(workspace);
        expect(report.ready).toBe(true);
        const candidate = report.candidates[0]!;

        const first = generateCode(workspace, candidate, target);
        const second = generateCode(
          linkWorkspace(example.files.map((file) => ({ ...file }))),
          {
            ...candidate,
            bindings: [...candidate.bindings].reverse(),
            controlNodes: [...candidate.controlNodes].reverse(),
          },
          target,
        );

        expect(first.validation.errors).toEqual([]);
        expect(first.validation.ready).toBe(true);
        expect(first.artifacts.length).toBeGreaterThan(0);
        expect(first.bundleFingerprint).toHaveLength(64);
        expect(first.modelFingerprint).toHaveLength(64);
        expect(second.bundleFingerprint).toBe(first.bundleFingerprint);
        expect(second.artifacts).toEqual(first.artifacts);

        for (const artifact of first.artifacts) {
          expect(artifact.sha256).toBe(sha256(artifact.content));
          expect(artifact.bytes).toBe(new TextEncoder().encode(artifact.content).length);
          expect(artifact.path.length).toBeGreaterThan(0);
        }
      },
    );
  }

  it("retains only the two required empty ROS 2 packaging markers", () => {
    const example = EXAMPLE_WORKSPACES[0]!;
    const workspace = linkWorkspace(example.files.map((file) => ({ ...file })));
    const candidate = synthesize(workspace).candidates[0]!;
    const bundle = generateCode(workspace, candidate, "ros2-python");

    expect(bundle.validation.ready).toBe(true);
    const controller = bundle.artifacts.find((entry) => entry.path.endsWith("/controller.py"));
    expect(controller?.content).toContain("class ");
    expect(controller?.content).toContain("create_publisher");
    const packageName = controller?.path.split("/")[1] ?? "";
    expect(packageName).not.toBe("");
    expect(controller?.path).toBe(`ros2/${packageName}/${packageName}/controller.py`);

    const empty = bundle.artifacts
      .filter((entry) => entry.content.length === 0)
      .map((entry) => entry.path)
      .sort();
    expect(empty).toEqual(
      [
        `ros2/${packageName}/resource/${packageName}`,
        `ros2/${packageName}/${packageName}/__init__.py`,
      ].sort(),
    );
    for (const entry of bundle.artifacts) {
      expect(entry.sha256).toBe(sha256(entry.content));
      expect(entry.bytes).toBe(new TextEncoder().encode(entry.content).length);
      if (!empty.includes(entry.path)) {
        expect(entry.content.length).toBeGreaterThan(0);
      }
    }
  });

  it("builds a typed semantic IR from source interface parameters", () => {
    const example = EXAMPLE_WORKSPACES[0]!;
    const workspace = linkWorkspace(example.files.map((file) => ({ ...file })));
    const candidate = synthesize(workspace).candidates[0]!;

    const { model, validation } = buildSemanticCodegenModel(workspace, candidate);

    expect(validation.ready).toBe(true);
    expect(model).not.toBeNull();
    expect(model!.nodes.length).toBeGreaterThan(0);
    expect(model!.nodes.some((node) => node.commands.length > 0)).toBe(true);
    expect(
      model!.nodes
        .flatMap((node) => node.commands)
        .every((command) =>
          command.parameters.every(
            (parameter) => parameter.name.length > 0 && parameter.type.length > 0,
          ),
        ),
    ).toBe(true);
  });

  it("fails closed when the candidate is not independently valid", () => {
    const example = EXAMPLE_WORKSPACES[0]!;
    const workspace = linkWorkspace(example.files.map((file) => ({ ...file })));
    const candidate = synthesize(workspace).candidates[0]!;
    const invalid = {
      ...candidate,
      validation: {
        ...candidate.validation,
        errors: 1,
        messages: ["synthetic validation failure"],
      },
    };

    for (const target of CODEGEN_TARGETS) {
      const bundle = generateCode(workspace, invalid, target);
      expect(bundle.validation.ready).toBe(false);
      expect(bundle.artifacts).toEqual([]);
      expect(bundle.validation.errors).toContain(
        "The selected synthesis candidate has validation errors.",
      );
    }
  });

  it("does not invent undeclared commands", () => {
    const example = EXAMPLE_WORKSPACES[0]!;
    const workspace = linkWorkspace(example.files.map((file) => ({ ...file })));
    const candidate = synthesize(workspace).candidates[0]!;
    const commandNames = new Set(
      workspace.files.flatMap((file) =>
        file.result.ast?.node === "Model"
          ? file.result.ast.interfaces.flatMap((iface) =>
              iface.commands.map((command) => command.name),
            )
          : [],
      ),
    );

    const { model } = buildSemanticCodegenModel(workspace, candidate);
    expect(model).not.toBeNull();
    for (const command of model!.nodes.flatMap((node) => node.commands)) {
      expect(commandNames.has(command.name)).toBe(true);
    }
  });
  it("binds generated target code into the checksummed release manifest", () => {
    const example = EXAMPLE_WORKSPACES[0]!;
    const workspace = linkWorkspace(example.files.map((file) => ({ ...file })));
    const report = synthesize(workspace);
    const candidate = report.candidates[0]!;
    const assurance = buildAssurance(workspace, report, candidate.id);
    const codegen = generateCode(workspace, candidate, "ros2-python");

    const release = buildRelease(workspace, report, assurance, "1.0.0", {
      codegenBundles: [codegen],
      approvalCurrent: true,
    });

    expect(release.releasable).toBe(true);
    expect(release.artifacts.some((entry) => entry.kind === "code")).toBe(true);
    expect(
      release.artifacts.some((entry) => entry.path === "evidence/codegen-ros2-python.json"),
    ).toBe(true);

    const manifest = JSON.parse(release.manifest) as {
      codegen: Array<{ target: string; bundleFingerprint: string; ready: boolean }>;
    };
    expect(manifest.codegen).toEqual([
      expect.objectContaining({
        target: "ros2-python",
        bundleFingerprint: codegen.bundleFingerprint,
        ready: true,
      }),
    ]);
    expect(release.manifestHash).toBe(sha256(release.manifest));
  });

  it("blocks release when generated deployment code is invalid", () => {
    const example = EXAMPLE_WORKSPACES[0]!;
    const workspace = linkWorkspace(example.files.map((file) => ({ ...file })));
    const report = synthesize(workspace);
    const candidate = report.candidates[0]!;
    const assurance = buildAssurance(workspace, report, candidate.id);
    const codegen = generateCode(workspace, candidate, "ros2-python");
    const invalidCodegen = {
      ...codegen,
      validation: {
        ...codegen.validation,
        ready: false,
        errors: ["synthetic codegen failure"],
      },
    };

    const release = buildRelease(workspace, report, assurance, "1.0.0", {
      codegenBundles: [invalidCodegen],
      approvalCurrent: true,
    });

    expect(release.releasable).toBe(false);
    expect(release.blockedBy).toContain("Generated deployment code");
  });

  it("surfaces a clear read-only notice when KRL targets are present", () => {
    const example = EXAMPLE_WORKSPACES[0]!;
    const krlSource = `knowledge GoldenKrl {
  namespace kide = "https://kide.dev/ontology/v1#";
  fact kide:Camera kide:providesCapability iri "urn:kide:capability:Observe";
  query FindObserve(capability: iri) {
    match ?device kide:providesCapability ?capability;
    select ?device;
  }
  template JavaBinding(name: string, resource: iri) for java
    body "class \${name} {}";
  target ObserveBinding type java {
    template JavaBinding;
    output "generated/ObserveBinding.java";
    bind name: string = string "ObserveBinding";
    bind resource: iri = query FindObserve(iri "urn:kide:capability:Observe").device;
  }
}
`;
    const workspace = linkWorkspace([
      ...example.files.map((file) => ({ ...file })),
      { path: "golden.krl", kind: "krl", source: krlSource },
    ]);
    const notice = summarizeKrlTargets(workspace);
    expect(notice).not.toBeNull();
    expect(notice?.targets).toEqual([
      {
        file: "golden.krl",
        modelName: "GoldenKrl",
        targetName: "ObserveBinding",
        targetType: "java",
        template: "JavaBinding",
        outputPath: "generated/ObserveBinding.java",
        bindingCount: 2,
      },
    ]);
    expect(notice?.message).toContain("KIDE desktop or CLI");

    const candidate = synthesize(workspace).candidates[0]!;
    const bundle = generateCode(workspace, candidate, "ros2-python");
    expect(bundle.validation.ready).toBe(true);
    expect(bundle.validation.warnings).toContain(notice?.message);
  });
});
