import { BaseParser, ParseError } from "./parser-base";
import type { Token } from "./lexer";
import {
  KRL_VALUE_TYPES,
  type KnowledgeModelNode,
  type KrlBindingNode,
  type KrlComparisonOperator,
  type KrlConditionNode,
  type KrlDeclarationNode,
  type KrlFactNode,
  type KrlNamespaceNode,
  type KrlParameterNode,
  type KrlPatternNode,
  type KrlQueryNode,
  type KrlQueryValueNode,
  type KrlTargetNode,
  type KrlTemplateNode,
  type KrlTerm,
  type KrlValue,
  type KrlValueType,
  type KrlVariableRefNode,
  type ParseResult,
  type SourceRange,
} from "./ast";

const DECLARATION_ANCHORS = ["namespace", "fact", "query", "template", "target"];

function simpleKrlName(name: string): string {
  const index = name.lastIndexOf(":");
  return index >= 0 ? name.slice(index + 1) : name;
}

function isSafeKrlOutputPath(raw: string): { ok: boolean; reason?: string } {
  if (raw.trim().length === 0 || raw.includes("\\")) {
    return { ok: false, reason: "Target output must be a non-empty portable relative path." };
  }
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    return { ok: false, reason: "Target output escapes the generation sandbox." };
  }

  const segments = raw.split("/");
  const normalized: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (normalized.length === 0) {
        return { ok: false, reason: "Target output escapes the generation sandbox." };
      }
      normalized.pop();
      continue;
    }
    normalized.push(segment);
  }

  if (raw === ".kide" || raw.startsWith(".kide/") || normalized[0] === ".kide") {
    return { ok: false, reason: "Target output escapes the generation sandbox." };
  }
  return { ok: true };
}

/**
 * Parser for `com.kide.krl.dsl.Krl` — the KIDE Knowledge Representation Language (`.krl`).
 *
 * Matches `KIDE/com.kide.krl.dsl/src/com/kide/krl/dsl/Krl.xtext` and
 * `KrlValidator.java`, plus static checks for duplicate parameters, duplicate
 * bindings, and unresolved template/query references.
 */
class KrlParser extends BaseParser {
  parse(): KnowledgeModelNode {
    this.expectKw("knowledge");
    const nameToken = this.expectId("knowledge model name");
    this.expectPunct("{");

    const declarations: KrlDeclarationNode[] = [];
    const namespaces: KrlNamespaceNode[] = [];
    const facts: KrlFactNode[] = [];
    const queries: KrlQueryNode[] = [];
    const templates: KrlTemplateNode[] = [];
    const targets: KrlTargetNode[] = [];

    while (!this.isPunct("}") && !this.atEnd) {
      try {
        if (this.isKw("namespace")) {
          const ns = this.namespaceDecl();
          declarations.push(ns);
          namespaces.push(ns);
        } else if (this.isKw("fact")) {
          const fact = this.factDecl();
          declarations.push(fact);
          facts.push(fact);
        } else if (this.isKw("query")) {
          const query = this.queryDecl();
          declarations.push(query);
          queries.push(query);
        } else if (this.isKw("template")) {
          const template = this.templateDecl();
          declarations.push(template);
          templates.push(template);
        } else if (this.isKw("target")) {
          const target = this.targetDecl();
          declarations.push(target);
          targets.push(target);
        } else {
          this.report(
            this.cur,
            `Expected 'namespace', 'fact', 'query', 'template', or 'target' but found '${this.cur.value}'.`,
            "krl.unexpected-declaration",
          );
          this.recoverToDeclaration();
        }
      } catch (error) {
        this.handle(error);
        this.recoverToDeclaration();
      }
    }

    this.expectPunct("}");

    if (!this.atEnd) {
      this.report(
        this.cur,
        `Unexpected token '${this.cur.value}' after end of knowledge model.`,
        "krl.unexpected-trailing-token",
      );
    }

    const model: KnowledgeModelNode = {
      node: "KnowledgeModel",
      ...this.range(nameToken),
      declarations,
      namespaces,
      facts,
      queries,
      templates,
      targets,
    };

    this.validate(model);
    return model;
  }

