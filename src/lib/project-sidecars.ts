/**
 * Validated browser-side store for KIDE project sidecars.
 *
 * Keeps non-5-DSL project files such as `.krl`, `.kide/knowledge/**`
 * (including `.kide/knowledge/traces.json`), and `.notation` sidecars
 * intact as raw bytes alongside the editable working copy so ZIP exports
 * remain byte-for-byte lossless.
 */
import { useSyncExternalStore } from "react";
import { dslKindForPath } from "@/lib/dsl";

export const MAX_ARCHIVE_BYTES = 10 * 1024 * 1024;
export const MAX_ARCHIVE_EXPANDED_BYTES = 20 * 1024 * 1024;
export const MAX_ARCHIVE_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_ARCHIVE_FILES = 1000;
export const MAX_ARCHIVE_PATH_LENGTH = 512;

export type ProjectSidecars = Record<string, Uint8Array>;

const EMPTY_SIDECARS: ProjectSidecars = Object.freeze({});
const DEFAULT_PROJECT_KEY = "__default__";

/**
 * Matches KIDE/web/src/archive.ts normalizeProjectPath exactly:
 * rejects empty, >512-char, NUL/backslash, absolute, drive-letter,
 * `.`/`..`/empty segments, and `.metadata/` workspace entries.
 */
export function normalizeArchivePath(raw: string): string {
  if (!raw || raw.length > MAX_ARCHIVE_PATH_LENGTH || raw.includes("\0") || raw.includes("\\")) {
    throw new Error("Archive contains an invalid project path.");
  }
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    throw new Error("Archive contains an absolute path.");
  }
  const parts = raw.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error("Archive contains a path traversal or empty path segment.");
  }
  if (parts[0] === ".metadata") {
    throw new Error("Eclipse workspace metadata must not be imported as project content.");
  }
  return parts.join("/");
}

export function isKnowledgeSidecarPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.startsWith(".kide/knowledge/") || lower === ".kide/knowledge";
}

export function isNotationSidecarPath(path: string): boolean {
  return path.toLowerCase().endsWith(".notation");
}

export function isKrlSidecarPath(path: string): boolean {
  return path.toLowerCase().endsWith(".krl");
}

export function validateProjectSidecars(
  value: unknown,
  existingSources: Record<string, string> = {},
): ProjectSidecars {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Project sidecars must be an object.");
  }

  const sourceEntries = Object.entries(existingSources);
  const sidecarEntries = Object.entries(value);
  if (sourceEntries.length + sidecarEntries.length > MAX_ARCHIVE_FILES) {
    throw new Error(`Archive contains too many files (maximum ${MAX_ARCHIVE_FILES}).`);
  }

  const seenPaths = new Set<string>();
  let totalBytes = 0;
  const encoder = new TextEncoder();

  for (const [sourcePath, sourceText] of sourceEntries) {
    seenPaths.add(sourcePath.toLowerCase());
    totalBytes += encoder.encode(sourceText).byteLength;
  }

  const validated: ProjectSidecars = {};
  for (const [rawPath, rawBytes] of sidecarEntries) {
    const path = normalizeArchivePath(rawPath);
    if (dslKindForPath(path) !== null) {
      throw new Error(`Editable model file "${path}" belongs in workspace sources, not sidecars.`);
    }
    if (!(rawBytes instanceof Uint8Array)) {
      throw new Error(`Sidecar file "${path}" must be binary bytes.`);
    }
    const identity = path.toLowerCase();
    if (seenPaths.has(identity)) {
      throw new Error(`Project contains duplicate path "${path}".`);
    }
    seenPaths.add(identity);

    if (rawBytes.byteLength > MAX_ARCHIVE_FILE_BYTES) {
      throw new Error(`Archive file is too large: ${path}`);
    }
    totalBytes += rawBytes.byteLength;
    if (totalBytes > MAX_ARCHIVE_EXPANDED_BYTES) {
      throw new Error("Archive expands beyond the 20 MiB workspace limit.");
    }

    // Defensive copy so external mutations cannot corrupt stored bytes.
    validated[path] = new Uint8Array(rawBytes);
  }

  return validated;
}

const sidecarsByProject = new Map<string, ProjectSidecars>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function keyFor(projectId: string | null | undefined): string {
  return projectId && projectId.length > 0 ? projectId : DEFAULT_PROJECT_KEY;
}

function cloneSidecars(sidecars: ProjectSidecars): ProjectSidecars {
  const copy: ProjectSidecars = {};
  for (const [path, bytes] of Object.entries(sidecars)) {
    copy[path] = new Uint8Array(bytes);
  }
  return copy;
}

export function getProjectSidecars(projectId?: string | null): ProjectSidecars {
  const stored = sidecarsByProject.get(keyFor(projectId));
  return stored ? cloneSidecars(stored) : {};
}

export function setProjectSidecars(
  projectId: string | null | undefined,
  nextSidecars: ProjectSidecars,
  existingSources: Record<string, string> = {},
): ProjectSidecars {
  const validated = validateProjectSidecars(nextSidecars, existingSources);
  const key = keyFor(projectId);
  if (Object.keys(validated).length === 0) {
    sidecarsByProject.delete(key);
  } else {
    sidecarsByProject.set(key, validated);
  }
  emit();
  return cloneSidecars(validated);
}

export function clearProjectSidecars(projectId?: string | null): void {
  const key = keyFor(projectId);
  if (sidecarsByProject.delete(key)) {
    emit();
  }
}

export function clearAllProjectSidecars(): void {
  if (sidecarsByProject.size > 0) {
    sidecarsByProject.clear();
    emit();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useProjectSidecars(projectId?: string | null): ProjectSidecars {
  const key = keyFor(projectId);
  return useSyncExternalStore(
    subscribe,
    () => sidecarsByProject.get(key) ?? EMPTY_SIDECARS,
    () => EMPTY_SIDECARS,
  );
}
