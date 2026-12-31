/**
 * Pure-TypeScript KIDE Knowledge Representation Language (KRL) validator.
 *
 * Mirrors the grammar and semantic validation checks enforced by
 * `KIDE/com.kide.krl.dsl/src/com/kide/krl/dsl/validation/KrlValidator.java`:
 * - `krl.syntax`: well-formed `knowledge <Name> { ... }` block
 * - `krl.duplicateDeclaration`: unique declaration names
 * - `krl.invalidNamespace`: namespace URI must use `http://`, `https://`, or `urn:`
 * - `krl.unsafeOutput`: target output must be a safe portable relative path outside `.kide/`
 * - `krl.templateTargetMismatch`: target `type <T>` must match template `for <T>`
 */
import type { Diagnostic } from "./ast";

export interface KrlParseResult {
  name: string | null;
  namespaces: { name: string; uri: string }[];
  queries: string[];
  templates: { name: string; targetType: string }[];
  targets: {
    name: string;
    targetType: string;
    templateName: string | null;
    outputPath: string | null;
  }[];
  diagnostics: Diagnostic[];
}

function diagnosticAt(
  source: string,
  offset: number,
  length: number,
  code: string,
  message: string,
): Diagnostic {
  const safeOffset = Math.max(0, Math.min(offset, source.length));
  const prefix = source.slice(0, safeOffset);
  const lines = prefix.split("\n");
  const line = lines.length;
  const column = (lines[lines.length - 1]?.length ?? 0) + 1;
  return {
    severity: "error",
    code,
    message,
    line,
    column,
    offset: safeOffset,
    length: Math.max(1, length),
  };
}

function isSafeOutputPath(raw: string): boolean {
  if (!raw || raw.trim().length === 0 || raw.includes("\\")) return false;
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return false;
  if (raw === ".kide" || raw.startsWith(".kide/")) return false;
  const parts = raw.split("/");
  let depth = 0;
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      depth -= 1;
      if (depth < 0) return false;
    } else {
      depth += 1;
    }
  }
  return true;
}

export function parseKrl(source: string): KrlParseResult {
  const diagnostics: Diagnostic[] = [];
  const namespaces: { name: string; uri: string }[] = [];
  const queries: string[] = [];
  const templates: { name: string; targetType: string }[] = [];
  const targets: {
    name: string;
    targetType: string;
    templateName: string | null;
    outputPath: string | null;
  }[] = [];

  const headerMatch = /^\s*knowledge\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(source);
  if (!headerMatch) {
    diagnostics.push(
      diagnosticAt(
        source,
        0,
        Math.min(source.length, 12),
        "krl.syntax",
        "Expected KRL knowledge model declaration: `knowledge <Name> { ... }`.",
      ),
    );
    return { name: null, namespaces, queries, templates, targets, diagnostics };
  }

  // Verify balanced braces outside quoted strings.
  let braceDepth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}") {
      braceDepth -= 1;
      if (braceDepth < 0) {
        diagnostics.push(diagnosticAt(source, i, 1, "krl.syntax", "Unexpected closing brace `}`."));
        break;
      }
    }
  }
  if (inString || braceDepth !== 0) {
    diagnostics.push(
      diagnosticAt(
        source,
        source.length,
        1,
        "krl.syntax",
        "Unclosed string or block in KRL model.",
      ),
    );
  }

  const seenNames = new Set<string>();
  const registerName = (name: string, offset: number) => {
    if (seenNames.has(name)) {
      diagnostics.push(
        diagnosticAt(
          source,
          offset,
          name.length,
          "krl.duplicateDeclaration",
          `Declaration names must be unique: ${name}`,
        ),
      );
    } else {
      seenNames.add(name);
    }
  };

  for (const match of source.matchAll(
    /\bnamespace\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"([^"]*)"\s*;/g,
  )) {
    const nsName = match[1]!;
    const uri = match[2]!;
    const offset = match.index ?? 0;
    registerName(nsName, offset);
    namespaces.push({ name: nsName, uri });
    if (!(uri.startsWith("http://") || uri.startsWith("https://") || uri.startsWith("urn:"))) {
      diagnostics.push(
        diagnosticAt(
          source,
          offset,
          match[0].length,
          "krl.invalidNamespace",
          "Namespace URI must use http, https or urn.",
        ),
      );
    }
  }

  for (const match of source.matchAll(/^\s*query\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)\s*\{/gm)) {
    const queryName = match[1]!;
    registerName(queryName, match.index ?? 0);
    queries.push(queryName);
  }

  const templateTypes = new Map<string, string>();
  for (const match of source.matchAll(
    /\btemplate\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)\s+for\s+([A-Za-z_][A-Za-z0-9_]*)/g,
  )) {
    const templateName = match[1]!;
    const targetType = match[2]!;
    registerName(templateName, match.index ?? 0);
    templateTypes.set(templateName, targetType);
    templates.push({ name: templateName, targetType });
  }

  for (const match of source.matchAll(
    /\btarget\s+([A-Za-z_][A-Za-z0-9_]*)\s+type\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}/g,
  )) {
    const targetName = match[1]!;
    const targetType = match[2]!;
    const body = match[3]!;
    const offset = match.index ?? 0;
    registerName(targetName, offset);

    const templateRef = /\btemplate\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/.exec(body)?.[1] ?? null;
    const outputPath = /\boutput\s+"([^"]*)"\s*;/.exec(body)?.[1] ?? null;
    targets.push({ name: targetName, targetType, templateName: templateRef, outputPath });

    if (outputPath === null || !isSafeOutputPath(outputPath)) {
      diagnostics.push(
        diagnosticAt(
          source,
          offset,
          match[0].length,
          "krl.unsafeOutput",
          "Target output escapes the generation sandbox.",
        ),
      );
    }

    if (templateRef) {
      const declaredType = templateTypes.get(templateRef);
      if (declaredType && declaredType !== targetType) {
        diagnostics.push(
          diagnosticAt(
            source,
            offset,
            match[0].length,
            "krl.templateTargetMismatch",
            "Target type must match its template target type.",
          ),
        );
      }
    }
  }

  return {
    name: headerMatch[1] ?? null,
    namespaces,
    queries,
    templates,
    targets,
    diagnostics,
  };
}