  private handle(error: unknown): void {
    if (error instanceof ParseError) {
      this.report(error.token, error.message, error.code);
      return;
    }
    throw error;
  }

  private recoverToDeclaration(): void {
    let depth = 0;
    while (!this.atEnd) {
      if (this.isPunct("{") || this.isPunct("[") || this.isPunct("(")) depth += 1;
      else if (this.isPunct("}") || this.isPunct("]") || this.isPunct(")")) {
        if (depth === 0 && this.isPunct("}")) return;
        depth = Math.max(0, depth - 1);
      }
      this.pos += 1;
      if (depth === 0 && (this.isPunct("}") || DECLARATION_ANCHORS.some((a) => this.isKw(a)))) {
        return;
      }
    }
  }

  private tokenRange(token: Token): SourceRange {
    return {
      line: token.line,
      column: token.column,
      offset: token.offset,
      length: Math.max(token.length, 1),
    };
  }

  private expectId(what = "identifier"): Token {
    if (this.cur.type === "id") {
      return this.next();
    }
    throw new ParseError(this.cur, `Expected ${what} but found '${this.cur.value}'.`);
  }

  private expectString(what = "string literal"): Token {
    if (this.cur.type === "string") {
      return this.next();
    }
    throw new ParseError(this.cur, `Expected ${what} but found '${this.cur.value}'.`);
  }

  /** QualifiedName: ID (':' ID)?; */
  private krlQualifiedName(what = "qualified name"): {
    value: string;
    token: Token;
    length: number;
  } {
    const first = this.expectId(what);
    let value = first.value;
    let endOffset = first.offset + first.length;
    if (this.isPunct(":") && this.peek(1).type === "id") {
      this.next();
      const second = this.next();
      value += `:${second.value}`;
      endOffset = second.offset + second.length;
    }
    return { value, token: first, length: Math.max(endOffset - first.offset, 1) };
  }

  private krlValueType(): KrlValueType {
    if (this.cur.type === "id" && KRL_VALUE_TYPES.includes(this.cur.value as KrlValueType)) {
      return this.next().value as KrlValueType;
    }
    throw new ParseError(
      this.cur,
      `Expected a KRL value type ('string', 'integer', 'decimal', 'boolean', or 'iri') but found '${this.cur.value}'.`,
    );
  }

  /** Parameter: name=ID ':' type=ValueType; */
  private krlParameter(): KrlParameterNode {
    const nameToken = this.expectId("parameter name");
    this.expectPunct(":");
    const type = this.krlValueType();
    return {
      node: "KrlParameter",
      type,
      ...this.range(nameToken),
    };
  }

  private krlParameterList(): KrlParameterNode[] {
    const parameters: KrlParameterNode[] = [];
    if (!this.acceptPunct("(")) return parameters;
    if (!this.isPunct(")")) {
      parameters.push(this.krlParameter());
      while (this.acceptPunct(",")) {
        parameters.push(this.krlParameter());
      }
    }
    this.expectPunct(")");
    return parameters;
  }

  /** Namespace: 'namespace' name=ID '=' uri=STRING ';'; */
  private namespaceDecl(): KrlNamespaceNode {
    this.expectKw("namespace");
    const nameToken = this.expectId("namespace name");
    this.expectPunct("=");
    const uriToken = this.expectString("namespace URI");
    this.expectPunct(";");
    return {
      node: "KrlNamespace",
      uri: uriToken.value,
      uriRange: this.tokenRange(uriToken),
      ...this.range(nameToken),
    };
  }

  /** Fact: 'fact' subject=QualifiedName predicate=QualifiedName object=Value ';'; */
  private factDecl(): KrlFactNode {
    const startToken = this.expectKw("fact");
    const subject = this.krlQualifiedName("fact subject").value;
    const predicate = this.krlQualifiedName("fact predicate").value;
    const object = this.krlValue();
    this.expectPunct(";");
    return {
      node: "KrlFact",
      subject,
      predicate,
      object,
      ...this.tokenRange(startToken),
    };
  }

