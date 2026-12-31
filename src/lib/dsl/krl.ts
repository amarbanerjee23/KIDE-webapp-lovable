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
  type KrlTermNode,
  type KrlValueNode,
  type KrlValueType,
  type KrlVariableRefNode,
  type ParseResult,
} from "./ast";

const DECLARATION_ANCHORS = ["namespace", "fact", "query", "template", "target"];
const COMPARISON_OPERATORS: readonly KrlComparisonOperator[] = ["==", "!=", "<", "<=", ">", ">="];

function isSafeRelativeOutputPath(raw: string): "ok" | "non-portable" | "escape" {
  if (!raw || raw.trim().length === 0 || raw.includes("\\") || raw.includes("\0")) {
    return "non-portable";
  }
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    return "escape";
  }
  if (raw === ".kide" || raw.startsWith(".kide/")) {
    return "escape";
  }
  const segments = raw.split("/");
  const stack: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (stack.length === 0) return "escape";
      stack.pop();
    } else {
      stack.push(segment);
    }
  }
  if (stack.length === 0 || stack[0] === ".kide") {
    return "escape";
  }
  return "ok";
}

/**
 * Parser for `com.kide.krl.dsl.Krl` (`.krl`) — the KIDE Knowledge
 * Representation Language.
 *
 * KnowledgeModel: 'knowledge' name=ID '{' declarations+=Declaration* '}'
 */
class KrlParser extends BaseParser {
  parse(): KnowledgeModelNode {
    this.expectKw("knowledge");
    const nameToken = this.expectId("knowledge model name");
    this.expectPunct("{");

    const declarations: KrlDeclarationNode[] = [];
    const seenNames = new Set<string>();
    const templatesByName = new Map<string, KrlTemplateNode>();
    const targetChecks: Array<{
      target: KrlTargetNode;
      targetTypeToken: Token;
      outputPathToken: Token;
    }> = [];

    while (!this.isPunct("}") && !this.atEnd) {
      try {
        if (this.isKw("namespace")) {
          const decl = this.namespaceDecl();
          this.checkUniqueDeclaration(decl.name, decl, seenNames);
          declarations.push(decl);
          continue;
        }
        if (this.isKw("fact")) {
          declarations.push(this.factDecl());
          continue;
        }
        if (this.isKw("query")) {
          const decl = this.queryDecl();
          this.checkUniqueDeclaration(decl.name, decl, seenNames);
          declarations.push(decl);
          continue;
        }
        if (this.isKw("template")) {
          const decl = this.templateDecl();
          this.checkUniqueDeclaration(decl.name, decl, seenNames);
          templatesByName.set(decl.name, decl);
          declarations.push(decl);
          continue;
        }
        if (this.isKw("target")) {
          const { target, targetTypeToken, outputPathToken } = this.targetDecl();
          this.checkUniqueDeclaration(target.name, target, seenNames);
          targetChecks.push({ target, targetTypeToken, outputPathToken });
          declarations.push(target);
          continue;
        }

        this.report(
          this.cur,
          `Expected 'namespace', 'fact', 'query', 'template', or 'target' but found '${this.cur.value}'.`,
          "krl.unexpected-declaration",
        );
        this.recoverDeclaration();
      } catch (error) {
        if (error instanceof ParseError) {
          this.report(error.token, error.message, error.code);
          this.recoverDeclaration();
        } else {
          throw error;
        }
      }
    }

    this.expectPunct("}");

    if (!this.atEnd) {
      this.report(
        this.cur,
        `Unexpected token '${this.cur.value}' after knowledge model.`,
        "krl.unexpected-trailing-token",
      );
    }

    // Validate template-target type matching once all declarations are parsed.
    for (const { target, targetTypeToken, outputPathToken } of targetChecks) {
      const outputStatus = isSafeRelativeOutputPath(target.outputPath);
      if (outputStatus === "non-portable") {
        this.report(
          outputPathToken,
          "Target output must be a non-empty portable relative path.",
          "krl.unsafeOutput",
        );
      } else if (outputStatus === "escape") {
        this.report(
          outputPathToken,
          "Target output escapes the generation sandbox.",
          "krl.unsafeOutput",
        );
      }

      const templateName = target.template.includes(":")
        ? target.template.slice(target.template.indexOf(":") + 1)
        : target.template;
      const resolvedTemplate =
        templatesByName.get(target.template) ?? templatesByName.get(templateName);
      if (resolvedTemplate && resolvedTemplate.targetType !== target.targetType) {
        this.report(
          targetTypeToken,
          "Target type must match its template target type.",
          "krl.templateTargetMismatch",
        );
      }
    }

    return {
      node: "KnowledgeModel",
      declarations,
      ...this.range(nameToken),
    };
  }

