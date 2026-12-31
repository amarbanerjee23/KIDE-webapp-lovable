import {
  parseKrl,
  type KnowledgeModelNode,
  type KrlBindingNode,
  type KrlConditionNode,
  type KrlFactNode,
  type KrlNamespaceNode,
  type KrlParameterNode,
  type KrlQueryNode,
  type KrlTargetNode,
  type KrlTemplateNode,
  type KrlTermNode,
  type KrlValueNode,
  type KrlValueType,
} from "@/lib/dsl";
import { sha256 } from "./sha256";

export class KrlGenerationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KrlGenerationError";
  }
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isAbsoluteIri(value: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

const STRICT_INTEGER_RE = /^[+-]?\d+$/;
const STRICT_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

interface ParsedDecimal {
  negative: boolean;
  digits: bigint;
  scale: number;
}

function parseDecimal(raw: string): ParsedDecimal | null {
  const trimmed = raw.trim();
  if (!STRICT_DECIMAL_RE.test(trimmed)) return null;

  let negative = false;
  let body = trimmed;
  if (body.startsWith("-")) {
    negative = true;
    body = body.slice(1);
  } else if (body.startsWith("+")) {
    body = body.slice(1);
  }

  let exponent = 0;
  const expIdx = body.search(/[eE]/);
  if (expIdx >= 0) {
    exponent = Number.parseInt(body.slice(expIdx + 1), 10);
    if (!Number.isSafeInteger(exponent)) return null;
    body = body.slice(0, expIdx);
  }

  const dotIdx = body.indexOf(".");
  let digitsStr: string;
  let scale: number;
  if (dotIdx >= 0) {
    const intPart = body.slice(0, dotIdx);
    const fracPart = body.slice(dotIdx + 1);
    digitsStr = intPart + fracPart;
    scale = fracPart.length - exponent;
  } else {
    digitsStr = body;
    scale = -exponent;
  }

  const digits = BigInt(digitsStr || "0");
  if (digits === 0n) {
    return { negative: false, digits: 0n, scale: 0 };
  }
  return { negative, digits, scale };
}

function normalizeDecimal(raw: string): string {
  const parsed = parseDecimal(raw);
  if (!parsed) throw new KrlGenerationError(`invalid decimal value '${raw}'`);
  if (parsed.digits === 0n) return "0";

  let digits = parsed.digits;
  let scale = parsed.scale;

  if (scale < 0) {
    digits *= 10n ** BigInt(-scale);
    scale = 0;
  }
  while (scale > 0 && digits % 10n === 0n) {
    digits /= 10n;
    scale -= 1;
  }

  const sign = parsed.negative ? "-" : "";
  if (scale === 0) return `${sign}${digits.toString()}`;

  const rawDigits = digits.toString().padStart(scale + 1, "0");
  const intPart = rawDigits.slice(0, rawDigits.length - scale);
  const fracPart = rawDigits.slice(rawDigits.length - scale);
  return `${sign}${intPart}.${fracPart}`;
}

function compareDecimals(aRaw: string, bRaw: string): number | null {
  const a = parseDecimal(aRaw);
  const b = parseDecimal(bRaw);
  if (!a || !b) return null;

  const maxScale = Math.max(a.scale, b.scale);
  const aScaled =
    (a.negative ? -1n : 1n) *
    (a.scale < maxScale ? a.digits * 10n ** BigInt(maxScale - a.scale) : a.digits);
  const bScaled =
    (b.negative ? -1n : 1n) *
    (b.scale < maxScale ? b.digits * 10n ** BigInt(maxScale - b.scale) : b.digits);

  if (aScaled < bScaled) return -1;
  if (aScaled > bScaled) return 1;
  return 0;
}

function parseStrictInteger(raw: string): string {
  const trimmed = raw.trim();
  if (!STRICT_INTEGER_RE.test(trimmed)) {
    throw new KrlGenerationError(`invalid integer value '${raw}'`);
  }
  const value = BigInt(trimmed);
  const MIN_LONG = -(2n ** 63n);
  const MAX_LONG = 2n ** 63n - 1n;
  if (value < MIN_LONG || value > MAX_LONG) {
    throw new KrlGenerationError(`integer value out of 64-bit range: '${raw}'`);
  }
  return value.toString();
}

export class SemanticValue {
  readonly value: string;
  readonly iri: boolean;
  readonly kind: KrlValueType;

  constructor(value: string, iri: boolean, kind: KrlValueType) {
    const trimmed = value.trim();
    if (trimmed.length === 0 && kind !== "string") {
      throw new KrlGenerationError("non-string semantic value cannot be empty");
    }
    if (iri !== (kind === "iri")) {
      throw new KrlGenerationError("IRI flag and kind disagree");
    }
    if (kind === "integer") {
      parseStrictInteger(trimmed);
    } else if (kind === "decimal") {
      if (!parseDecimal(trimmed)) {
        throw new KrlGenerationError(`invalid decimal semantic value '${trimmed}'`);
      }
    } else if (kind === "boolean") {
      if (trimmed !== "true" && trimmed !== "false") {
        throw new KrlGenerationError("boolean value must be true or false");
      }
    }
    this.value = trimmed;
    this.iri = iri;
    this.kind = kind;
  }

  static literal(value: string): SemanticValue {
    return new SemanticValue(value, false, "string");
  }

  static iri(value: string): SemanticValue {
    return new SemanticValue(value, true, "iri");
  }

  rendered(): string {
    return this.value;
  }
}

export interface KnowledgeTerm {
  readonly value: string;
  readonly literal: boolean;
}

export function knowledgeIri(value: string): KnowledgeTerm {
  const trimmed = value.trim();
  if (!trimmed) throw new KrlGenerationError("knowledge term is required");
  if (!trimmed.startsWith("_:") && !isAbsoluteIri(trimmed)) {
    throw new KrlGenerationError("knowledge IRI must be absolute");
  }
  return { value: trimmed, literal: false };
}

export function knowledgeLiteral(value: string): KnowledgeTerm {
  const trimmed = value.trim();
  if (!trimmed) throw new KrlGenerationError("knowledge term is required");
  return { value: trimmed, literal: true };
}

export interface KnowledgeTriple {
  readonly subject: string;
  readonly predicate: string;
  readonly object: KnowledgeTerm;
}

export interface KnowledgeDataset {
  readonly triples: readonly KnowledgeTriple[];
}

export const EMPTY_KNOWLEDGE_DATASET: KnowledgeDataset = { triples: [] };

function compareTriples(a: KnowledgeTriple, b: KnowledgeTriple): number {
  let c = compareCodeUnits(a.subject, b.subject);
  if (c !== 0) return c;
  c = compareCodeUnits(a.predicate, b.predicate);
  if (c !== 0) return c;
  if (a.object.literal !== b.object.literal) return a.object.literal ? 1 : -1;
  return compareCodeUnits(a.object.value, b.object.value);
}

function tripleKey(t: KnowledgeTriple): string {
  return `${t.subject}\0${t.predicate}\0${t.object.literal ? "L" : "I"}\0${t.object.value}`;
}

export class KrlNamespaceResolver {
  private readonly prefixes = new Map<string, string>();

  constructor(model: KnowledgeModelNode) {
    const namespaces = model.declarations
      .filter((d): d is KrlNamespaceNode => d.node === "Namespace")
      .slice()
      .sort((a, b) => compareCodeUnits(a.name, b.name));

    for (const namespace of namespaces) {
      if (this.prefixes.has(namespace.name)) {
        throw new KrlGenerationError(`duplicate KRL namespace prefix ${namespace.name}`);
      }
      this.prefixes.set(namespace.name, namespace.uri);
    }
  }

  resolve(qualified: string): string {
    if (!qualified || qualified.trim().length === 0) {
      throw new KrlGenerationError("KRL qualified name is required");
    }
    const colon = qualified.indexOf(":");
    if (colon < 1 || colon + 1 >= qualified.length) {
      throw new KrlGenerationError(
        `knowledge resource must use a declared namespace prefix: ${qualified}`,
      );
    }
    const prefix = qualified.slice(0, colon);
    const local = qualified.slice(colon + 1);
    const base = this.prefixes.get(prefix);
    if (base === undefined) {
      throw new KrlGenerationError(`unknown KRL namespace prefix ${prefix}`);
    }
    const resolved = KrlNamespaceResolver.join(base, local);
    if (!isAbsoluteIri(resolved)) {
      throw new KrlGenerationError("resolved KRL resource is not an absolute IRI");
    }
    return resolved;
  }

  private static join(base: string, local: string): string {
    if (base.endsWith("#") || base.endsWith("/") || base.endsWith(":")) {
      return `${base}${local}`;
    }
    return `${base}#${local}`;
  }
}

export const KrlValues = {
  direct(value: KrlValueNode | null | undefined): SemanticValue {
    if (!value) throw new KrlGenerationError("KRL value is required");
    switch (value.kind) {
      case "string":
        return new SemanticValue(value.stringValue, false, "string");
      case "integer":
        return new SemanticValue(parseStrictInteger(value.raw), false, "integer");
      case "decimal":
        return new SemanticValue(normalizeDecimal(value.raw), false, "decimal");
      case "boolean":
        return new SemanticValue(value.booleanValue ? "true" : "false", false, "boolean");
      case "iri":
        return SemanticValue.iri(value.iriValue);
    }
  },

  fromKnowledge(term: KnowledgeTerm): SemanticValue {
    return term.literal ? SemanticValue.literal(term.value) : SemanticValue.iri(term.value);
  },

  toKnowledge(value: KrlValueNode): KnowledgeTerm {
    const semantic = KrlValues.direct(value);
    return semantic.iri ? knowledgeIri(semantic.value) : knowledgeLiteral(semantic.value);
  },

  requireType(value: SemanticValue, type: KrlValueType, field: string): SemanticValue {
    if (type === "iri") {
      if (!value.iri) throw new KrlGenerationError(`${field} must resolve to an IRI`);
      return new SemanticValue(value.value, true, "iri");
    }
    if (value.iri) {
      throw new KrlGenerationError(`${field} must resolve to a literal ${type}`);
    }
    switch (type) {
      case "string":
        return new SemanticValue(value.value, false, "string");
      case "integer":
        try {
          return new SemanticValue(parseStrictInteger(value.value), false, "integer");
        } catch {
          throw new KrlGenerationError(`${field} does not match declared type integer`);
        }
      case "decimal":
        try {
          return new SemanticValue(normalizeDecimal(value.value), false, "decimal");
        } catch {
          throw new KrlGenerationError(`${field} does not match declared type decimal`);
        }
      case "boolean":
        if (value.value !== "true" && value.value !== "false") {
          throw new KrlGenerationError("boolean literal must be true or false");
        }
        return new SemanticValue(value.value, false, "boolean");
    }
  },

  directMatches(value: KrlValueNode, type: KrlValueType): boolean {
    return KrlValues.direct(value).kind === type;
  },
};

export class KrlQueryEngine {
  static readonly MAX_PATTERNS = 64;
  static readonly MAX_RESULTS = 10_000;

  execute(
    model: KnowledgeModelNode,
    query: KrlQueryNode,
    args: readonly KrlValueNode[],
    knowledge: KnowledgeDataset = EMPTY_KNOWLEDGE_DATASET,
  ): Array<Record<string, SemanticValue>> {
    if (query.patterns.length === 0 || query.patterns.length > KrlQueryEngine.MAX_PATTERNS) {
      throw new KrlGenerationError(
        `KRL query must contain 1..${KrlQueryEngine.MAX_PATTERNS} patterns`,
      );
    }
    if (args.length !== query.parameters.length) {
      throw new KrlGenerationError("KRL query argument count does not match parameters");
    }

    const namespaces = new KrlNamespaceResolver(model);
    const collected: KnowledgeTriple[] = [...knowledge.triples];
    for (const declaration of model.declarations) {
      if (declaration.node !== "Fact") continue;
      const fact: KrlFactNode = declaration;
      collected.push({
        subject: namespaces.resolve(fact.subject),
        predicate: namespaces.resolve(fact.predicate),
        object: KrlValues.toKnowledge(fact.object),
      });
    }

    const deduped = new Map<string, KnowledgeTriple>();
    for (const triple of collected) {
      deduped.set(tripleKey(triple), triple);
    }
    const triples = Array.from(deduped.values()).sort(compareTriples);

    const initial: Record<string, SemanticValue> = {};
    for (let i = 0; i < query.parameters.length; i += 1) {
      const parameter = query.parameters[i]!;
      initial[parameter.name] = KrlValues.requireType(
        KrlValues.direct(args[i]),
        parameter.type,
        `query parameter ${parameter.name}`,
      );
    }

    let rows: Array<Record<string, SemanticValue>> = [initial];
    for (const pattern of query.patterns) {
      const next: Array<Record<string, SemanticValue>> = [];
      for (const row of rows) {
        for (const triple of triples) {
          const candidate: Record<string, SemanticValue> = { ...row };
          if (
            KrlQueryEngine.match(
              pattern.subject,
              SemanticValue.iri(triple.subject),
              candidate,
              namespaces,
              false,
            ) &&
            KrlQueryEngine.match(
              pattern.predicate,
              SemanticValue.iri(triple.predicate),
              candidate,
              namespaces,
              false,
            ) &&
            KrlQueryEngine.match(
              pattern.object,
              KrlValues.fromKnowledge(triple.object),
              candidate,
              namespaces,
              true,
            )
          ) {
            next.push(candidate);
            if (next.length > KrlQueryEngine.MAX_RESULTS) {
              throw new KrlGenerationError(
                `KRL query exceeds ${KrlQueryEngine.MAX_RESULTS} intermediate results`,
              );
            }
          }
        }
      }
      rows = next;
      if (rows.length === 0) break;
    }

    const filtered = rows
      .filter((row) => query.conditions.every((cond) => KrlQueryEngine.test(cond, row)))
      .map((row) => KrlQueryEngine.selected(query, row));

    const uniqueRows = new Map<string, Record<string, SemanticValue>>();
    for (const row of filtered) {
      const key = KrlQueryEngine.canonical(row);
      if (!uniqueRows.has(key)) {
        uniqueRows.set(key, row);
      }
    }

    return Array.from(uniqueRows.entries())
      .sort(([a], [b]) => compareCodeUnits(a, b))
      .slice(0, KrlQueryEngine.MAX_RESULTS)
      .map(([, row]) => row);
  }

  private static match(
    term: KrlTermNode,
    actual: SemanticValue,
    row: Record<string, SemanticValue>,
    namespaces: KrlNamespaceResolver,
    objectPosition: boolean,
  ): boolean {
    switch (term.kind) {
      case "variable": {
        const existing = row[term.variable];
        if (!existing) {
          row[term.variable] = actual;
          return true;
        }
        return KrlQueryEngine.same(existing, actual);
      }
      case "iri":
        return KrlQueryEngine.same(SemanticValue.iri(term.iri), actual);
      case "literal":
        if (!objectPosition) return false;
        return KrlQueryEngine.same(SemanticValue.literal(term.literal), actual);
      case "name":
        return KrlQueryEngine.same(SemanticValue.iri(namespaces.resolve(term.name)), actual);
    }
  }

  private static test(condition: KrlConditionNode, row: Record<string, SemanticValue>): boolean {
    const left = row[condition.left.name];
    if (!left) return false;
    const right = KrlValues.direct(condition.right);
    if (condition.operator === "==") return KrlQueryEngine.same(left, right);
    if (condition.operator === "!=") return !KrlQueryEngine.same(left, right);
    if (left.iri || right.iri) return false;

    const comparison = compareDecimals(left.value, right.value);
    if (comparison === null) return false;
    switch (condition.operator) {
      case "<":
        return comparison < 0;
      case "<=":
        return comparison <= 0;
      case ">":
        return comparison > 0;
      case ">=":
        return comparison >= 0;
    }
  }

  private static selected(
    query: KrlQueryNode,
    row: Record<string, SemanticValue>,
  ): Record<string, SemanticValue> {
    const out: Record<string, SemanticValue> = {};
    for (const variable of query.selections) {
      const value = row[variable.name];
      if (!value) {
        throw new KrlGenerationError(`KRL query selects unbound variable ?${variable.name}`);
      }
      out[variable.name] = value;
    }
    return out;
  }

  private static same(a: SemanticValue, b: SemanticValue): boolean {
    return a.iri === b.iri && a.value === b.value;
  }

  private static canonical(row: Record<string, SemanticValue>): string {
    return Object.keys(row)
      .sort(compareCodeUnits)
      .map((key) => {
        const term = row[key]!;
        return `${key}=${term.iri ? "I" : "L"}:${term.value}\n`;
      })
      .join("");
  }
}

export class KrlTemplateRenderer {
  static readonly MAX_TEMPLATE_CHARS = 512 * 1024;
  private static readonly PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_.-]*)\}/g;

  render(template: string | null | undefined, values: Record<string, SemanticValue>): string {
    if (template === null || template === undefined) {
      throw new KrlGenerationError("template body is required");
    }
    if (template.length > KrlTemplateRenderer.MAX_TEMPLATE_CHARS) {
      throw new KrlGenerationError("template exceeds 512 KiB");
    }

    const rendered = template.replace(KrlTemplateRenderer.PLACEHOLDER, (_match, name: string) => {
      const value = values[name];
      if (!value) {
        throw new KrlGenerationError(`unresolved template placeholder ${name}`);
      }
      return value.rendered();
    });

    if (rendered.includes("${")) {
      throw new KrlGenerationError("malformed or unsupported template placeholder");
    }
    return rendered;
  }
}