  /**
   * Query:
   *   'query' name=ID ('(' parameters+=Parameter (',' parameters+=Parameter)* ')')? '{'
   *     'match' patterns+=Pattern (',' patterns+=Pattern)* ';'
   *     ('where' conditions+=Condition (',' conditions+=Condition)* ';')?
   *     'select' selections+=VariableRef (',' selections+=VariableRef)* ';'
   *   '}';
   */
  private queryDecl(): KrlQueryNode {
    this.expectKw("query");
    const nameToken = this.expectId("query name");
    const parameters = this.krlParameterList();
    this.expectPunct("{");

    this.expectKw("match");
    const patterns: KrlPatternNode[] = [this.krlPattern()];
    while (this.acceptPunct(",")) {
      patterns.push(this.krlPattern());
    }
    this.expectPunct(";");

    const conditions: KrlConditionNode[] = [];
    if (this.acceptKw("where")) {
      conditions.push(this.krlCondition());
      while (this.acceptPunct(",")) {
        conditions.push(this.krlCondition());
      }
      this.expectPunct(";");
    }

    this.expectKw("select");
    const selections: KrlVariableRefNode[] = [this.krlVariableRef()];
    while (this.acceptPunct(",")) {
      selections.push(this.krlVariableRef());
    }
    this.expectPunct(";");

    this.expectPunct("}");

    return {
      node: "KrlQuery",
      parameters,
      patterns,
      conditions,
      selections,
      ...this.range(nameToken),
    };
  }

  /**
   * Template:
   *   'template' name=ID ('(' parameters+=Parameter (',' parameters+=Parameter)* ')')?
   *   'for' targetType=ID
   *   'body' body=STRING ';';
   */
  private templateDecl(): KrlTemplateNode {
    this.expectKw("template");
    const nameToken = this.expectId("template name");
    const parameters = this.krlParameterList();
    this.expectKw("for");
    const targetType = this.expectId("template target type").value;
    this.expectKw("body");
    const body = this.expectString("template body").value;
    this.expectPunct(";");

    return {
      node: "KrlTemplate",
      parameters,
      targetType,
      body,
      ...this.range(nameToken),
    };
  }

  /**
   * Target:
   *   'target' name=ID 'type' targetType=ID '{'
   *     'template' template=[Template|QualifiedName] ';'
   *     'output' outputPath=STRING ';'
   *     bindings+=Binding*
   *   '}';
   */
  private targetDecl(): KrlTargetNode {
    this.expectKw("target");
    const nameToken = this.expectId("target name");
    this.expectKw("type");
    const targetTypeToken = this.expectId("target type");
    this.expectPunct("{");

    this.expectKw("template");
    const templateRef = this.krlQualifiedName("template name");
    const templateRange: SourceRange = {
      line: templateRef.token.line,
      column: templateRef.token.column,
      offset: templateRef.token.offset,
      length: templateRef.length,
    };
    this.references.push({
      kind: "krlTemplate",
      name: templateRef.value,
      ...templateRange,
    });
    this.expectPunct(";");

    this.expectKw("output");
    const outputToken = this.expectString("target output path");
    this.expectPunct(";");

    const bindings: KrlBindingNode[] = [];
    while (this.isKw("bind")) {
      bindings.push(this.krlBinding());
    }

    this.expectPunct("}");

    return {
      node: "KrlTarget",
      targetType: targetTypeToken.value,
      targetTypeRange: this.tokenRange(targetTypeToken),
      template: templateRef.value,
      templateRange,
      outputPath: outputToken.value,
      outputPathRange: this.tokenRange(outputToken),
      bindings,
      ...this.range(nameToken),
    };
  }

