import { describe, expect, it } from "vitest";
import { linkWorkspace, SAMPLE_WORKSPACE } from "@/lib/dsl";
import { synthesize } from "./synthesis";
import { buildAssurance, RELEASE_GATE_COUNT } from "./assurance";
import { buildRelease } from "./release";
import { buildCatalogue } from "./catalogue";
import { sha256 } from "./sha256";
import { approvalFingerprint, type Approval } from "./approval-store";
import type { GraphSynthesisInputEvidence } from "./graph-synthesis-promotion";

const workspace = () => linkWorkspace(SAMPLE_WORKSPACE.map((f) => ({ ...f })));

describe("assurance", () => {
  it("reports 7/8 gates passing and blocks release when unapproved", () => {
    const ws = workspace();
    const assurance = buildAssurance(ws, synthesize(ws), null);
    expect(assurance.blockers).toBe(0);
    expect(assurance.gates).toHaveLength(RELEASE_GATE_COUNT);
    expect(assurance.gates.filter((gate) => gate.status === "pass")).toHaveLength(
      RELEASE_GATE_COUNT - 1,
    );
    expect(assurance.releasable).toBe(false);
    const approvalGate = assurance.gates.find((gate) => gate.id === "reviewer-approval");
    expect(approvalGate).toMatchObject({
      label: "A reviewer approved this exact design",
      status: "fail",
      detail: "Approve a design in the synthesis review before releasing.",
    });
  });

  it("passes all 8 gates and marks release ready when reviewer approval is current", () => {
    const ws = workspace();
    const report = synthesize(ws);
    const candidate = report.candidates[0]!;
    const approval: Approval = {
      candidateId: candidate.id,
      candidateName: candidate.name,
      fingerprint: approvalFingerprint(candidate.generatedMnc),
      approvedAt: "2026-10-03T00:00:00.000Z",
    };
    const assurance = buildAssurance(ws, report, candidate.id, {
      approval,
      approvalCurrent: true,
    });
    expect(assurance.blockers).toBe(0);
    expect(assurance.gates).toHaveLength(RELEASE_GATE_COUNT);
    expect(assurance.releasable).toBe(true);
    expect(assurance.gates.every((gate) => gate.status === "pass")).toBe(true);
    const approvalGate = assurance.gates.find((gate) => gate.id === "reviewer-approval");
    expect(approvalGate?.detail).toContain(candidate.name);
  });

  it("invalidates gate 8 when an existing approval is stale", () => {
    const ws = workspace();
    const report = synthesize(ws);
    const candidate = report.candidates[0]!;
    const staleApproval: Approval = {
      candidateId: candidate.id,
      candidateName: candidate.name,
      fingerprint: "0".repeat(64),
      approvedAt: "2026-10-03T00:00:00.000Z",
    };
    const assurance = buildAssurance(ws, report, candidate.id, {
      approval: staleApproval,
      approvalCurrent: false,
    });
    expect(assurance.releasable).toBe(false);
    expect(assurance.gates.filter((gate) => gate.status === "pass")).toHaveLength(
      RELEASE_GATE_COUNT - 1,
    );
    expect(assurance.gates.find((gate) => gate.id === "reviewer-approval")).toMatchObject({
      status: "fail",
      detail:
        "The models changed after approval, so the approval no longer applies. Review and approve again.",
    });
  });

  it("traces every workflow step to a control node", () => {
    const ws = workspace();
    const assurance = buildAssurance(ws, synthesize(ws), null);
    expect(assurance.traceability.length).toBeGreaterThan(0);
    expect(assurance.tracedPercent).toBe(100);
  });

  it("raises a blocker and blocks release when a model is broken", () => {
    const broken = SAMPLE_WORKSPACE.map((file) =>
      file.path.endsWith(".cap") ? { ...file, source: `${file.source}\n???` } : { ...file },
    );
    const ws = linkWorkspace(broken);
    const assurance = buildAssurance(ws, synthesize(ws), null);
    expect(assurance.blockers).toBeGreaterThan(0);
    expect(assurance.releasable).toBe(false);
  });
});

