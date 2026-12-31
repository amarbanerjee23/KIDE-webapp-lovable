/**
 * WebSocket LSP client adapter for `.krl` models backed by KIDE's headless
 * Xtext language server (`KideLanguageServerApplication` via
 * `SecureLspWebSocketGateway`).
 *
 * When the KIDE backend is unconfigured or unreachable, this adapter degrades
 * gracefully so `.krl` files remain readable, editable, and exportable in the
 * browser without crashing.
 */
import type { Diagnostic, Severity } from "./ast";

export type KrlLspConnectionStatus =
  "unconfigured" | "connecting" | "connected" | "degraded" | "offline";

export interface KrlLspStatusSnapshot {
  status: KrlLspConnectionStatus;
  message: string;
}

export interface KrlLspPosition {
  line: number;
  character: number;
}

export interface KrlLspRange {
  start: KrlLspPosition;
  end: KrlLspPosition;
}

export interface KrlLspDiagnostic {
  range: KrlLspRange;
  severity?: number;
  code?: string | number;
  source?: string;
  message: string;
}

export interface KrlLspCompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string | { kind?: string; value: string };
  insertText?: string;
  sortText?: string;
}

export interface KrlLspHover {
  contents:
    | string
    | { kind?: string; value: string }
    | Array<string | { language?: string; value: string }>;
  range?: KrlLspRange;
}

export interface KrlLspSocketLike {
  readonly readyState: number;
  readonly protocol?: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
}

export interface KrlLspClientConfig {
  /** Base WebSocket URL or HTTP(S) origin of the KIDE LSP gateway, e.g. wss://kide.example/lsp or https://kide.example */
  gatewayUrl?: string;
  /** Bearer access token forwarded via the `kide.bearer.<base64url>` WebSocket subprotocol. */
  accessToken?: string;
  /** Workspace ID query parameter expected by `SecureLspWebSocketGateway`. */
  workspaceId?: string;
  /** Optional request timeout in milliseconds (default: 8000). */
  requestTimeoutMs?: number;
  /** Optional WebSocket factory for deterministic testing. */
  createSocket?: (url: string, protocols: string[]) => KrlLspSocketLike;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface OpenDocumentState {
  uri: string;
  version: number;
  text: string;
}

const WS_OPEN = 1;
const DEFAULT_TIMEOUT_MS = 8_000;

function readEnv(key: string): string {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  return (env?.[key] ?? "").trim();
}

export function resolveKrlLspConfig(
  overrides: Partial<KrlLspClientConfig> = {},
): KrlLspClientConfig {
  const gatewayUrl = overrides.gatewayUrl ?? readEnv("VITE_KIDE_LSP_WS_URL");
  const accessToken = overrides.accessToken ?? readEnv("VITE_KIDE_BACKEND_TOKEN");
  const workspaceId =
    overrides.workspaceId ?? (readEnv("VITE_KIDE_WORKSPACE_ID") || "kide-default");
  const config: KrlLspClientConfig = {
    workspaceId,
    requestTimeoutMs: overrides.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS,
  };
  if (gatewayUrl) config.gatewayUrl = gatewayUrl;
  if (accessToken) config.accessToken = accessToken;
  if (overrides.createSocket) config.createSocket = overrides.createSocket;
  return config;
}

export function toWorkspaceUri(path: string): string {
  const normalized = path.replace(/^\/+/, "");
  return `kide-workspace:/${normalized}`;
}

export function fromWorkspaceUri(uri: string): string {
  if (uri.startsWith("kide-workspace:///")) return uri.slice("kide-workspace:///".length);
  if (uri.startsWith("kide-workspace:/")) return uri.slice("kide-workspace:/".length);
  return uri;
}

function toBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function buildGatewayEndpoint(gatewayUrl: string, workspaceId: string): string {
  const parsed = new URL(gatewayUrl);
  if (parsed.protocol === "http:") parsed.protocol = "ws:";
  if (parsed.protocol === "https:") parsed.protocol = "wss:";
  if (!parsed.pathname || parsed.pathname === "/") {
    parsed.pathname = "/lsp";
  }
  parsed.searchParams.set("workspaceId", workspaceId);
  return parsed.toString();
}

function lineOffsets(text: string): number[] {
  const offsets = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) offsets.push(i + 1);
  }
  return offsets;
}