  /**
   * Binding:
   *   'bind' name=ID ':' type=ValueType '=' (literal=Value | query=QueryValue) ';';
   */
  private krlBinding(): KrlBindingNode {
    this.expectKw("bind");
    const nameToken = this.expectId("binding name");
    this.expectPunct(":");
    const type = this.krlValueType();
    this.expectPunct("=");

    let literal: KrlValue | undefined;
    let query: KrlQueryValueNode | undefined;
    if (this.isKw("query")) {
      query = this.krlQueryValue();
    } else {
      literal = this.krlValue();
    }
    this.expectPunct(";");

    return {
      node: "KrlBinding",
      type,
      literal,
      query,
      ...this.range(nameToken),
    };
  }

  /**
   * QueryValue:
   *   'query' query=[Query|QualifiedName] '(' (arguments+=Value (',' arguments+=Value)*)? ')' '.' variable=ID;
   */
  private krlQueryValue(): KrlQueryValueNode {
    this.expectKw("query");
    const queryRef = this.krlQualifiedName("query name");
    const queryRange: SourceRange = {
      line: queryRef.token.line,
      column: queryRef.token.column,
      offset: queryRef.token.offset,
      length: queryRef.length,
    };
    this.references.push({
      kind: "krlQuery",
      name: queryRef.value,
      ...queryRange,
    });

    this.expectPunct("(");
    const args: KrlValue[] = [];
    if (!this.isPunct(")")) {
      args.push(this.krlValue());
      while (this.acceptPunct(",")) {
        args.push(this.krlValue());
      }
    }
    this.expectPunct(")");
    this.expectPunct(".");
    const variableToken = this.expectId("selected variable name");

    return {
      node: "KrlQueryValue",
      query: queryRef.value,
      queryRange,
      arguments: args,
      variable: variableToken.value,
      variableRange: this.tokenRange(variableToken),
    };
  }

  /** Pattern: subject=Term predicate=Term object=Term; */
  private krlPattern(): KrlPatternNode {
    return {
      node: "KrlPattern",
      subject: this.krlTerm(),
      predicate: this.krlTerm(),
      object: this.krlTerm(),
    };
  }

  /** Term: ('?' variable=ID) | ('iri' iri=STRING) | ('literal' literal=STRING) | name=QualifiedName; */
  private krlTerm(): KrlTerm {
    if (this.isPunct("?")) {
      const q = this.next();
      const id = this.expectId("variable name");
      return {
        kind: "variable",
        variable: id.value,
        line: q.line,
        column: q.column,
        offset: q.offset,
        length: Math.max(id.offset + id.length - q.offset, 1),
      };
    }
    if (this.isKw("iri") && this.peek(1).type === "string") {
      const kw = this.next();
      const str = this.next();
      return {
        kind: "iri",
        iri: str.value,
        line: kw.line,
        column: kw.column,
        offset: kw.offset,
        length: Math.max(str.offset + str.length - kw.offset, 1),
      };
    }
    if (this.isKw("literal") && this.peek(1).type === "string") {
      const kw = this.next();
      const str = this.next();
      return {
        kind: "literal",
        literal: str.value,
        line: kw.line,
        column: kw.column,
        offset: kw.offset,
        length: Math.max(str.offset + str.length - kw.offset, 1),
      };
    }
    const qname = this.krlQualifiedName("term");
    return {
      kind: "name",
      name: qname.value,
      line: qname.token.line,
      column: qname.token.column,
      offset: qname.token.offset,
      length: qname.length,
    };
  }

  /** Condition: left=VariableRef operator=ComparisonOperator right=Value; */
  private krlCondition(): KrlConditionNode {
    const left = this.krlVariableRef();
    const operator = this.krlComparisonOperator();
    const right = this.krlValue();
    return {
      node: "KrlCondition",
      left,
      operator,
      right,
    };
  }

  private krlComparisonOperator(): KrlComparisonOperator {
    const first = this.cur;
    const second = this.peek(1);
    const adjacent =
      first.type === "punct" &&
      second.type === "punct" &&
      first.offset + first.length === second.offset;

    if (adjacent) {
      const pair = `${first.value}${second.value}`;
      if (pair === "==" || pair === "!=" || pair === "<=" || pair === ">=") {
        this.next();
        this.next();
        return pair;
      }
    }
    if (this.acceptPunct("<")) return "<";
    if (this.acceptPunct(">")) return ">";

    throw new ParseError(
      this.cur,
      `Expected a comparison operator ('==', '!=', '<', '<=', '>', or '>=') but found '${this.cur.value}'.`,
    );
  }