describe("release", () => {
  it("produces a deterministic checksummed bundle", () => {
    const ws = workspace();
    const report = synthesize(ws);
    const assurance = buildAssurance(ws, report, null, { approvalCurrent: true });
    const a = buildRelease(ws, report, assurance, "1.0.0", { approvalCurrent: true });
    const b = buildRelease(ws, report, assurance, "1.0.0", { approvalCurrent: true });
    expect(a.manifestHash).toBe(b.manifestHash);
    expect(a.manifestHash).toHaveLength(64);
    expect(a.releasable).toBe(true);
    expect(a.blockedBy).toEqual([]);
    expect(a.artifacts.length).toBeGreaterThan(SAMPLE_WORKSPACE.length);
  });

  it("deduplicates reviewer approval blockers and reports semantic version blockers only when invalid", () => {
    const ws = workspace();
    const report = synthesize(ws);

    const unapprovedAssurance = buildAssurance(ws, report, null, { approvalCurrent: false });
    const unapprovedValidVersion = buildRelease(ws, report, unapprovedAssurance, "1.0.0", {
      approvalCurrent: false,
    });
    expect(unapprovedValidVersion.releasable).toBe(false);
    expect(unapprovedValidVersion.blockedBy).toEqual(["A reviewer approved this exact design"]);

    const approvedAssurance = buildAssurance(ws, report, null, { approvalCurrent: true });
    const approvedInvalidVersion = buildRelease(ws, report, approvedAssurance, "not-semver", {
      approvalCurrent: true,
    });
    expect(approvedInvalidVersion.releasable).toBe(false);
    expect(approvedInvalidVersion.blockedBy).toEqual(["Valid semantic release version"]);

    const legacyAssurance = {
      ...approvedAssurance,
      gates: approvedAssurance.gates.filter((gate) => gate.id !== "reviewer-approval"),
    };
    const legacyBlocked = buildRelease(ws, report, legacyAssurance, "1.0.0", {
      approvalCurrent: false,
    });
    expect(legacyBlocked.releasable).toBe(false);
    expect(legacyBlocked.blockedBy).toEqual(["Current reviewer approval"]);
  });

  it("checksums promoted graph inputs, candidate and approval fingerprints into the release manifest", () => {
    const ws = workspace();
    const report = synthesize(ws);
    const assurance = buildAssurance(ws, report, null);
    const candidate = assurance.candidate!;
    const graphEvidence: GraphSynthesisInputEvidence = {
      mode: "graph-assisted-inputs",
      workspaceFingerprint: "w".repeat(64),
      graphSnapshotFingerprint: "g".repeat(64),
      baselineSynthesisFingerprint: "b".repeat(64),
      generatorVersion: report.generator,
      qualificationVersion: assurance.qualification.qualificationVersion,
      sourceFingerprints: ["source-a"],
      bindings: [
        {
          requiredCapability: "Move",
          deviceSemanticId: "urn:test:device",
          deviceLabel: "Test Device",
          capabilityId: "urn:test:capability",
          sourceFingerprint: "source-a",
          confidence: 0.99,
        },
      ],
    };
    const approvalHash = approvalFingerprint(candidate.generatedMnc, graphEvidence);
    const bundle = buildRelease(ws, report, assurance, "1.0.0", {
      graphSynthesisInputs: graphEvidence,
      approvalFingerprint: approvalHash,
    });

    expect(bundle.candidateFingerprint).toBe(sha256(candidate.generatedMnc));
    expect(bundle.approvalFingerprint).toBe(approvalHash);
    expect(
      bundle.artifacts.some((entry) => entry.path === "evidence/graph-synthesis-inputs.json"),
    ).toBe(true);
    expect(bundle.manifest).toContain(approvalHash);
    expect(bundle.manifest).toContain(bundle.candidateFingerprint);
  });

  it("marks the bundle blocked when gates fail", () => {
    const broken = SAMPLE_WORKSPACE.map((file) =>
      file.path.endsWith(".activity") ? { ...file, source: `${file.source}\n???` } : { ...file },
    );
    const ws = linkWorkspace(broken);
    const report = synthesize(ws);
    const bundle = buildRelease(ws, report, buildAssurance(ws, report, null), "1.0.0");
    expect(bundle.releasable).toBe(false);
    expect(bundle.blockedBy.length).toBeGreaterThan(0);
  });
});

describe("catalogue", () => {
  it("lists capabilities with their device interfaces and usage", () => {
    const catalogue = buildCatalogue(workspace());
    expect(catalogue.capabilities.length).toBeGreaterThan(0);
    expect(catalogue.eligibleCount).toBe(catalogue.capabilities.length);
    expect(catalogue.devices.length).toBeGreaterThan(0);
    expect(catalogue.capabilities.some((entry) => entry.usedBy.length > 0)).toBe(true);
  });

  it("explains why a capability is not eligible", () => {
    const patched = SAMPLE_WORKSPACE.map((file) =>
      file.path.endsWith(".cap")
        ? {
            ...file,
            source: file.source.replace(
              "fireable commands : MoveTo",
              "fireable commands : NotARealCommand",
            ),
          }
        : { ...file },
    );
    const catalogue = buildCatalogue(linkWorkspace(patched));
    const rejected = catalogue.capabilities.filter((entry) => !entry.eligible);
    expect(rejected.length).toBeGreaterThan(0);
    expect(rejected[0]!.reasons.join(" ")).toContain("NotARealCommand");
  });
});

describe("sha256", () => {
  it("matches known digests", () => {
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});