function offsetAt(offsets: number[], textLength: number, position: KrlLspPosition): number {
  const lineIndex = Math.max(0, Math.min(position.line, offsets.length - 1));
  const base = offsets[lineIndex] ?? 0;
  return Math.max(0, Math.min(textLength, base + Math.max(0, position.character)));
}

function mapLspSeverity(severity?: number): Severity {
  if (severity === 2) return "warning";
  if (severity === 3 || severity === 4) return "info";
  return "error";
}

/** Converts LSP `Diagnostic[]` (0-based) into KIDE `Diagnostic[]` (1-based line/column + offset/length). */
export function mapLspDiagnosticsToKide(
  lspDiagnostics: readonly KrlLspDiagnostic[],
  sourceText: string,
): Diagnostic[] {
  const offsets = lineOffsets(sourceText);
  return lspDiagnostics.map((entry) => {
    const startOffset = offsetAt(offsets, sourceText.length, entry.range.start);
    const endOffset = offsetAt(offsets, sourceText.length, entry.range.end);
    return {
      severity: mapLspSeverity(entry.severity),
      message: entry.message,
      code: entry.code !== undefined ? `krl.lsp.${String(entry.code)}` : "krl.lsp.diagnostic",
      line: entry.range.start.line + 1,
      column: entry.range.start.character + 1,
      offset: startOffset,
      length: Math.max(1, endOffset - startOffset),
    };
  });
}

export function extractHoverMarkdown(hover: KrlLspHover | null): string | null {
  if (!hover) return null;
  const { contents } = hover;
  if (typeof contents === "string") return contents || null;
  if (Array.isArray(contents)) {
    const parts = contents
      .map((item) => (typeof item === "string" ? item : item.value))
      .filter(Boolean);
    return parts.length > 0 ? parts.join("\n\n") : null;
  }
  return contents.value || null;
}

export class KrlLspClient {
  private readonly config: KrlLspClientConfig;
  private socket: KrlLspSocketLike | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly documents = new Map<string, OpenDocumentState>();
  private readonly diagnosticsListeners = new Set<
    (path: string, diagnostics: Diagnostic[]) => void
  >();
  private readonly statusListeners = new Set<(snapshot: KrlLspStatusSnapshot) => void>();
  private statusSnapshot: KrlLspStatusSnapshot;
  private connectPromise: Promise<boolean> | null = null;

  constructor(config: KrlLspClientConfig = resolveKrlLspConfig()) {
    this.config = config;
    this.statusSnapshot = config.gatewayUrl
      ? {
          status: "offline",
          message: "KIDE Xtext LSP service is not connected yet.",
        }
      : {
          status: "unconfigured",
          message:
            "KIDE Xtext LSP service is not configured (set VITE_KIDE_LSP_WS_URL). .krl files remain readable, editable with syntax highlighting, and exportable.",
        };
  }

  get status(): KrlLspStatusSnapshot {
    return this.statusSnapshot;
  }

  get isConnected(): boolean {
    return this.statusSnapshot.status === "connected" && this.socket?.readyState === WS_OPEN;
  }

  onDiagnostics(listener: (path: string, diagnostics: Diagnostic[]) => void): () => void {
    this.diagnosticsListeners.add(listener);
    return () => this.diagnosticsListeners.delete(listener);
  }

