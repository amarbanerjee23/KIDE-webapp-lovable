/**
 * Import and export of a complete KIDE project or model set.
 *
 * Supports both:
 * - Native KIDE ZIP archives (`fflate`) carrying editable DSL models plus
 *   preserved `.krl`, `.kide/knowledge`, and `.notation` sidecars.
 * - Verified `kide.modelset/1` JSON documents with per-file SHA-256 checksums.
 */
import { strToU8, unzipSync, zipSync } from "fflate";
import { dslKindForPath, type DslKind } from "@/lib/dsl";
import {
  MAX_ARCHIVE_BYTES,
  MAX_ARCHIVE_EXPANDED_BYTES,
  MAX_ARCHIVE_FILE_BYTES,
  MAX_ARCHIVE_FILES,
  normalizeArchivePath,
  validateProjectSidecars,
  type ProjectSidecars,
} from "@/lib/project-sidecars";
import { MAX_WORKING_COPY_FILES, validateWorkingCopySources } from "@/lib/project-working-copy";
import { normalizeWorkspaceFilePath } from "@/lib/kide/workspace-files";
import { sha256 } from "./sha256";

export {
  MAX_ARCHIVE_BYTES,
  MAX_ARCHIVE_EXPANDED_BYTES,
  MAX_ARCHIVE_FILE_BYTES,
  MAX_ARCHIVE_FILES,
  normalizeArchivePath,
};

export const EXCHANGE_FORMAT = "kide.modelset/1";
// Allows the complete 5M-character server-side source budget even when the
// JSON document escapes characters. Reject oversized uploads before file.text().
export const MAX_MODEL_SET_IMPORT_BYTES = 40 * 1024 * 1024;

export function isAcceptableModelSetSize(size: number): boolean {
  return Number.isSafeInteger(size) && size >= 0 && size <= MAX_MODEL_SET_IMPORT_BYTES;
}

export function isAcceptableArchiveSize(size: number): boolean {
  return Number.isSafeInteger(size) && size >= 0 && size <= MAX_ARCHIVE_BYTES;
}

export function isZipArchiveBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08))
  );
}

export interface ExchangeFile {
  path: string;
  kind: DslKind;
  source: string;
  sha256: string;
}

export interface ExchangeDocument {
  format: string;
  exportedAt: string;
  files: ExchangeFile[];
}

export function exportModelSet(
  sources: Record<string, string>,
  exportedAt = new Date().toISOString(),
): ExchangeDocument {
  const validated = validateWorkingCopySources(sources);
  const files = Object.keys(validated)
    .sort()
    .map((path) => {
      const source = validated[path]!;
      const kind = dslKindForPath(path);
      if (!kind) throw new Error(`Cannot export unsupported model file "${path}".`);
      return { path, kind, source, sha256: sha256(source) };
    });
  return { format: EXCHANGE_FORMAT, exportedAt, files };
}

export interface ImportOutcome {
  ok: boolean;
  problems: string[];
  sources: Record<string, string>;
  fileCount: number;
}

/** Reads an exported model set back, refusing anything it cannot verify. */
export function importModelSet(text: string): ImportOutcome {
  const empty: ImportOutcome = { ok: false, problems: [], sources: {}, fileCount: 0 };
  if (!isAcceptableModelSetSize(text.length)) {
    return { ...empty, problems: ["Model set is too large (maximum 40 MiB)."] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ...empty, problems: ["This file is not a KIDE model set — it is not valid JSON."] };
  }

  const doc = parsed as Partial<ExchangeDocument>;
  if (doc?.format !== EXCHANGE_FORMAT) {
    return {
      ...empty,
      problems: [
        `Unsupported file format. Expected ${EXCHANGE_FORMAT}, found ${String(doc?.format ?? "nothing")}.`,
      ],
    };
  }
  if (!Array.isArray(doc.files) || doc.files.length === 0) {
    return { ...empty, problems: ["The file contains no models."] };
  }
  if (doc.files.length > MAX_WORKING_COPY_FILES) {
    return {
      ...empty,
      problems: [`Workspace may contain at most ${MAX_WORKING_COPY_FILES} files.`],
    };
  }

  const problems: string[] = [];
  const sources: Record<string, string> = {};
  const paths = new Set<string>();
  for (const file of doc.files) {
    if (
      !file ||
      typeof file.path !== "string" ||
      typeof file.source !== "string" ||
      typeof file.kind !== "string"
    ) {
      problems.push("One entry is missing its model path, language or content.");
      continue;
    }

    const kind = dslKindForPath(file.path);
    if (!kind || kind !== file.kind) {
      problems.push(`"${file.path}" has an unknown or mismatched model language.`);
      continue;
    }

    try {
      if (normalizeWorkspaceFilePath(file.path, kind) !== file.path) {
        problems.push(`"${file.path}" is not a normalized model path.`);
        continue;
      }
    } catch {
      problems.push(`"${file.path}" is not a safe model path.`);
      continue;
    }

    const identity = file.path.toLowerCase();
    if (paths.has(identity)) {
      problems.push(`Duplicate model file "${file.path}".`);
      continue;
    }
    paths.add(identity);

    if (typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256)) {
      problems.push(`"${file.path}" is missing a valid SHA-256 checksum.`);
      continue;
    }
    if (file.sha256 !== sha256(file.source)) {
      problems.push(`"${file.path}" has been altered since export — its checksum does not match.`);
      continue;
    }

    sources[file.path] = file.source;
  }

  if (problems.length > 0) return { ...empty, problems };

  // A checksum-valid JSON document can still exceed the PostgreSQL working-copy
  // contract. Never let the UI replace the current workspace with unsaveable data.
  try {
    const validated = validateWorkingCopySources(sources);
    return {
      ok: true,
      problems: [],
      sources: validated,
      fileCount: Object.keys(validated).length,
    };
  } catch (error) {
    return {
      ...empty,
      problems: [error instanceof Error ? error.message : "Invalid model sources."],
    };
  }
}