  private checkUniqueDeclaration(
    name: string,
    node: { line: number; column: number; offset: number; length: number },
    seen: Set<string>,
  ): void {
    if (name.trim().length > 0 && seen.has(name)) {
      this.diagnostics.push({
        severity: "error",
        message: `Declaration names must be unique: ${name}`,
        code: "krl.duplicateDeclaration",
        line: node.line,
        column: node.column,
        offset: node.offset,
        length: node.length,
      });
      return;
    }
    seen.add(name);
  }

  private recoverDeclaration(): void {
    let depth = 0;
    while (!this.atEnd) {
      if (this.isPunct("{")) depth += 1;
      else if (this.isPunct("}")) {
        if (depth === 0) return;
        depth -= 1;
      }
      this.pos += 1;
      if (
        depth === 0 &&
        (this.isPunct("}") || DECLARATION_ANCHORS.some((anchor) => this.isKw(anchor)))
      ) {
        return;
      }
    }
  }

  private expectId(what: string): Token {
    if (this.cur.type !== "id") {
      throw new ParseError(this.cur, `Expected ${what} but found '${this.cur.value}'.`);
    }
    return this.next();
  }

  private expectString(what: string): Token {
    if (this.cur.type !== "string") {
      throw new ParseError(this.cur, `Expected ${what} string but found '${this.cur.value}'.`);
    }
    return this.next();
  }

  /** QualifiedName: ID (':' ID)?; */
  private krlQualifiedName(what: string): {
    value: string;
    token: Token;
    prefixToken?: Token;
    prefix?: string;
  } {
    const first = this.expectId(what);
    if (this.isPunct(":") && this.peek(1).type === "id") {
      this.next();
      const local = this.next();
      return {
        value: `${first.value}:${local.value}`,
        token: first,
        prefixToken: first,
        prefix: first.value,
      };
    }
    return { value: first.value, token: first };
  }

  private recordNamespaceIfPrefixed(qname: { prefixToken?: Token; prefix?: string }): void {
    if (qname.prefix && qname.prefixToken) {
      this.recordRef("namespace", qname.prefix, qname.prefixToken);
    }
  }

  /** Namespace: 'namespace' name=ID '=' uri=STRING ';'; */
  private namespaceDecl(): KrlNamespaceNode {
    this.expectKw("namespace");
    const nameToken = this.expectId("namespace prefix");
    this.expectPunct("=");
    const uriToken = this.expectString("namespace URI");
    this.expectPunct(";");

    const uri = uriToken.value;
    if (!(uri.startsWith("http://") || uri.startsWith("https://") || uri.startsWith("urn:"))) {
      this.report(uriToken, "Namespace URI must use http, https or urn.", "krl.invalidNamespace");
    }

    return {
      node: "Namespace",
      uri,
      ...this.range(nameToken),
    };
  }

  /** Fact: 'fact' subject=QualifiedName predicate=QualifiedName object=Value ';'; */
  private factDecl(): KrlFactNode {
    const startToken = this.expectKw("fact");
    const subject = this.krlQualifiedName("fact subject");
    this.recordNamespaceIfPrefixed(subject);
    const predicate = this.krlQualifiedName("fact predicate");
    this.recordNamespaceIfPrefixed(predicate);
    const object = this.valueExpr();
    this.expectPunct(";");

    return {
      node: "Fact",
      subject: subject.value,
      predicate: predicate.value,
      object,
      line: startToken.line,
      column: startToken.column,
      offset: startToken.offset,
      length: Math.max(startToken.length, 1),
    };
  }

