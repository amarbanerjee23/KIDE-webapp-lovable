import { describe, expect, it } from "vitest";
import {
  dslKindForPath,
  linkWorkspace,
  parseActivity,
  parseCapability,
  parseDml,
  parseDsl,
  parseKrl,
  parseMnc,
  parseOperation,
  type Diagnostic,
} from "./index";
import { MONACO_LANGUAGE_ID } from "./monaco-languages";

/**
 * Conformance corpus taken verbatim from the KIDE repository
 * (`qualification/golden/languages/valid`).
 */
const GOLDEN = {
  dml: `Package Golden
DataModel Payload {
  primitives { int value }
}
`,
  op: `Operation Inspect() {
}
`,
  mncspec: `Model Golden
InterfaceDescription Device {
  commands {
    Start[]
  }
  events {
    Publish Ready[]
  }
}
`,
  cap: `Capability Observe compatible component interface Device {
  providesControlCapabilities {
    fireable commands : Start
    receivable events : Ready
  }
}
`,
  activity: `ActivityDiagram GoldenWorkflow
has activities {
  Activity ObserveStep {
    requireCapability : Observe { Start, Ready }
    nextActivity : ObserveStep
  }
}
`,
  krl: `knowledge GoldenKrl {
  namespace kide = "https://kide.dev/ontology/v1#";

  fact kide:Camera kide:providesCapability iri "urn:kide:capability:Observe";

  query FindObserve(capability: iri) {
    match ?device kide:providesCapability ?capability;
    select ?device;
  }

  template JavaBinding(name: string, resource: iri) for java
    body "public final class \${name} { public static final String RESOURCE = \\"\${resource}\\"; }";

  target ObserveBinding type java {
    template JavaBinding;
    output "generated/ObserveBinding.java";
    bind name: string = string "ObserveBinding";
    bind resource: iri = query FindObserve(iri "urn:kide:capability:Observe").device;
  }
}
`,
};

const errors = (diagnostics: Diagnostic[]) =>
  diagnostics.filter((d) => d.severity === "error");

describe("file kind detection", () => {
  it("maps each KIDE extension to its language", () => {
    expect(dslKindForPath("Ecre.dml")).toBe("dml");
    expect(dslKindForPath("Ecre.mncspec")).toBe("mncspec");
    expect(dslKindForPath("Loading.cap")).toBe("cap");
    expect(dslKindForPath("MissionPlanning.activity")).toBe("activity");
    expect(dslKindForPath("Tools.op")).toBe("op");
    expect(dslKindForPath("golden.krl")).toBe("krl");
    expect(dslKindForPath("RULES.KRL")).toBe("krl");
    expect(dslKindForPath("notes.txt")).toBeNull();
    expect(MONACO_LANGUAGE_ID.krl).toBe("kide-krl");
  });
});