export interface ArchiveImportOutcome extends ImportOutcome {
  sidecars: ProjectSidecars;
  sidecarCount: number;
  format: "zip" | "json";
}

/**
 * Exports workspace DSL models and preserved project sidecars (`.krl`,
 * `.kide/knowledge/**`, `.notation`, etc.) as a KIDE-compatible ZIP archive.
 */
export function exportProjectArchive(
  sources: Record<string, string>,
  sidecars: ProjectSidecars = {},
): Uint8Array {
  const validatedSources = validateWorkingCopySources(sources);
  const validatedSidecars = validateProjectSidecars(sidecars, validatedSources);

  const entries: [string, Uint8Array][] = [];
  for (const [path, source] of Object.entries(validatedSources)) {
    entries.push([normalizeArchivePath(path), strToU8(source)]);
  }
  for (const [path, bytes] of Object.entries(validatedSidecars)) {
    entries.push([normalizeArchivePath(path), new Uint8Array(bytes)]);
  }

  entries.sort(([a], [b]) => a.localeCompare(b));
  const archive: Record<string, Uint8Array> = {};
  for (const [path, bytes] of entries) {
    archive[path] = bytes;
  }
  return zipSync(archive, { level: 6 });
}

/**
 * Imports a KIDE ZIP archive in the browser, enforcing KIDE's exact archive
 * bounds (10 MiB compressed, 20 MiB expanded, 2 MiB per file, 1000 files max,
 * and rejection of absolute paths, traversal, and `.metadata/` entries).
 *
 * Editable DSL models (`.dml`, `.op`, `.mncspec`, `.cap`, `.activity`) are
 * decoded as UTF-8 and validated against the working-copy contract, while
 * `.krl`, `.kide/knowledge/**`, `.notation`, and other canonical project files
 * are preserved as raw bytes in `sidecars`.
 */
export function importProjectArchive(bytes: Uint8Array): ArchiveImportOutcome {
  const empty: ArchiveImportOutcome = {
    ok: false,
    problems: [],
    sources: {},
    sidecars: {},
    fileCount: 0,
    sidecarCount: 0,
    format: "zip",
  };

  if (bytes.byteLength > MAX_ARCHIVE_BYTES) {
    return {
      ...empty,
      problems: ["Archive exceeds the 10 MiB compressed upload limit."],
    };
  }

  if (!isZipArchiveBytes(bytes)) {
    return {
      ...empty,
      problems: ["This file is not a valid KIDE ZIP archive — ZIP header not found."],
    };
  }

  let expandedHeaderBytes = 0;
  let fileCount = 0;
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(bytes, {
      filter(file) {
        if (file.name.endsWith("/")) return false;
        fileCount += 1;
        if (fileCount > MAX_ARCHIVE_FILES) {
          throw new Error("Archive contains too many files.");
        }
        if (file.originalSize > MAX_ARCHIVE_FILE_BYTES) {
          throw new Error(`Archive file is too large: ${file.name}`);
        }
        expandedHeaderBytes += file.originalSize;
        if (expandedHeaderBytes > MAX_ARCHIVE_EXPANDED_BYTES) {
          throw new Error("Archive expands beyond the 20 MiB workspace limit.");
        }
        return true;
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const actionable =
      message.includes("too many files") ||
      message.includes("too large") ||
      message.includes("20 MiB")
        ? message
        : "This file is not a valid KIDE ZIP archive — it could not be decompressed.";
    return { ...empty, problems: [actionable] };
  }

  const rawEntries = Object.entries(unpacked);
  if (rawEntries.length === 0) {
    return { ...empty, problems: ["The archive contains no project files."] };
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const seenPaths = new Set<string>();
  const sources: Record<string, string> = {};
  const sidecars: ProjectSidecars = {};
  let actualExpandedBytes = 0;

  try {
    for (const [rawPath, value] of rawEntries) {
      const path = normalizeArchivePath(rawPath);
      const identity = path.toLowerCase();
      if (seenPaths.has(identity)) {
        throw new Error(`Archive contains duplicate path "${path}".`);
      }
      seenPaths.add(identity);

      if (value.byteLength > MAX_ARCHIVE_FILE_BYTES) {
        throw new Error(`Archive file is too large: ${path}`);
      }
      actualExpandedBytes += value.byteLength;
      if (actualExpandedBytes > MAX_ARCHIVE_EXPANDED_BYTES) {
        throw new Error("Archive expands beyond the 20 MiB workspace limit.");
      }

      if (dslKindForPath(path) !== null) {
        try {
          sources[path] = decoder.decode(value);
        } catch {
          throw new Error(`Model file "${path}" is not valid UTF-8 text.`);
        }
      } else {
        sidecars[path] = new Uint8Array(value);
      }
    }

    const validatedSources = validateWorkingCopySources(sources);
    const validatedSidecars = validateProjectSidecars(sidecars, validatedSources);
    return {
      ok: true,
      problems: [],
      sources: validatedSources,
      sidecars: validatedSidecars,
      fileCount: Object.keys(validatedSources).length,
      sidecarCount: Object.keys(validatedSidecars).length,
      format: "zip",
    };
  } catch (error) {
    return {
      ...empty,
      problems: [error instanceof Error ? error.message : "Invalid KIDE project archive."],
    };
  }
}
