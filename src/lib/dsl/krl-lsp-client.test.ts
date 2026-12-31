import { describe, expect, it } from "vitest";
import {
  buildGatewayEndpoint,
  extractHoverMarkdown,
  fromWorkspaceUri,
  KrlLspClient,
  mapLspDiagnosticsToKide,
  resolveKrlLspConfig,
  toWorkspaceUri,
  type KrlLspSocketLike,
} from "./krl-lsp-client";

class MockLspSocket implements KrlLspSocketLike {
  readyState = 0;
  protocol = "kide.lsp.v1";
  readonly sent: Array<{ id?: number; method?: string; params?: unknown }> = [];
  closed = false;
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as { id?: number; method?: string; params?: unknown });
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.emit("close", {});
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", {});
  }

  receive(payload: Record<string, unknown>): void {
    this.emit("message", { data: JSON.stringify(payload) });
  }

  fail(): void {
    this.readyState = 3;
    this.emit("error", {});
  }

  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

describe("KRL WebSocket LSP client adapter", () => {
  it("normalizes workspace URIs and gateway WebSocket endpoints", () => {
    expect(toWorkspaceUri("knowledge/golden.krl")).toBe("kide-workspace:/knowledge/golden.krl");
    expect(toWorkspaceUri("/golden.krl")).toBe("kide-workspace:/golden.krl");
    expect(fromWorkspaceUri("kide-workspace:/knowledge/golden.krl")).toBe("knowledge/golden.krl");
    expect(fromWorkspaceUri("kide-workspace:///golden.krl")).toBe("golden.krl");
    expect(fromWorkspaceUri("golden.krl")).toBe("golden.krl");

    expect(buildGatewayEndpoint("https://kide.example", "ws-1")).toBe(
      "wss://kide.example/lsp?workspaceId=ws-1",
    );
    expect(buildGatewayEndpoint("http://localhost:8085/lsp", "demo")).toBe(
      "ws://localhost:8085/lsp?workspaceId=demo",
    );
  });

  it("maps 0-based LSP diagnostics to 1-based KIDE diagnostics and extracts hover markdown", () => {
    const source = "model Demo\n  bad syntax\n";
    const diagnostics = mapLspDiagnosticsToKide(
      [
        {
          range: { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } },
          severity: 1,
          code: "syntax",
          message: "mismatched input 'bad'",
        },
        {
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
          severity: 2,
          message: "deprecation warning",
        },
        {
          range: { start: { line: 0, character: 6 }, end: { line: 0, character: 10 } },
          severity: 3,
          message: "info note",
        },
      ],
      source,
    );

    expect(diagnostics).toEqual([
      {
        severity: "error",
        message: "mismatched input 'bad'",
        code: "krl.lsp.syntax",
        line: 2,
        column: 3,
        offset: 13,
        length: 3,
      },
      {
        severity: "warning",
        message: "deprecation warning",
        code: "krl.lsp.diagnostic",
        line: 1,
        column: 1,
        offset: 0,
        length: 5,
      },
      {
        severity: "info",
        message: "info note",
        code: "krl.lsp.diagnostic",
        line: 1,
        column: 7,
        offset: 6,
        length: 4,
      },
    ]);

    expect(extractHoverMarkdown(null)).toBeNull();
    expect(extractHoverMarkdown({ contents: "plain hover" })).toBe("plain hover");
    expect(extractHoverMarkdown({ contents: { kind: "markdown", value: "**KRL**" } })).toBe(
      "**KRL**",
    );
    expect(
      extractHoverMarkdown({
        contents: ["header", { language: "krl", value: "query q" }],
      }),
    ).toBe("header\n\nquery q");
  });

  it("reports unconfigured degraded status when gatewayUrl is absent", async () => {
    const config = resolveKrlLspConfig({ gatewayUrl: "" });
    const client = new KrlLspClient(config);

    expect(client.status.status).toBe("unconfigured");
    expect(client.status.message).toContain("VITE_KIDE_LSP_WS_URL");
    expect(await client.connect()).toBe(false);
    expect(await client.requestCompletions("golden.krl", 1, 1)).toEqual([]);
    expect(await client.requestHover("golden.krl", 1, 1)).toBeNull();
  });

  it("completes initialize handshake, syncs .krl documents, receives live diagnostics, completion, and hover", async () => {
    let createdUrl = "";
    let createdProtocols: string[] = [];
    let activeSocket: MockLspSocket | null = null;

    const client = new KrlLspClient({
      gatewayUrl: "https://kide.example",
      accessToken: "secret-token",
      workspaceId: "proj-42",
      requestTimeoutMs: 2_000,
      createSocket: (url, protocols) => {
        createdUrl = url;
        createdProtocols = protocols;
        activeSocket = new MockLspSocket();
        queueMicrotask(() => {
          activeSocket!.open();
          queueMicrotask(() => {
            const initReq = activeSocket!.sent.find((msg) => msg.method === "initialize");
            if (initReq && typeof initReq.id === "number") {
              activeSocket!.receive({
                jsonrpc: "2.0",
                id: initReq.id,
                result: { capabilities: { hoverProvider: true } },
              });
            }
          });
        });
        return activeSocket;
      },
    });

    const statuses: string[] = [];
    client.onStatusChange((snapshot) => statuses.push(snapshot.status));

    const receivedDiagnostics: Array<{ path: string; count: number; messages: string[] }> = [];
    client.onDiagnostics((path, diags) => {
      receivedDiagnostics.push({
        path,
        count: diags.length,
        messages: diags.map((d) => d.message),
      });
    });

    // Queue document before connect to verify re-sync on initialize.
    client.syncDocument("golden.krl", "model Golden\n  bad\n");

    const connected = await client.connect();
    expect(connected).toBe(true);
    expect(client.isConnected).toBe(true);
    expect(createdUrl).toBe("wss://kide.example/lsp?workspaceId=proj-42");
    expect(createdProtocols[0]).toBe("kide.lsp.v1");
    expect(createdProtocols[1]).toMatch(/^kide\.bearer\./);
    expect(statuses).toContain("connecting");
    expect(statuses).toContain("connected");

    // Verify initialize, initialized, and didOpen were sent.
    const methods = activeSocket!.sent.map((m) => m.method);
    expect(methods).toContain("initialize");
    expect(methods).toContain("initialized");
    expect(methods).toContain("textDocument/didOpen");

    // Server publishes syntax error diagnostic.
    activeSocket!.receive({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: {
        uri: "kide-workspace:/golden.krl",
        diagnostics: [
          {
            range: { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } },
            severity: 1,
            code: "xtext.syntax",
            message: "extraneous input 'bad'",
          },
        ],
      },
    });
    expect(receivedDiagnostics).toEqual([
      { path: "golden.krl", count: 1, messages: ["extraneous input 'bad'"] },
    ]);

    // User fixes syntax -> didChange sent, server clears diagnostics.
    client.syncDocument("golden.krl", "model Golden\n");
    expect(activeSocket!.sent.some((m) => m.method === "textDocument/didChange")).toBe(true);
    activeSocket!.receive({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: {
        uri: "kide-workspace:/golden.krl",
        diagnostics: [],
      },
    });
    expect(receivedDiagnostics[1]).toEqual({ path: "golden.krl", count: 0, messages: [] });

    // Request completion.
    const completionPromise = client.requestCompletions("golden.krl", 1, 6);
    const completionReq = activeSocket!.sent.find((m) => m.method === "textDocument/completion");
    expect(completionReq).toBeDefined();
    activeSocket!.receive({
      jsonrpc: "2.0",
      id: completionReq!.id as number,
      result: {
        items: [{ label: "query", detail: "KRL query block", insertText: "query " }],
      },
    });
    expect(await completionPromise).toEqual([
      { label: "query", detail: "KRL query block", insertText: "query " },
    ]);

    // Request hover.
    const hoverPromise = client.requestHover("golden.krl", 1, 2);
    const hoverReq = activeSocket!.sent.find((m) => m.method === "textDocument/hover");
    expect(hoverReq).toBeDefined();
    activeSocket!.receive({
      jsonrpc: "2.0",
      id: hoverReq!.id as number,
      result: { contents: { kind: "markdown", value: "`model` declaration" } },
    });
    expect(await hoverPromise).toBe("`model` declaration");

    // Close document & dispose.
    client.closeDocument("golden.krl");
    expect(activeSocket!.sent.some((m) => m.method === "textDocument/didClose")).toBe(true);
    client.dispose();
    expect(activeSocket!.closed).toBe(true);
  });

  it("transitions to offline/degraded status when socket fails to connect", async () => {
    const client = new KrlLspClient({
      gatewayUrl: "wss://unreachable.invalid/lsp",
      requestTimeoutMs: 500,
      createSocket: () => {
        const socket = new MockLspSocket();
        queueMicrotask(() => socket.fail());
        return socket;
      },
    });

    const connected = await client.connect();
    expect(connected).toBe(false);
    expect(client.status.status).toBe("offline");
    expect(client.status.message).toContain("readable and exportable");
  });
});