  onStatusChange(listener: (snapshot: KrlLspStatusSnapshot) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.statusSnapshot);
    return () => this.statusListeners.delete(listener);
  }

  private setStatus(status: KrlLspConnectionStatus, message: string): void {
    this.statusSnapshot = { status, message };
    for (const listener of this.statusListeners) {
      listener(this.statusSnapshot);
    }
  }

  async connect(): Promise<boolean> {
    if (this.isConnected) return true;
    if (!this.config.gatewayUrl) {
      this.setStatus(
        "unconfigured",
        "KIDE Xtext LSP service is not configured (set VITE_KIDE_LSP_WS_URL). .krl files remain readable, editable with syntax highlighting, and exportable.",
      );
      return false;
    }
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = this.openAndInitialize().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async openAndInitialize(): Promise<boolean> {
    this.setStatus("connecting", "Connecting to KIDE Xtext language server…");
    let endpoint: string;
    try {
      endpoint = buildGatewayEndpoint(
        this.config.gatewayUrl!,
        this.config.workspaceId || "kide-default",
      );
    } catch {
      this.setStatus(
        "degraded",
        "KIDE Xtext LSP URL is invalid. .krl files remain readable and exportable offline.",
      );
      return false;
    }

    const protocols = ["kide.lsp.v1"];
    if (this.config.accessToken) {
      protocols.push(`kide.bearer.${toBase64Url(this.config.accessToken)}`);
    }

    let socket: KrlLspSocketLike;
    try {
      socket = this.config.createSocket
        ? this.config.createSocket(endpoint, protocols)
        : (new WebSocket(endpoint, protocols) as unknown as KrlLspSocketLike);
    } catch {
      this.setStatus(
        "offline",
        "KIDE Xtext LSP service is unreachable. .krl files remain readable and exportable in degraded mode.",
      );
      return false;
    }

    this.socket = socket;
    const timeoutMs = this.config.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;

    const opened = await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      socket.addEventListener("open", () => finish(true));
      socket.addEventListener("error", () => finish(false));
      socket.addEventListener("close", () => finish(false));
    });

    if (!opened || this.socket !== socket || socket.readyState !== WS_OPEN) {
      this.setStatus(
        "offline",
        "KIDE Xtext LSP service is unreachable. Live KRL validation is unavailable, but .krl files remain readable and exportable.",
      );
      return false;
    }

    socket.addEventListener("message", (event) => {
      const data = (event as { data?: unknown })?.data;
      if (typeof data === "string") this.handleMessage(data);
    });
    socket.addEventListener("close", () => {
      if (this.socket !== socket) return;
      this.rejectPending(new Error("KIDE Xtext LSP connection closed."));
      this.setStatus(
        "offline",
        "Disconnected from KIDE Xtext LSP service. .krl files remain readable and exportable in degraded mode.",
      );
    });
    socket.addEventListener("error", () => {
      if (this.socket !== socket) return;
      this.rejectPending(new Error("KIDE Xtext LSP connection failed."));
      this.setStatus(
        "degraded",
        "KIDE Xtext LSP service encountered a transport error. .krl files remain readable and exportable.",
      );
    });

    try {
      await this.sendRequest("initialize", {
        processId: null,
        clientInfo: { name: "KIDE Webapp", version: "1.0.0" },
        rootUri: "kide-workspace:/",
        workspaceFolders: [{ uri: "kide-workspace:/", name: "KIDE Workspace" }],
        capabilities: {
          textDocument: {
            synchronization: { didSave: true },
            completion: { completionItem: { snippetSupport: false } },
            hover: { contentFormat: ["markdown", "plaintext"] },
            publishDiagnostics: {},
          },
        },
      });
      this.sendNotification("initialized", {});
      this.setStatus("connected", "Connected to KIDE Xtext language server (kide-krl).");
      // Re-sync any documents already opened before connect finished.
      for (const doc of this.documents.values()) {
        this.sendNotification("textDocument/didOpen", {
          textDocument: {
            uri: doc.uri,
            languageId: "kide-krl",
            version: doc.version,
            text: doc.text,
          },
        });
      }
      return true;
    } catch {
      this.setStatus(
        "degraded",
        "KIDE Xtext LSP handshake failed. .krl files remain readable and exportable in degraded mode.",
      );
      return false;
    }
  }

  syncDocument(path: string, text: string): void {
    const uri = toWorkspaceUri(path);
    const existing = this.documents.get(path);
    if (!existing) {
      const state: OpenDocumentState = { uri, version: 1, text };
      this.documents.set(path, state);
      if (this.isConnected) {
        this.sendNotification("textDocument/didOpen", {
          textDocument: {
            uri,
            languageId: "kide-krl",
            version: state.version,
            text,
          },
        });
      }
      return;
    }

    if (existing.text === text) return;
    existing.version += 1;
    existing.text = text;
    if (this.isConnected) {
      this.sendNotification("textDocument/didChange", {
        textDocument: { uri, version: existing.version },
        contentChanges: [{ text }],
      });
    }
  }

  closeDocument(path: string): void {
    const existing = this.documents.get(path);
    if (!existing) return;
    this.documents.delete(path);
    if (this.isConnected) {
      this.sendNotification("textDocument/didClose", {
        textDocument: { uri: existing.uri },
      });
    }
  }

  async requestCompletions(
    path: string,
    lineNumber: number,
    column: number,
  ): Promise<KrlLspCompletionItem[]> {
    if (!this.isConnected) return [];
    try {
      const result = await this.sendRequest<
        KrlLspCompletionItem[] | { items?: KrlLspCompletionItem[] } | null
      >("textDocument/completion", {
        textDocument: { uri: toWorkspaceUri(path) },
        position: { line: Math.max(0, lineNumber - 1), character: Math.max(0, column - 1) },
      });
      if (!result) return [];
      return Array.isArray(result) ? result : (result.items ?? []);
    } catch {
      return [];
    }
  }

  async requestHover(path: string, lineNumber: number, column: number): Promise<string | null> {
    if (!this.isConnected) return null;
    try {
      const result = await this.sendRequest<KrlLspHover | null>("textDocument/hover", {
        textDocument: { uri: toWorkspaceUri(path) },
        position: { line: Math.max(0, lineNumber - 1), character: Math.max(0, column - 1) },
      });
      return extractHoverMarkdown(result);
    } catch {
      return null;
    }
  }

  dispose(): void {
    this.rejectPending(new Error("KIDE Xtext LSP client disposed."));
    const current = this.socket;
    this.socket = null;
    this.documents.clear();
    if (current && current.readyState === WS_OPEN) {
      try {
        current.close(1000, "client disposed");
      } catch {
        // Ignore close errors during cleanup.
      }
    }
  }

  private sendRequest<T>(method: string, params: unknown): Promise<T> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WS_OPEN) {
      return Promise.reject(new Error("LSP socket is not open."));
    }
    const id = this.nextId++;
    const timeoutMs = this.config.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request '${method}' timed out.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  private sendNotification(method: string, params: unknown): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== WS_OPEN) return;
    socket.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  private handleMessage(raw: string): void {
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      payload = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    const payloadId = payload["id"];
    if (typeof payloadId === "number" && this.pending.has(payloadId)) {
      const entry = this.pending.get(payloadId)!;
      this.pending.delete(payloadId);
      clearTimeout(entry.timer);
      const payloadError = payload["error"];
      if (payloadError && typeof payloadError === "object") {
        const message =
          typeof (payloadError as { message?: unknown }).message === "string"
            ? (payloadError as { message: string }).message
            : "LSP request failed.";
        entry.reject(new Error(message));
      } else {
        entry.resolve(payload["result"]);
      }
      return;
    }

    if (payload["method"] === "textDocument/publishDiagnostics" && payload["params"]) {
      const params = payload["params"] as {
        uri?: string;
        diagnostics?: KrlLspDiagnostic[];
      };
      if (typeof params.uri !== "string" || !Array.isArray(params.diagnostics)) return;
      const path = fromWorkspaceUri(params.uri);
      const docText = this.documents.get(path)?.text ?? "";
      const mapped = mapLspDiagnosticsToKide(params.diagnostics, docText);
      for (const listener of this.diagnosticsListeners) {
        listener(path, mapped);
      }
    }
  }

  private rejectPending(error: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(id);
    }
  }
}