  /** VariableRef: '?' name=ID; */
  private krlVariableRef(): KrlVariableRefNode {
    const q = this.expectPunct("?");
    const id = this.expectId("variable name");
    return {
      node: "KrlVariableRef",
      name: id.value,
      line: q.line,
      column: q.column,
      offset: q.offset,
      length: Math.max(id.offset + id.length - q.offset, 1),
    };
  }

  /**
   * Value:
   *   ('string' stringValue=STRING) |
   *   ('integer' integerValue=SIGNED_INT) |
   *   ('decimal' decimalValue=SIGNED_DECIMAL) |
   *   ('boolean' booleanValue=BooleanLiteral) |
   *   ('iri' iriValue=STRING);
   */
  private krlValue(): KrlValue {
    if (this.acceptKw("string")) {
      return { kind: "string", value: this.expectString("string value").value };
    }
    if (this.acceptKw("integer")) {
      return { kind: "integer", value: this.eInt() };
    }
    if (this.acceptKw("decimal")) {
      return { kind: "decimal", value: this.signedDecimal() };
    }
    if (this.acceptKw("boolean")) {
      if (this.acceptKw("true")) return { kind: "boolean", value: true };
      if (this.acceptKw("false")) return { kind: "boolean", value: false };
      throw new ParseError(
        this.cur,
        `Expected 'true' or 'false' for boolean value but found '${this.cur.value}'.`,
      );
    }
    if (this.acceptKw("iri")) {
      return { kind: "iri", value: this.expectString("IRI value").value };
    }
    throw new ParseError(
      this.cur,
      `Expected a typed KRL value ('string', 'integer', 'decimal', 'boolean', or 'iri') but found '${this.cur.value}'.`,
    );
  }

  /** SIGNED_DECIMAL: '-'? INT '.' INT; */
  private signedDecimal(): number {
    const negative = this.acceptPunct("-");
    if (this.cur.type !== "int") {
      throw new ParseError(this.cur, `Expected a decimal number but found '${this.cur.value}'.`);
    }
    const whole = this.next().value;
    this.expectPunct(".");
    if (this.cur.type !== "int") {
      throw new ParseError(this.cur, "Expected digits after the decimal point.");
    }
    const frac = this.next().value;
    const value = Number.parseFloat(`${whole}.${frac}`);
    return negative ? -value : value;
  }

  /* ---------------------------------------------------------------- */
  /* Static validation (KrlValidator.java + browser authoring checks)  */
  /* ---------------------------------------------------------------- */

  private pushDiagnostic(range: SourceRange, message: string, code: string): void {
    this.diagnostics.push({
      severity: "error",
      message,
      code,
      line: range.line,
      column: range.column,
      offset: range.offset,
      length: Math.max(range.length, 1),
    });
  }

