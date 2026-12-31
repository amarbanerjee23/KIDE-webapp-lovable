import { describe, expect, it } from "vitest";
import { parseKrl, type KnowledgeModelNode, type KrlQueryNode } from "@/lib/dsl";
import {
  generateKrlCode,
  KrlGenerationService,
  KrlNamespaceResolver,
  KrlQueryEngine,
  KrlTemplateRenderer,
  KrlValues,
  SemanticValue,
} from "./codegen";
import { sha256 } from "./sha256";

const GOLDEN_KRL = `knowledge GoldenKrl {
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
`;

function mustParse(source: string): KnowledgeModelNode {
  const result = parseKrl(source);
  const errs = result.diagnostics.filter((d) => d.severity === "error");
  if (!result.ast || errs.length > 0) {
    throw new Error(`Unexpected parse errors: ${errs.map((e) => e.message).join("; ")}`);
  }
  return result.ast;
}

describe("KRL execution engine and codegen", () => {
  it("generates byte-identical ObserveBinding.java for golden.krl", () => {
    const bundle = generateKrlCode(GOLDEN_KRL);
    expect(bundle.validation).toEqual({ ready: true, errors: [], warnings: [] });
    expect(bundle.modelName).toBe("GoldenKrl");
    expect(bundle.artifacts).toHaveLength(1);

    const artifact = bundle.artifacts[0]!;
    const expectedBody =
      'public final class ObserveBinding { public static final String RESOURCE = "https://kide.dev/ontology/v1#Camera"; }';
    expect(artifact.path).toBe("generated/ObserveBinding.java");
    expect(artifact.mediaType).toBe("text/x-java-source");
    expect(artifact.content).toBe(expectedBody);
    expect(artifact.bytes).toBe(new TextEncoder().encode(expectedBody).length);
    expect(artifact.sha256).toBe(sha256(expectedBody));
    expect(artifact.targetId).toBe("java");
    expect(artifact.targetVersion).toBe("1");
    expect(artifact.targetName).toBe("ObserveBinding");
    expect(artifact.templateName).toBe("JavaBinding");

    // Reproducible fingerprint across runs
    const second = generateKrlCode(GOLDEN_KRL);
    expect(second.bundleFingerprint).toBe(bundle.bundleFingerprint);
    expect(second.artifacts).toEqual(bundle.artifacts);
  });

  it("resolves namespaces with #, /, : and default # separators and rejects invalid prefixes", () => {
    const model = mustParse(`knowledge Ns {
  namespace hash = "https://kide.dev/v1#";
  namespace slash = "https://kide.dev/v1/";
  namespace urnns = "urn:kide:";
  namespace bare = "https://kide.dev/v1";
}`);
    const resolver = new KrlNamespaceResolver(model);
    expect(resolver.resolve("hash:Camera")).toBe("https://kide.dev/v1#Camera");
    expect(resolver.resolve("slash:Camera")).toBe("https://kide.dev/v1/Camera");
    expect(resolver.resolve("urnns:Camera")).toBe("urn:kide:Camera");
    expect(resolver.resolve("bare:Camera")).toBe("https://kide.dev/v1#Camera");
    expect(() => resolver.resolve("missing:Camera")).toThrow("unknown KRL namespace prefix");
    expect(() => resolver.resolve("NoPrefix")).toThrow("declared namespace prefix");
  });

  it("coerces and validates typed KRL values including decimal normalization", () => {
    expect(KrlValues.direct({ kind: "decimal", decimalValue: 3.14, raw: "3.1400" }).value).toBe(
      "3.14",
    );
    expect(KrlValues.direct({ kind: "decimal", decimalValue: 10, raw: "10.00" }).value).toBe("10");
    expect(KrlValues.direct({ kind: "integer", integerValue: -42, raw: "-42" }).value).toBe("-42");
    expect(KrlValues.direct({ kind: "boolean", booleanValue: false }).value).toBe("false");
    expect(KrlValues.directMatches({ kind: "string", stringValue: "hi" }, "string")).toBe(true);
    expect(KrlValues.directMatches({ kind: "string", stringValue: "hi" }, "integer")).toBe(false);

    expect(() => KrlValues.requireType(SemanticValue.literal("abc"), "integer", "count")).toThrow(
      "does not match declared type integer",
    );
    expect(() => KrlValues.requireType(SemanticValue.literal("not-an-iri"), "iri", "res")).toThrow(
      "must resolve to an IRI",
    );
    expect(() => KrlValues.requireType(SemanticValue.iri("urn:kide:x"), "string", "name")).toThrow(
      "must resolve to a literal string",
    );
  });

  it("evaluates multi-pattern queries, where conditions, and deterministic row sorting", () => {
    const model = mustParse(`knowledge QueryTest {
  namespace kide = "https://kide.dev/v1#";
  fact kide:B kide:score decimal 2.50;
  fact kide:A kide:score decimal 10.0;
  fact kide:C kide:score decimal 0.5;
  fact kide:A kide:enabled boolean true;
  fact kide:B kide:enabled boolean true;
  fact kide:C kide:enabled boolean false;

  query HighScores(minScore: decimal) {
    match ?item kide:score ?score, ?item kide:enabled literal "true";
    where ?score >= decimal 2.5, ?score < decimal 20.0, ?score != decimal 5.0;
    select ?item, ?score;
  }
}`);
    const query = model.declarations.find((d): d is KrlQueryNode => d.node === "Query")!;
    const engine = new KrlQueryEngine();
    const rows = engine.execute(model, query, [{ kind: "decimal", decimalValue: 2.5, raw: "2.5" }]);

    expect(rows).toHaveLength(2);
    // Deterministic canonical sort order: A before B
    expect(rows[0]!["item"]!.value).toBe("https://kide.dev/v1#A");
    expect(rows[0]!["score"]!.value).toBe("10");
    expect(rows[1]!["item"]!.value).toBe("https://kide.dev/v1#B");
    expect(rows[1]!["score"]!.value).toBe("2.5");
  });

  it("enforces KrlQueryEngine MAX_PATTERNS (64) and MAX_RESULTS (10_000) limits", () => {
    const model = mustParse(`knowledge Limits {
  namespace kide = "https://kide.dev/v1#";
  fact kide:A kide:p string "v";
}`);
    const engine = new KrlQueryEngine();
    const tooManyPatterns: KrlQueryNode = {
      node: "Query",
      name: "TooMany",
      line: 1,
      column: 1,
      offset: 0,
      length: 7,
      parameters: [],
      patterns: Array.from({ length: KrlQueryEngine.MAX_PATTERNS + 1 }, () => ({
        node: "Pattern" as const,
        subject: { kind: "variable" as const, variable: "s" },
        predicate: { kind: "variable" as const, variable: "p" },
        object: { kind: "variable" as const, variable: "o" },
      })),
      conditions: [],
      selections: [{ node: "VariableRef", name: "s", line: 1, column: 1, offset: 0, length: 1 }],
    };
    expect(() => engine.execute(model, tooManyPatterns, [])).toThrow("1..64 patterns");

    // 101 facts x 101 facts = 10,201 intermediate cartesian rows > MAX_RESULTS (10,000)
    const manyFacts = Array.from(
      { length: 101 },
      (_, i) => `  fact kide:S${i} kide:p string "v${i}";`,
    ).join("\n");
    const bigModel = mustParse(`knowledge Big {
  namespace kide = "https://kide.dev/v1#";
${manyFacts}
  query Cross() {
    match ?a kide:p ?va, ?b kide:p ?vb;
    select ?a;
  }
}`);
    const crossQuery = bigModel.declarations.find((d): d is KrlQueryNode => d.node === "Query")!;
    expect(() => engine.execute(bigModel, crossQuery, [])).toThrow("exceeds 10000");
  });

  it("enforces KrlTemplateRenderer limits and rejects unresolved or malformed placeholders", () => {
    const renderer = new KrlTemplateRenderer();
    expect(renderer.render("class ${name} {}", { name: SemanticValue.literal("Foo") })).toBe(
      "class Foo {}",
    );
    expect(() => renderer.render("class ${missing} {}", {})).toThrow(
      "unresolved template placeholder missing",
    );
    expect(() => renderer.render("class ${unclosed", {})).toThrow(
      "malformed or unsupported template placeholder",
    );
    expect(() =>
      renderer.render("x".repeat(KrlTemplateRenderer.MAX_TEMPLATE_CHARS + 1), {}),
    ).toThrow("exceeds 512 KiB");
  });

  it("rejects duplicate output paths, type mismatches, non-singleton query results, and >1000 targets", () => {
    const dupPath = generateKrlCode(`knowledge DupPath {
  template T(name: string) for java body "class \${name} {}";
  target A type java {
    template T;
    output "generated/Same.java";
    bind name: string = string "A";
  }
  target B type java {
    template T;
    output "generated/Same.java";
    bind name: string = string "B";
  }
}`);
    expect(dupPath.validation.ready).toBe(false);
    expect(dupPath.validation.errors.join(" ")).toContain("duplicate generated output path");

    const typeMismatch = generateKrlCode(`knowledge TypeMismatch {
  template T(count: integer) for java body "class C { int n = \${count}; }";
  target A type java {
    template T;
    output "generated/C.java";
    bind count: integer = string "not-int";
  }
}`);
    expect(typeMismatch.validation.ready).toBe(false);
    expect(typeMismatch.validation.errors.join(" ")).toContain(
      "literal binding type does not match",
    );

    const zeroRows = generateKrlCode(`knowledge ZeroRows {
  namespace kide = "https://kide.dev/v1#";
  query FindNone() {
    match ?x kide:missing ?y;
    select ?x;
  }
  template T(x: iri) for java body "// \${x}";
  target A type java {
    template T;
    output "generated/A.java";
    bind x: iri = query FindNone().x;
  }
}`);
    expect(zeroRows.validation.ready).toBe(false);
    expect(zeroRows.validation.errors.join(" ")).toContain("exactly one row; got 0");

    const multiRows = generateKrlCode(`knowledge MultiRows {
  namespace kide = "https://kide.dev/v1#";
  fact kide:A kide:p string "1";
  fact kide:B kide:p string "2";
  query FindAll() {
    match ?x kide:p ?y;
    select ?x;
  }
  template T(x: iri) for java body "// \${x}";
  target A type java {
    template T;
    output "generated/A.java";
    bind x: iri = query FindAll().x;
  }
}`);
    expect(multiRows.validation.ready).toBe(false);
    expect(multiRows.validation.errors.join(" ")).toContain("exactly one row; got 2");

    // MAX_TARGETS = 1_000
    const service = new KrlGenerationService();
    const tooManyTargets: KnowledgeModelNode = {
      node: "KnowledgeModel",
      name: "TooManyTargets",
      line: 1,
      column: 1,
      offset: 0,
      length: 14,
      declarations: [
        {
          node: "Template",
          name: "T",
          parameters: [],
          targetType: "java",
          body: "class T {}",
          line: 1,
          column: 1,
          offset: 0,
          length: 1,
        },
        ...Array.from({ length: KrlGenerationService.MAX_TARGETS + 1 }, (_, i) => ({
          node: "Target" as const,
          name: `Target${i}`,
          targetType: "java",
          template: "T",
          outputPath: `generated/T${i}.java`,
          bindings: [],
          line: 1,
          column: 1,
          offset: 0,
          length: 1,
        })),
      ],
    };
    expect(() => service.generate(tooManyTargets)).toThrow("exceeds 1000 generation targets");
  });
});