  /** Parameter: name=ID ':' type=ValueType; */
  private krlParameter(): KrlParameterNode {
    const nameToken = this.expectId("parameter name");
    this.expectPunct(":");
    const type = this.valueType();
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

  private valueType(): KrlValueType {
    if (this.cur.type === "id" && KRL_VALUE_TYPES.includes(this.cur.value as KrlValueType)) {
      return this.next().value as KrlValueType;
    }
    throw new ParseError(
      this.cur,
      `Expected value type (${KRL_VALUE_TYPES.join(", ")}) but found '${this.cur.value}'.`,
    );
  }

  /**
   * Query: 'query' name=ID ('(' parameters+=Parameter (',' parameters+=Parameter)* ')')?
   *   '{'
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
    const patterns: KrlPatternNode[] = [this.pattern()];
    while (this.acceptPunct(",")) {
      patterns.push(this.pattern());
    }
    this.expectPunct(";");

    const conditions: KrlConditionNode[] = [];
    if (this.acceptKw("where")) {
      conditions.push(this.condition());
      while (this.acceptPunct(",")) {
        conditions.push(this.condition());
      }
      this.expectPunct(";");
    }

    this.expectKw("select");
    const selections: KrlVariableRefNode[] = [this.variableRef()];
    while (this.acceptPunct(",")) {
      selections.push(this.variableRef());
    }
    this.expectPunct(";");

    this.expectPunct("}");

    return {
      node: "Query",
      parameters,
      patterns,
      conditions,
      selections,
      ...this.range(nameToken),
    };
  }

  /** Pattern: subject=Term predicate=Term object=Term; */
  private pattern(): KrlPatternNode {
    const subject = this.term();
    const predicate = this.term();
    const object = this.term();
    return { node: "Pattern", subject, predicate, object };
  }

  /**
   * Term: ('?' variable=ID) | ('iri' iri=STRING) | ('literal' literal=STRING) | name=QualifiedName;
   */
  private term(): KrlTermNode {
    if (this.acceptPunct("?")) {
      const variable = this.expectId("variable name");
      return { kind: "variable", variable: variable.value };
    }
    if (this.isKw("iri") && !this.isPunct(":", 1)) {
      this.next();
      const iri = this.expectString("IRI");
      return { kind: "iri", iri: iri.value };
    }
    if (this.isKw("literal") && !this.isPunct(":", 1)) {
      this.next();
      const literal = this.expectString("literal");
      return { kind: "literal", literal: literal.value };
    }
    const qname = this.krlQualifiedName("term");
    this.recordNamespaceIfPrefixed(qname);
    return { kind: "name", name: qname.value };
  }

  /** Condition: left=VariableRef operator=ComparisonOperator right=Value; */
  private condition(): KrlConditionNode {
    const left = this.variableRef();
    const operator = this.comparisonOperator();
    const right = this.valueExpr();
    return { node: "Condition", left, operator, right };
  }

  private comparisonOperator(): KrlComparisonOperator {
    if (
      this.cur.type === "punct" &&
      COMPARISON_OPERATORS.includes(this.cur.value as KrlComparisonOperator)
    ) {
      return this.next().value as KrlComparisonOperator;
    }
    throw new ParseError(
      this.cur,
      `Expected comparison operator (${COMPARISON_OPERATORS.join(", ")}) but found '${this.cur.value}'.`,
    );
  }

  /** VariableRef: '?' name=ID; */
  private variableRef(): KrlVariableRefNode {
    this.expectPunct("?");
    const nameToken = this.expectId("variable name");
    return {
      node: "VariableRef",
      ...this.range(nameToken),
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
  private valueExpr(): KrlValueNode {
    if (this.acceptKw("string")) {
      const token = this.expectString("string value");
      return { kind: "string", stringValue: token.value };
    }
    if (this.acceptKw("integer")) {
      const negative = this.acceptPunct("-");
      if (this.cur.type !== "int") {
        throw new ParseError(this.cur, `Expected integer value but found '${this.cur.value}'.`);
      }
      const digits = this.next().value;
      const raw = negative ? `-${digits}` : digits;
      return { kind: "integer", integerValue: Number.parseInt(raw, 10), raw };
    }
    if (this.acceptKw("decimal")) {
      const negative = this.acceptPunct("-");
      if (this.cur.type !== "int") {
        throw new ParseError(this.cur, `Expected decimal value but found '${this.cur.value}'.`);
      }
      const whole = this.next().value;
      this.expectPunct(".");
      if (this.cur.type !== "int") {
        throw new ParseError(
          this.cur,
          `Expected fractional digits in decimal value but found '${this.cur.value}'.`,
        );
      }
      const frac = this.next().value;
      const raw = `${negative ? "-" : ""}${whole}.${frac}`;
      return { kind: "decimal", decimalValue: Number.parseFloat(raw), raw };
    }
    if (this.acceptKw("boolean")) {
      if (this.isKw("true")) {
        this.next();
        return { kind: "boolean", booleanValue: true };
      }
      if (this.isKw("false")) {
        this.next();
        return { kind: "boolean", booleanValue: false };
      }
      throw new ParseError(this.cur, `Expected 'true' or 'false' but found '${this.cur.value}'.`);
    }
    if (this.acceptKw("iri")) {
      const token = this.expectString("IRI value");
      return { kind: "iri", iriValue: token.value };
    }
    throw new ParseError(
      this.cur,
      `Expected typed KRL value ('string', 'integer', 'decimal', 'boolean', or 'iri') but found '${this.cur.value}'.`,
    );
  }

  /**
   * Template: 'template' name=ID ('(' parameters+=Parameter (',' parameters+=Parameter)* ')')?
   *   'for' targetType=ID 'body' body=STRING ';';
   */
  private templateDecl(): KrlTemplateNode {
    this.expectKw("template");
    const nameToken = this.expectId("template name");
    const parameters = this.krlParameterList();
    this.expectKw("for");
    const targetType = this.expectId("target type").value;
    this.expectKw("body");
    const body = this.expectString("template body").value;
    this.expectPunct(";");

    return {
      node: "Template",
      parameters,
      targetType,
      body,
      ...this.range(nameToken),
    };
  }

  /**
   * Target: 'target' name=ID 'type' targetType=ID '{'
   *   'template' template=[Template|QualifiedName] ';'
   *   'output' outputPath=STRING ';'
   *   bindings+=Binding*
   * '}';
   */
  private targetDecl(): {
    target: KrlTargetNode;
    targetTypeToken: Token;
    outputPathToken: Token;
  } {
    this.expectKw("target");
    const nameToken = this.expectId("target name");
    this.expectKw("type");
    const targetTypeToken = this.expectId("target type");
    this.expectPunct("{");

    this.expectKw("template");
    const templateRef = this.krlQualifiedName("template name");
    this.recordRef("template", templateRef.value, templateRef.token);
    this.expectPunct(";");

    this.expectKw("output");
    const outputPathToken = this.expectString("output path");
    this.expectPunct(";");

    const bindings: KrlBindingNode[] = [];
    while (this.isKw("bind")) {
      bindings.push(this.bindingDecl());
    }

    this.expectPunct("}");

    return {
      target: {
        node: "Target",
        targetType: targetTypeToken.value,
        template: templateRef.value,
        outputPath: outputPathToken.value,
        bindings,
        ...this.range(nameToken),
      },
      targetTypeToken,
      outputPathToken,
    };
  }

  /**
   * Binding: 'bind' name=ID ':' type=ValueType '=' (literal=Value | query=QueryValue) ';';
   */
  private bindingDecl(): KrlBindingNode {
    this.expectKw("bind");
    const nameToken = this.expectId("binding name");
    this.expectPunct(":");
    const type = this.valueType();
    this.expectPunct("=");

    let literal: KrlValueNode | undefined;
    let query: KrlQueryValueNode | undefined;
    if (this.isKw("query")) {
      query = this.queryValue();
    } else {
      literal = this.valueExpr();
    }
    this.expectPunct(";");

    return {
      node: "Binding",
      type,
      literal,
      query,
      ...this.range(nameToken),
    };
  }

  /**
   * QueryValue: 'query' query=[Query|QualifiedName] '(' (arguments+=Value (',' arguments+=Value)*)? ')' '.' variable=ID;
   */
  private queryValue(): KrlQueryValueNode {
    this.expectKw("query");
    const queryRef = this.krlQualifiedName("query name");
    this.recordRef("query", queryRef.value, queryRef.token);

    this.expectPunct("(");
    const args: KrlValueNode[] = [];
    if (!this.isPunct(")")) {
      args.push(this.valueExpr());
      while (this.acceptPunct(",")) {
        args.push(this.valueExpr());
      }
    }
    this.expectPunct(")");
    this.expectPunct(".");
    const variable = this.expectId("query variable").value;

    return {
      node: "QueryValue",
      query: queryRef.value,
      arguments: args,
      variable,
    };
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