export function requireSafeGenerationPath(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 512 ||
    trimmed.includes("\0") ||
    trimmed.includes("\\") ||
    trimmed.startsWith("/") ||
    /^[A-Za-z]:/.test(trimmed)
  ) {
    throw new KrlGenerationError("generated path must be a portable relative path");
  }
  if (
    trimmed === ".kide" ||
    trimmed.startsWith(".kide/") ||
    trimmed.includes("/./") ||
    trimmed.endsWith("/..")
  ) {
    throw new KrlGenerationError("generated path escapes the generation sandbox");
  }

  const stack: string[] = [];
  for (const segment of trimmed.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (stack.length === 0) {
        throw new KrlGenerationError("generated path escapes the generation sandbox");
      }
      stack.pop();
    } else {
      stack.push(segment);
    }
  }
  if (stack.length === 0 || stack[0] === ".kide") {
    throw new KrlGenerationError("generated path escapes the generation sandbox");
  }
  return stack.join("/");
}

export interface KrlGeneratedArtifact {
  path: string;
  mediaType: string;
  content: string;
  bytes: number;
  sha256: string;
  targetId: string;
  targetVersion: string;
  targetName: string;
  templateName: string;
}

export interface KrlGenerationTarget {
  readonly id: string;
  readonly version: string;
  generate(
    targetName: string,
    templateName: string,
    outputPath: string,
    renderedContent: string,
  ): KrlGeneratedArtifact;
}

