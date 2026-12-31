#!/usr/bin/env node
// Fail when a GitHub Actions workflow uses a mutable external action reference.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const USES_RE = /^\s*-?\s*uses:\s*([^\s#]+)/;
const PINNED_RE = /^[^@\s]+@[0-9a-fA-F]{40}$/;

export function verifyWorkflowPins(rootDir) {
  const workflowsDir = path.join(rootDir, ".github", "workflows");
  if (!fs.existsSync(workflowsDir)) {
    return {
      errors: [".github/workflows directory does not exist."],
      workflowCount: 0,
      checkedCount: 0,
    };
  }

  const entries = fs
    .readdirSync(workflowsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort();

  const errors = [];
  let checkedCount = 0;

  for (const fileName of entries) {
    const filePath = path.join(workflowsDir, fileName);
    const relativePath = path.relative(rootDir, filePath).replaceAll(path.sep, "/");
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);

    for (let index = 0; index < lines.length; index += 1) {
      const match = USES_RE.exec(lines[index]);
      if (!match) continue;

      const target = match[1].replace(/^['"]|['"]$/g, "");
      if (target.startsWith("./") || target.startsWith("docker://")) {
        continue;
      }

      checkedCount += 1;
      if (!PINNED_RE.test(target)) {
        errors.push(
          `${relativePath}:${index + 1}: external action must be pinned to a full 40-character commit SHA: ${target}`,
        );
      }
    }
  }

  if (entries.length === 0) {
    errors.push("No workflow files found under .github/workflows.");
  }

  return {
    errors,
    workflowCount: entries.length,
    checkedCount,
  };
}

function main() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = path.resolve(scriptDir, "..", "..");
  const { errors, workflowCount, checkedCount } = verifyWorkflowPins(rootDir);

  if (errors.length > 0) {
    console.error("GitHub Actions pinning check failed:");
    for (const error of errors) {
      console.error(`  - ${error}`);
    }
    process.exitCode = 2;
    return;
  }

  console.log(
    `GitHub Actions pinning check passed: all ${checkedCount} external action references across ${workflowCount} workflows use immutable 40-character commit SHAs.`,
  );
}

main();