describe("golden models parse without errors", () => {
  it("parses the data model", () => {
    const result = parseDml(GOLDEN.dml);
    expect(errors(result.diagnostics)).toEqual([]);
    expect(result.ast?.name).toBe("Golden");
    expect(result.ast?.dataModels).toHaveLength(1);
    expect(result.ast?.dataModels[0]?.primitives[0]).toMatchObject({
      node: "SimpleType",
      type: "int",
      name: "value",
    });
  });

  it("parses the operation model", () => {
    const result = parseOperation(GOLDEN.op);
    expect(errors(result.diagnostics)).toEqual([]);
    expect(result.ast?.operations[0]?.name).toBe("Inspect");
  });

  it("parses the MNC model", () => {
    const result = parseMnc(GOLDEN.mncspec);
    expect(errors(result.diagnostics)).toEqual([]);
    const iface = result.ast?.interfaces[0];
    expect(iface?.name).toBe("Device");
    expect(iface?.commands.map((c) => c.name)).toEqual(["Start"]);
    expect(iface?.events[0]).toMatchObject({ name: "Ready", publish: true });
  });

  it("parses the capability model", () => {
    const result = parseCapability(GOLDEN.cap);
    expect(errors(result.diagnostics)).toEqual([]);
    const capability = result.ast?.capabilities[0];
    expect(capability?.name).toBe("Observe");
    expect(capability?.componentInterface).toEqual(["Device"]);
    expect(capability?.providesControlCapabilities?.commands).toEqual(["Start"]);
    expect(capability?.providesControlCapabilities?.events).toEqual(["Ready"]);
  });

  it("parses the activity model", () => {
    const result = parseActivity(GOLDEN.activity);
    expect(errors(result.diagnostics)).toEqual([]);
    const diagram = result.ast?.diagrams[0];
    expect(diagram?.name).toBe("GoldenWorkflow");
    expect(diagram?.activities[0]).toMatchObject({
      name: "ObserveStep",
      bindCapability: "Observe",
      nextActivity: "ObserveStep",
    });
    expect(diagram?.activities[0]?.useControlCapabilities).toEqual(["Start", "Ready"]);
  });

  it("parses the golden KRL model with zero diagnostics", () => {
    const result = parseDsl("krl", GOLDEN.krl);
    expect(errors(result.diagnostics)).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.ast?.node).toBe("KnowledgeModel");
    if (result.ast?.node !== "KnowledgeModel") return;
    expect(result.ast.name).toBe("GoldenKrl");
    expect(result.ast.namespaces).toHaveLength(1);
    expect(result.ast.facts).toHaveLength(1);
    expect(result.ast.queries).toHaveLength(1);
    expect(result.ast.templates).toHaveLength(1);
    expect(result.ast.targets).toHaveLength(1);
    expect(result.ast.targets[0]).toMatchObject({
      name: "ObserveBinding",
      targetType: "java",
      template: "JavaBinding",
      outputPath: "generated/ObserveBinding.java",
    });
    expect(result.ast.targets[0]?.bindings).toHaveLength(2);
  });

  it("parses KRL queries with where conditions and all value types", () => {
    const result = parseKrl(`knowledge RichKrl {
  namespace kide = "urn:kide:test";
  fact kide:Motor kide:maxSpeed integer 120;
  fact kide:Motor kide:gain decimal -1.5;
  fact kide:Motor kide:enabled boolean true;
  fact kide:Motor kide:label string "Primary";

  query FilterMotors(minSpeed: integer) {
    match ?motor kide:maxSpeed ?speed, ?motor kide:enabled literal "true";
    where ?speed >= integer 10, ?speed != integer 0, ?speed < decimal 500.5;
    select ?motor, ?speed;
  }
}
`);
    expect(result.diagnostics).toEqual([]);
    expect(result.ast?.facts).toHaveLength(4);
    expect(result.ast?.queries[0]?.conditions).toHaveLength(3);
    expect(result.ast?.queries[0]?.conditions.map((c) => c.operator)).toEqual([">=", "!=", "<"]);
  });
});

describe("workspace linking", () => {
  it("resolves references across all six golden models", () => {
    const workspace = linkWorkspace([
      { path: "golden.dml", kind: "dml", source: GOLDEN.dml },
      { path: "golden.op", kind: "op", source: GOLDEN.op },
      { path: "golden.mncspec", kind: "mncspec", source: GOLDEN.mncspec },
      { path: "golden.cap", kind: "cap", source: GOLDEN.cap },
      { path: "golden.activity", kind: "activity", source: GOLDEN.activity },
      { path: "golden.krl", kind: "krl", source: GOLDEN.krl },
    ]);
    expect(workspace.errorCount).toBe(0);
  });

  it("reports a capability bound to an unknown interface item", () => {
    const workspace = linkWorkspace([
      { path: "golden.mncspec", kind: "mncspec", source: GOLDEN.mncspec },
      {
        path: "broken.cap",
        kind: "cap",
        source: `Capability Observe compatible component interface Device {
  providesControlCapabilities {
    fireable commands : Stop
  }
}
`,
      },
    ]);
    const messages = workspace.files.flatMap((f) => f.diagnostics.map((d) => d.code));
    expect(messages).toContain("link.unknown-command");
  });

  it("reports an activity bound to an unknown capability", () => {
    const workspace = linkWorkspace([
      { path: "golden.cap", kind: "cap", source: GOLDEN.cap },
      { path: "golden.mncspec", kind: "mncspec", source: GOLDEN.mncspec },
      {
        path: "broken.activity",
        kind: "activity",
        source: `ActivityDiagram W
has activities {
  Activity Step { requireCapability : Missing nextActivity : Step }
}
`,
      },
    ]);
    const codes = workspace.files.flatMap((f) => f.diagnostics.map((d) => d.code));
    expect(codes).toContain("link.unknown-capability");
  });
});