const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;

export class JavaGenerationTarget implements KrlGenerationTarget {
  static readonly VERSION = "1";
  readonly id = "java";
  readonly version = JavaGenerationTarget.VERSION;

  generate(
    targetName: string,
    templateName: string,
    outputPath: string,
    renderedContent: string,
  ): KrlGeneratedArtifact {
    const safe = requireSafeGenerationPath(outputPath);
    if (!safe.endsWith(".java")) {
      throw new KrlGenerationError("java target output must end with .java");
    }
    if (renderedContent.includes("\0")) {
      throw new KrlGenerationError("generated Java source contains a NUL byte");
    }
    const bytes = new TextEncoder().encode(renderedContent).length;
    if (bytes > MAX_ARTIFACT_BYTES) {
      throw new KrlGenerationError("generated artifact exceeds 2 MiB");
    }
    return {
      path: safe,
      mediaType: "text/x-java-source",
      content: renderedContent,
      bytes,
      sha256: sha256(renderedContent),
      targetId: this.id,
      targetVersion: this.version,
      targetName,
      templateName,
    };
  }
}

export class KrlGenerationTargetRegistry {
  private readonly targets = new Map<string, KrlGenerationTarget>();

  constructor(targets: readonly KrlGenerationTarget[]) {
    for (const target of targets) {
      if (this.targets.has(target.id)) {
        throw new KrlGenerationError(`duplicate generation target ${target.id}`);
      }
      this.targets.set(target.id, target);
    }
  }