  private validate(model: KnowledgeModelNode): void {
    const seenDeclarations = new Set<string>();
    const seenNamespaces = new Set<string>();
    const templateByName = new Map<string, KrlTemplateNode>();
    const queryByName = new Map<string, KrlQueryNode>();

    for (const declaration of model.declarations) {
      if (declaration.node === "KrlFact") continue;

      if (declaration.node === "KrlNamespace") {
        if (seenNamespaces.has(declaration.name)) {
          this.pushDiagnostic(
            declaration,
            `Namespace '${declaration.name}' is declared more than once.`,
            "krl.duplicate-namespace",
          );
        } else if (seenDeclarations.has(declaration.name)) {
          this.pushDiagnostic(
            declaration,
            `Declaration names must be unique: '${declaration.name}'.`,
            "krl.duplicate-declaration",
          );
        }
        seenNamespaces.add(declaration.name);
        seenDeclarations.add(declaration.name);

        if (!(
          declaration.uri.startsWith("http://") ||
          declaration.uri.startsWith("https://") ||
          declaration.uri.startsWith("urn:")
        )) {
          this.pushDiagnostic(
            declaration.uriRange,
            "Namespace URI must use http, https or urn.",
            "krl.invalid-namespace",
          );
        }
        continue;
      }

      if (seenDeclarations.has(declaration.name)) {
        this.pushDiagnostic(
          declaration,
          `Declaration names must be unique: '${declaration.name}'.`,
          "krl.duplicate-declaration",
        );
      }
      seenDeclarations.add(declaration.name);

      if (declaration.node === "KrlTemplate") {
        if (!templateByName.has(declaration.name)) {
          templateByName.set(declaration.name, declaration);
        }
        this.checkDuplicateParameters(declaration.parameters, `template '${declaration.name}'`);
      } else if (declaration.node === "KrlQuery") {
        if (!queryByName.has(declaration.name)) {
          queryByName.set(declaration.name, declaration);
        }
        this.checkDuplicateParameters(declaration.parameters, `query '${declaration.name}'`);
      }
    }

    for (const target of model.targets) {
      const outputCheck = isSafeKrlOutputPath(target.outputPath);
      if (!outputCheck.ok) {
        this.pushDiagnostic(
          target.outputPathRange,
          outputCheck.reason ?? "Target output is not a valid relative path.",
          "krl.unsafe-output",
        );
      }

      const resolvedTemplate =
        templateByName.get(target.template) ?? templateByName.get(simpleKrlName(target.template));
      if (!resolvedTemplate) {
        this.pushDiagnostic(
          target.templateRange,
          `Unknown KRL template '${target.template}'. Declare it in this knowledge model or correct the name.`,
          "krl.unknown-template",
        );
      } else if (resolvedTemplate.targetType !== target.targetType) {
        this.pushDiagnostic(
          target.targetTypeRange,
          `Target type '${target.targetType}' must match template '${resolvedTemplate.name}' target type '${resolvedTemplate.targetType}'.`,
          "krl.template-target-mismatch",
        );
      }

      const seenBindings = new Set<string>();
      for (const binding of target.bindings) {
        if (seenBindings.has(binding.name)) {
          this.pushDiagnostic(
            binding,
            `Binding '${binding.name}' is declared more than once in target '${target.name}'.`,
            "krl.duplicate-binding",
          );
        }
        seenBindings.add(binding.name);

        if (binding.query) {
          const resolvedQuery =
            queryByName.get(binding.query.query) ??
            queryByName.get(simpleKrlName(binding.query.query));
          if (!resolvedQuery) {
            this.pushDiagnostic(
              binding.query.queryRange,
              `Unknown KRL query '${binding.query.query}'. Declare it in this knowledge model or correct the name.`,
              "krl.unknown-query",
            );
          }
        }
      }
    }
  }

  private checkDuplicateParameters(parameters: KrlParameterNode[], owner: string): void {
    const seen = new Set<string>();
    for (const parameter of parameters) {
      if (seen.has(parameter.name)) {
        this.pushDiagnostic(
          parameter,
          `Parameter '${parameter.name}' is declared more than once in ${owner}.`,
          "krl.duplicate-parameter",
        );
      }
      seen.add(parameter.name);
    }
  }
}

export function parseKrl(source: string): ParseResult<KnowledgeModelNode> {
  const parser = new KrlParser(source);
  let ast: KnowledgeModelNode | null = null;
  try {
    ast = parser.parse();
  } catch (error) {
    if (error instanceof ParseError) {
      parser.diagnostics.push({
        severity: "error",
        message: error.message,
        code: error.code,
        line: error.token.line,
        column: error.token.column,
        offset: error.token.offset,
        length: Math.max(error.token.length, 1),
      });
    } else {
      throw error;
    }
  }
  return {
    kind: "krl",
    ast,
    diagnostics: parser.diagnostics,
    references: parser.references,
  };
}
