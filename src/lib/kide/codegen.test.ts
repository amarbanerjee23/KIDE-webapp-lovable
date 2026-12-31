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

  it("generates a deterministic Java controller target and binds it into the release manifest", () => {
    const example = EXAMPLE_WORKSPACES[0]!;
    const workspace = linkWorkspace(example.files.map((file) => ({ ...file })));
    const report = synthesize(workspace);
    const candidate = report.candidates[0]!;
    const assurance = buildAssurance(workspace, report, candidate.id);
    const codegen = generateCode(workspace, candidate, "java");

    expect(codegen.validation.ready).toBe(true);
    expect(codegen.targetVersion).toBe("1");
    expect(codegen.artifacts).toHaveLength(1);
    const javaFile = codegen.artifacts[0]!;
    expect(javaFile.path).toMatch(
      /^java\/com\/kide\/generated\/[A-Za-z][A-Za-z0-9]*Controller\.java$/,
    );
    expect(javaFile.mediaType).toBe("text/x-java-source");
    expect(javaFile.content).toContain("package com.kide.generated;");
    expect(javaFile.content).toContain("public final class ");
    expect(javaFile.content).toContain("dispatchHook.dispatch(");

    const release = buildRelease(workspace, report, assurance, "1.0.0", {
      codegenBundles: [codegen],
      approvalCurrent: true,
    });
    expect(release.releasable).toBe(true);
    expect(release.artifacts.some((entry) => entry.path === "evidence/codegen-java.json")).toBe(
      true,
    );
    expect(release.artifacts.some((entry) => entry.path === `deploy/${javaFile.path}`)).toBe(true);
  });

  it("blocks release when a codegen bundle contains path traversal, NUL bytes, or duplicate paths", () => {
    const example = EXAMPLE_WORKSPACES[0]!;
    const workspace = linkWorkspace(example.files.map((file) => ({ ...file })));
    const report = synthesize(workspace);
    const candidate = report.candidates[0]!;
    const assurance = buildAssurance(workspace, report, candidate.id);
    const codegen = generateCode(workspace, candidate, "java");

    const traversalBundle = {
      ...codegen,
      artifacts: [{ ...codegen.artifacts[0]!, path: "../escape/Evil.java" }],
    };
    const traversalRelease = buildRelease(workspace, report, assurance, "1.0.0", {
      codegenBundles: [traversalBundle],
      approvalCurrent: true,
    });
    expect(traversalRelease.releasable).toBe(false);
    expect(traversalRelease.blockedBy).toContain("Generated deployment code");

    const nulBundle = {
      ...codegen,
      artifacts: [{ ...codegen.artifacts[0]!, content: "class Bad {\0}" }],
    };
    const nulRelease = buildRelease(workspace, report, assurance, "1.0.0", {
      codegenBundles: [nulBundle],
      approvalCurrent: true,
    });
    expect(nulRelease.releasable).toBe(false);
    expect(nulRelease.blockedBy).toContain("Generated deployment code");

    const duplicateBundle = {
      ...codegen,
      artifacts: [codegen.artifacts[0]!, codegen.artifacts[0]!],
    };
    const duplicateRelease = buildRelease(workspace, report, assurance, "1.0.0", {
      codegenBundles: [duplicateBundle],
      approvalCurrent: true,
    });
    expect(duplicateRelease.releasable).toBe(false);
    expect(duplicateRelease.blockedBy).toContain("Generated deployment code");
  });
});