  static defaults(): KrlGenerationTargetRegistry {
    return new KrlGenerationTargetRegistry([new JavaGenerationTarget()]);
  }

  require(id: string): KrlGenerationTarget {
    const target = this.targets.get(id);
    if (!target) {
      throw new KrlGenerationError(`unsupported generation target: ${id}`);
    }
    return target;
  }

  versions(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const id of Array.from(this.targets.keys()).sort(compareCodeUnits)) {
      out[id] = this.targets.get(id)!.version;
    }
    return out;
  }
}

export interface KrlGenerationOptions {
  knowledge?: KnowledgeDataset;
  reservedValues?: Record<string, SemanticValue>;
}

export interface KrlGenerationOutput {
  modelName: string;
  targetVersions: Record<string, string>;
  artifacts: KrlGeneratedArtifact[];
  bundleFingerprint: string;
}

export class KrlGenerationService {
  static readonly MAX_TARGETS = 1_000;

  private readonly targets: KrlGenerationTargetRegistry;
  private readonly queries = new KrlQueryEngine();
  private readonly renderer = new KrlTemplateRenderer();

  constructor(targets: KrlGenerationTargetRegistry = KrlGenerationTargetRegistry.defaults()) {
    this.targets = targets;
  }

  generate(model: KnowledgeModelNode, options: KrlGenerationOptions = {}): KrlGenerationOutput {
    const knowledge = options.knowledge ?? EMPTY_KNOWLEDGE_DATASET;
    const reservedValues = options.reservedValues ?? {};

    const templates = new Map<string, KrlTemplateNode>();
    const queries = new Map<string, KrlQueryNode>();
    const declarations: KrlTargetNode[] = [];

    for (const decl of model.declarations) {
      if (decl.node === "Template") {
        templates.set(decl.name, decl);
        templates.set(`${model.name}:${decl.name}`, decl);
      } else if (decl.node === "Query") {
        queries.set(decl.name, decl);
        queries.set(`${model.name}:${decl.name}`, decl);
      } else if (decl.node === "Target") {
        declarations.push(decl);
      }
    }

    declarations.sort(
      (a, b) => compareCodeUnits(a.outputPath, b.outputPath) || compareCodeUnits(a.name, b.name),
    );

    if (declarations.length > KrlGenerationService.MAX_TARGETS) {
      throw new KrlGenerationError(
        `KRL model exceeds ${KrlGenerationService.MAX_TARGETS} generation targets`,
      );
    }

    const artifacts: KrlGeneratedArtifact[] = [];
    const seenPaths = new Set<string>();

    for (const declaration of declarations) {
      const template = templates.get(declaration.template);
      if (!template) {
        throw new KrlGenerationError(
          `generation target ${declaration.name} has no resolved template`,
        );
      }
      if (template.targetType !== declaration.targetType) {
        throw new KrlGenerationError(
          `generation target type does not match template for ${declaration.name}`,
        );
      }

      const parameters = KrlGenerationService.parameters(template);
      const bindings = KrlGenerationService.bindings(declaration);

      if (
        parameters.size !== bindings.size ||
        !Array.from(parameters.keys()).every((key) => bindings.has(key))
      ) {
        throw new KrlGenerationError(
          `target ${declaration.name} must bind every template parameter exactly once`,
        );
      }

      const values: Record<string, SemanticValue> = { ...reservedValues };
      for (const [paramName, parameter] of parameters.entries()) {
        const binding = bindings.get(paramName)!;
        if (binding.type !== parameter.type) {
          throw new KrlGenerationError(
            `binding type does not match template parameter ${parameter.name}`,
          );
        }
        values[parameter.name] = this.resolveBinding(model, knowledge, queries, binding, parameter);
      }

      const rendered = this.renderer.render(template.body, values);
      const target = this.targets.require(declaration.targetType);
      const artifact = target.generate(
        declaration.name,
        template.name,
        declaration.outputPath,
        rendered,
      );

      if (seenPaths.has(artifact.path)) {
        throw new KrlGenerationError(`duplicate generated output path ${artifact.path}`);
      }
      seenPaths.add(artifact.path);
      artifacts.push(artifact);
    }

    artifacts.sort((a, b) => compareCodeUnits(a.path, b.path));
    const targetVersions = this.targets.versions();

    const fingerprintMaterial = [
      "kide-krl-codegen-v1",
      model.name,
      ...Object.entries(targetVersions).map(([id, version]) => `target|${id}|${version}`),
      ...artifacts.map(
        (a) =>
          `artifact|${a.path}|${a.sha256}|${a.targetId}|${a.targetVersion}|${a.targetName}|${a.templateName}`,
      ),
    ].join("\n");

    return {
      modelName: model.name,
      targetVersions,
      artifacts,
      bundleFingerprint: sha256(fingerprintMaterial),
    };
  }

