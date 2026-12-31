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
  generateKrlCode,
  resolveKrlCodegenConfig,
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
});

describe("KIDE stateless KRL code generation", () => {
  it("resolves config overrides and strips trailing slashes", () => {
    const cfg = resolveKrlCodegenConfig({
      baseUrl: "https://kide.example///",
      accessToken: "tok-123",
      timeoutMs: 5_000,
    });
    expect(cfg).toMatchObject({
      baseUrl: "https://kide.example",
      accessToken: "tok-123",
      timeoutMs: 5_000,
    });
  });

  it("invokes POST /api/v1/krl/generate, verifies SHA-256 checksums, and returns artifacts with manifest", async () => {
    const javaContent = "package generated;\npublic final class ObserveBinding {}\n";
    const javaSha = sha256(javaContent);
    const calls: Array<{ url: string; init?: RequestInit | undefined }> = [];

    const result = await generateKrlCode("knowledge/golden.krl", "model Golden\n", {
      baseUrl: "https://kide.example",
      accessToken: "secret-jwt",
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return new Response(
          JSON.stringify({
            krlPath: "knowledge/golden.krl",
            krlModelName: "Golden",
            toolchainVersion: "1.0.0",
            fingerprint: "abc123",
            targetVersions: { java: "1" },
            artifacts: [
              {
                path: "generated/ObserveBinding.java",
                mediaType: "text/x-java-source",
                content: javaContent,
                bytes: new TextEncoder().encode(javaContent).length,
                sha256: javaSha,
                targetId: "java",
                targetVersion: "1",
                targetName: "ObserveBinding",
                templateName: "ObserveBinding.java",
              },
            ],
            manifest: {
              schemaVersion: "1",
              toolchainVersion: "1.0.0",
              fingerprint: "abc123",
              krlModelName: "Golden",
              targetVersions: { java: "1" },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://kide.example/api/v1/krl/generate");
    expect(calls[0]!.init?.method).toBe("POST");
    expect((calls[0]!.init?.headers as Record<string, string>)["Authorization"]).toBe(
      "Bearer secret-jwt",
    );
    expect(result.status).toBe("ok");
    expect(result.krlModelName).toBe("Golden");
    expect(result.fingerprint).toBe("abc123");
    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts[0]!.path).toBe("generated/ObserveBinding.java");
    expect(result.artifacts[0]!.sha256).toBe(javaSha);
    expect(result.manifest?.krlModelName).toBe("Golden");
    expect(result.manifest?.artifacts).toHaveLength(1);
    expect(result.manifest?.rawJson).toContain('"Golden"');
  });

  it("returns degraded unavailable status when service is unconfigured, returns 503, or throws network error", async () => {
    const unconfigured = await generateKrlCode("golden.krl", "model Golden\n", { baseUrl: "" });
    expect(unconfigured.status).toBe("unavailable");
    expect(unconfigured.degradedMessage).toContain("VITE_KIDE_API_URL");

    const serviceDown = await generateKrlCode("golden.krl", "model Golden\n", {
      baseUrl: "https://kide.example",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ message: "maintenance" }), { status: 503 })) as typeof fetch,
    });
    expect(serviceDown.status).toBe("unavailable");
    expect(serviceDown.degradedMessage).toContain("maintenance");

    const networkError = await generateKrlCode("golden.krl", "model Golden\n", {
      baseUrl: "https://kide.example",
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as typeof fetch,
    });
    expect(networkError.status).toBe("unavailable");
    expect(networkError.degradedMessage).toContain("ECONNREFUSED");
  });

  it("rejects non-.krl paths, oversized payloads, HTTP 4xx errors, malformed artifacts, and checksum mismatches", async () => {
    const wrongExt = await generateKrlCode("plant.dml", "DataModel Plant {}", {
      baseUrl: "https://kide.example",
    });
    expect(wrongExt.status).toBe("error");
    expect(wrongExt.error).toContain(".krl");

    const tooLarge = await generateKrlCode("golden.krl", "x".repeat(5_000_001), {
      baseUrl: "https://kide.example",
    });
    expect(tooLarge.status).toBe("error");
    expect(tooLarge.error).toContain("payload limit");

    const badRequest = await generateKrlCode("golden.krl", "bad syntax", {
      baseUrl: "https://kide.example",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ message: "KRL syntax error at line 1" }), {
          status: 400,
        })) as typeof fetch,
    });
    expect(badRequest.status).toBe("error");
    expect(badRequest.error).toContain("KRL syntax error");

    const malformed = await generateKrlCode("golden.krl", "model Golden\n", {
      baseUrl: "https://kide.example",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ artifacts: [{ path: 123 }] }), {
          status: 200,
        })) as typeof fetch,
    });
    expect(malformed.status).toBe("error");
    expect(malformed.error).toContain("malformed artifact");

    const tampered = await generateKrlCode("golden.krl", "model Golden\n", {
      baseUrl: "https://kide.example",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            artifacts: [
              {
                path: "generated/ObserveBinding.java",
                mediaType: "text/x-java-source",
                content: "class ObserveBinding {}",
                sha256: "0".repeat(64),
              },
            ],
          }),
          { status: 200 },
        )) as typeof fetch,
    });
    expect(tampered.status).toBe("error");
    expect(tampered.error).toContain("Checksum mismatch");
  });
});