describe("invalid models are rejected", () => {
  it("rejects the golden invalid fixtures for every language", () => {
    expect(errors(parseDml("!!!").diagnostics).length).toBeGreaterThan(0);
    expect(errors(parseOperation("!!!").diagnostics).length).toBeGreaterThan(0);
    expect(errors(parseMnc("!!!").diagnostics).length).toBeGreaterThan(0);
    expect(errors(parseCapability("!!!").diagnostics).length).toBeGreaterThan(0);
    expect(errors(parseActivity("!!!").diagnostics).length).toBeGreaterThan(0);
    expect(errors(parseKrl("!!!").diagnostics).length).toBeGreaterThan(0);
  });

  it("catches KRL missing semicolons, unknown templates, unknown queries, and duplicates", () => {
    const missingSemi = parseDsl(
      "krl",
      `knowledge MissingSemi {
  namespace kide = "https://kide.dev/ontology/v1#"
}
`,
    );
    expect(errors(missingSemi.diagnostics).length).toBeGreaterThan(0);

    const unresolved = parseDsl(
      "krl",
      `knowledge BrokenRefs {
  namespace kide = "https://kide.dev/ontology/v1#";
  namespace kide = "https://kide.dev/ontology/v2#";

  query Find(x: string, x: integer) {
    match ?a kide:p ?x;
    select ?a;
  }

  template T(p: string, p: string) for java body "class A {}";

  target Out type java {
    template MissingTemplate;
    output "generated/Out.java";
    bind a: string = string "one";
    bind a: string = query MissingQuery().result;
  }
}
`,
    );
    const codes = unresolved.diagnostics.map((d) => d.code);
    expect(codes).toContain("krl.duplicate-namespace");
    expect(codes).toContain("krl.duplicate-parameter");
    expect(codes).toContain("krl.unknown-template");
    expect(codes).toContain("krl.duplicate-binding");
    expect(codes).toContain("krl.unknown-query");
  });

  it("rejects the golden invalid KRL fixture (invalid namespace, unsafe output, target mismatch)", () => {
    const invalidGolden = parseDsl(
      "krl",
      `knowledge BrokenKrl {
  namespace bad = "ftp://not-allowed";

  template JsonBody(name: string) for json
    body "{\\"name\\":\\"\${name}\\"}";

  target Escape type java {
    template JsonBody;
    output "../Escape.java";
    bind name: string = string "Escape";
  }
}
`,
    );
    const codes = invalidGolden.diagnostics.map((d) => d.code);
    expect(codes).toContain("krl.invalid-namespace");
    expect(codes).toContain("krl.unsafe-output");
    expect(codes).toContain("krl.template-target-mismatch");
  });

  it("rejects an activity that never states what performs it", () => {
    const result = parseActivity(`ActivityDiagram W
has activities {
  Activity Step { nextActivity : Step }
}
`);
    expect(result.diagnostics.some((d) => d.code === "activity.missing-performer")).toBe(true);
  });

  it("rejects a duplicate data model name", () => {
    const result = parseDml(`DataModel A { primitives { int x } }
DataModel A { primitives { int y } }
`);
    expect(result.diagnostics.some((d) => d.code === "dml.duplicate-data-model")).toBe(true);
  });

  it("rejects duplicate interface item names", () => {
    const result = parseMnc(`Model M
InterfaceDescription I {
  commands { Go[] Go[] }
}
`);
    expect(result.diagnostics.some((d) => d.code === "mnc.duplicate-interface-item")).toBe(true);
  });

  it("rejects a contradictory parameter check", () => {
    const result = parseMnc(`Model M
InterfaceDescription I {
  commands { Go[ int speed ] }
}
ControlNode N implements interface I {
  CommandResponseBlock {
    Command Go {
      Validate { parameters speed [ Min Value = 10 Max Value = 5 ] }
    }
  }
}
`);
    expect(
      result.diagnostics.some((d) => d.code === "mnc.contradictory-parameter-check"),
    ).toBe(true);
  });

  it("flags an unreachable activity", () => {
    const result = parseActivity(`ActivityDiagram W
has activities {
  Activity A { requireCapability : "Move" nextActivity : A },
  Activity B { requireCapability : "Stop" nextActivity : B }
}
`);
    expect(result.diagnostics.some((d) => d.code === "activity.unreachable-activity")).toBe(true);
  });
});

describe("determinism", () => {
  it("produces identical results for repeated parses", () => {
    for (const [kind, source] of Object.entries(GOLDEN)) {
      const a = JSON.stringify(
        linkWorkspace([{ path: `a.${kind}`, kind: kind as never, source }]),
        (_key, value) => (value instanceof Set ? [...value].sort() : value),
      );
      const b = JSON.stringify(
        linkWorkspace([{ path: `a.${kind}`, kind: kind as never, source }]),
        (_key, value) => (value instanceof Set ? [...value].sort() : value),
      );
      expect(a).toEqual(b);
    }
  });
});

describe("reference workspace", () => {
  it("links the bundled five-language example with no errors", async () => {
    const { SAMPLE_WORKSPACE } = await import("./samples");
    const workspace = linkWorkspace(SAMPLE_WORKSPACE);
    const problems = workspace.files.flatMap((file) =>
      file.diagnostics.map((d) => `${file.path}:${d.line} ${d.code} ${d.message}`),
    );
    expect(problems).toEqual([]);
  });
});