  private resolveBinding(
    model: KnowledgeModelNode,
    knowledge: KnowledgeDataset,
    queries: Map<string, KrlQueryNode>,
    binding: KrlBindingNode,
    parameter: KrlParameterNode,
  ): SemanticValue {
    if (binding.literal) {
      if (!KrlValues.directMatches(binding.literal, parameter.type)) {
        throw new KrlGenerationError(`literal binding type does not match ${parameter.name}`);
      }
      return KrlValues.requireType(
        KrlValues.direct(binding.literal),
        parameter.type,
        `binding ${parameter.name}`,
      );
    }

    const queryRef = binding.query;
    if (!queryRef) {
      throw new KrlGenerationError(`binding ${parameter.name} has no resolved value`);
    }
    const query = queries.get(queryRef.query);
    if (!query) {
      throw new KrlGenerationError(`binding ${parameter.name} has no resolved value`);
    }

    const rows = this.queries.execute(model, query, queryRef.arguments, knowledge);
    if (rows.length !== 1) {
      throw new KrlGenerationError(
        `query binding ${parameter.name} must resolve to exactly one row; got ${rows.length}`,
      );
    }
    const value = rows[0]![queryRef.variable];
    if (!value) {
      throw new KrlGenerationError(
        `query binding selects an unknown variable ?${queryRef.variable}`,
      );
    }
    return KrlValues.requireType(value, parameter.type, `query binding ${parameter.name}`);
  }

