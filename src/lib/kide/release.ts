/**
 * Release Centre.
 *
 * Packages the qualified state of a project into a versioned bundle: the five
 * source models, the generated control model, the evidence ledger, the
 * traceability matrix and the gate results — each artefact checksummed, with
 * a manifest that is itself checksummed. The bundle is only marked releasable
 * when every gate passes; a blocked bundle can still be exported for review,
 * clearly labelled as such.
 */
import type { Workspace } from "@/lib/dsl";
import type { SynthesisReport } from "./synthesis";
import type { AssuranceReport } from "./assurance";
import { sha256 } from "./sha256";
import type { GraphSynthesisInputEvidence } from "./graph-synthesis-promotion";
import { isSafeRelativeArtifactPath, type CodegenBundle } from "./codegen";

export interface ReleaseArtifact {
  path: string;
  kind: "model" | "generated" | "code" | "evidence" | "report";
  bytes: number;
  sha256: string;
  content: string;
}

export interface ReleaseBundle {
  version: string;
  generator: string;
  design: string | null;
  candidateFingerprint: string | null;
  approvalFingerprint: string | null;
  releasable: boolean;
  blockedBy: string[];
  artifacts: ReleaseArtifact[];
  manifest: string;
  manifestHash: string;
}

function artifact(path: string, kind: ReleaseArtifact["kind"], content: string): ReleaseArtifact {
  return {
    path,
    kind,
    content,
    bytes: new TextEncoder().encode(content).length,
    sha256: sha256(content),
  };
}

/** Stable stringify so the same inputs always produce the same checksum. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner) => {
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
      return Object.fromEntries(
        Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
      );
    }
    return inner;
  });
}

/**
 * SemVer 2.0 release identifiers are also used in exported filenames.
 * Reject unsafe separators, Unicode control characters, malformed versions
 * and numeric prerelease identifiers with leading zeroes at the domain layer.
 */
const RELEASE_VERSION_PATTERN =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function isValidReleaseVersion(value: string): boolean {
  if (value.length === 0 || value.length > 64) return false;
  const match = RELEASE_VERSION_PATTERN.exec(value);
  if (!match) return false;

  const prerelease = match[4];
  if (!prerelease) return true;
  return prerelease.split(".").every((identifier) => {
    if (!/^[0-9]+$/.test(identifier)) return true;
    return identifier === "0" || !identifier.startsWith("0");
  });
}

export interface ReleaseEvidenceContext {
  graphSynthesisInputs?: GraphSynthesisInputEvidence | null;
  approvalFingerprint?: string | null;
  approvalCurrent?: boolean;
  codegenBundles?: CodegenBundle[];
}

export function buildRelease(
  workspace: Workspace,
  report: SynthesisReport,
  assurance: AssuranceReport,
  version: string,
  evidenceContext?: ReleaseEvidenceContext,
): ReleaseBundle {
  const candidate = assurance.candidate;
  const candidateFingerprint = candidate ? sha256(candidate.generatedMnc) : null;
  const approvalFingerprint = evidenceContext?.approvalFingerprint ?? null;
  const artifacts: ReleaseArtifact[] = [];

  for (const file of [...workspace.files].sort((a, b) => a.path.localeCompare(b.path))) {
    artifacts.push(artifact(`models/${file.path}`, "model", file.source));
  }

  if (candidate) {
    artifacts.push(
      artifact(`generated/${candidate.name}.mncspec`, "generated", candidate.generatedMnc),
      artifact("evidence/ledger.json", "evidence", canonical(candidate.evidence)),
      artifact(
        "evidence/validation.json",
        "evidence",
        canonical({
          generator: report.generator,
          design: candidate.name,
          scores: candidate.scores,
          independentValidation: candidate.validation,
        }),
      ),
    );
  }

  if (evidenceContext?.graphSynthesisInputs) {
    artifacts.push(
      artifact(
        "evidence/graph-synthesis-inputs.json",
        "evidence",
        canonical(evidenceContext.graphSynthesisInputs),
      ),
    );
  }

  let hasUnsafeCodegenArtifact = false;
  const deployPaths = new Set<string>();
  for (const bundle of evidenceContext?.codegenBundles ?? []) {
    for (const generated of bundle.artifacts) {
      if (
        !isSafeRelativeArtifactPath(generated.path) ||
        generated.content.includes("\0") ||
        deployPaths.has(generated.path)
      ) {
        hasUnsafeCodegenArtifact = true;
        continue;
      }
      deployPaths.add(generated.path);
      artifacts.push(artifact(`deploy/${generated.path}`, "code", generated.content));
    }
    artifacts.push(
      artifact(
        `evidence/codegen-${bundle.target}.json`,
        "evidence",
        canonical({
          target: bundle.target,
          targetVersion: bundle.targetVersion,
          label: bundle.label,
          generator: bundle.generator,
          modelFingerprint: bundle.modelFingerprint,
          bundleFingerprint: bundle.bundleFingerprint,
          validation: bundle.validation,
          artifacts: bundle.artifacts.map(({ path, mediaType, bytes, sha256: hash }) => ({
            path,
            mediaType,
            bytes,
            sha256: hash,
          })),
        }),
      ),
    );
  }

  artifacts.push(
    artifact("reports/traceability.json", "report", canonical(assurance.traceability)),
    artifact("reports/gates.json", "report", canonical(assurance.gates)),
    artifact("evidence/qualification.json", "evidence", canonical(assurance.qualification)),
    artifact(
      "evidence/desktop-conformance.json",
      "evidence",
      canonical(assurance.qualification.conformance),
    ),
    artifact("reports/findings.json", "report", canonical(assurance.findings)),
  );

  const blockedBy = assurance.gates
    .filter((gate) => gate.status === "fail")
    .map((gate) => gate.label);
  if (!isValidReleaseVersion(version)) {
    blockedBy.push("Valid semantic release version");
  }
  if (evidenceContext?.approvalCurrent === false) {
    blockedBy.push("Current reviewer approval");
  }
  if (
    hasUnsafeCodegenArtifact ||
    (evidenceContext?.codegenBundles ?? []).some((bundle) => !bundle.validation.ready)
  ) {
    blockedBy.push("Generated deployment code");
  }

  const manifest = canonical({
    version,
    generator: report.generator,
    design: candidate?.name ?? null,
    candidateFingerprint,
    approvalFingerprint,
    releasable: blockedBy.length === 0,
    blockedBy,
    tracedPercent: assurance.tracedPercent,
    codegen: (evidenceContext?.codegenBundles ?? []).map((bundle) => ({
      target: bundle.target,
      targetVersion: bundle.targetVersion,
      generator: bundle.generator,
      modelFingerprint: bundle.modelFingerprint,
      bundleFingerprint: bundle.bundleFingerprint,
      ready: bundle.validation.ready && !hasUnsafeCodegenArtifact,
    })),
    artifacts: artifacts.map(({ path, kind, bytes, sha256: hash }) => ({
      path,
      kind,
      bytes,
      sha256: hash,
    })),
  });

  return {
    version,
    generator: report.generator,
    design: candidate?.name ?? null,
    candidateFingerprint,
    approvalFingerprint,
    releasable: blockedBy.length === 0,
    blockedBy,
    artifacts,
    manifest,
    manifestHash: sha256(manifest),
  };
}