  private static parameters(template: KrlTemplateNode): Map<string, KrlParameterNode> {
    const result = new Map<string, KrlParameterNode>();
    for (const parameter of template.parameters) {
      if (result.has(parameter.name)) {
        throw new KrlGenerationError(`duplicate template parameter ${parameter.name}`);
      }
      result.set(parameter.name, parameter);
    }
    return result;
  }

  private static bindings(target: KrlTargetNode): Map<string, KrlBindingNode> {
    const result = new Map<string, KrlBindingNode>();
    for (const binding of target.bindings) {
      if (result.has(binding.name)) {
        throw new KrlGenerationError(`duplicate target binding ${binding.name}`);
      }
      result.set(binding.name, binding);
    }
    return result;
  }
}

export interface KrlCodegenBundle {
  modelName: string;
  bundleFingerprint: string;
  targetVersions: Record<string, string>;
  artifacts: KrlGeneratedArtifact[];
  validation: {
    ready: boolean;
    errors: string[];
    warnings: string[];
  };
}

export function generateKrlCode(
  sourceOrModel: string | KnowledgeModelNode,
  options: KrlGenerationOptions & { registry?: KrlGenerationTargetRegistry } = {},
): KrlCodegenBundle {
  let model: KnowledgeModelNode | null;
  if (typeof sourceOrModel === "string") {
    const parsed = parseKrl(sourceOrModel);
    const parseErrors = parsed.diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => `${d.code}: ${d.message}`);
    if (!parsed.ast || parseErrors.length > 0) {
      return {
        modelName: parsed.ast?.name ?? "",
        bundleFingerprint: "",
        targetVersions: {},
        artifacts: [],
        validation: { ready: false, errors: parseErrors, warnings: [] },
      };
    }
    model = parsed.ast;
  } else {
    model = sourceOrModel;
  }

  try {
    const service = new KrlGenerationService(
      options.registry ?? KrlGenerationTargetRegistry.defaults(),
    );
    const output = service.generate(model, options);
    return {
      modelName: output.modelName,
      bundleFingerprint: output.bundleFingerprint,
      targetVersions: output.targetVersions,
      artifacts: output.artifacts,
      validation: { ready: true, errors: [], warnings: [] },
    };
  } catch (error) {
    return {
      modelName: model.name,
      bundleFingerprint: "",
      targetVersions: {},
      artifacts: [],
      validation: {
        ready: false,
        errors: [error instanceof Error ? error.message : String(error)],
        warnings: [],
      },
    };
  }
}
