import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type * as TS from "typescript";

export type MigrationDecision = {
  migration: string;
  file: string;
  line: number;
  column: number;
  message: string;
  guide: string;
};

export type MigrationNote = {
  migration: string;
  file?: string;
  line?: number;
  message: string;
};

export type FoundDecision = {
  migration: string;
  message: string;
  guide: string;
  at: SourcePosition;
};

export type FoundNote = {
  migration: string;
  message: string;
  at?: SourcePosition;
};

/** A position in the text one migration read; the runner moves it to the text the report describes. */
export type SourcePosition = { file: string; offset: number; layer: number };

/** One commit's edits to a file, ascending, in the coordinates of the text it read. */
export type EditLayer = { start: number; end: number; length: number }[];

/** Moves an offset in the text after `layers` to the text before them; inside replacement text, to the replaced span's start. */
export function offsetBefore(layers: readonly EditLayer[], offset: number) {
  for (const layer of [...layers].reverse()) {
    let shift = 0;
    let mapped: number | undefined;
    for (const edit of layer) {
      const start = edit.start + shift;
      if (offset < start) break;
      if (offset < start + edit.length) {
        mapped = edit.start;
        break;
      }
      shift += edit.length - (edit.end - edit.start);
    }
    offset = mapped ?? offset - shift;
  }
  return offset;
}

/** Moves an offset in the text before `layers` to the text after them; inside a replaced span, to its replacement's start. */
export function offsetAfter(layers: readonly EditLayer[], offset: number) {
  for (const layer of layers) {
    let shift = 0;
    let mapped: number | undefined;
    for (const edit of layer) {
      if (offset < edit.start) break;
      if (offset < edit.end) {
        mapped = edit.start + shift;
        break;
      }
      shift += edit.length - (edit.end - edit.start);
    }
    offset = mapped ?? offset + shift;
  }
  return offset;
}

export type NamedImport = {
  declaration: TS.ImportDeclaration;
  specifier: TS.ImportSpecifier;
  imported: string;
  local: string;
  typeOnly: boolean;
};

type Edit = { start: number; end: number; text: string };
type ImportPlan = {
  remove: Set<TS.ImportSpecifier>;
  add: Map<string, Map<string, boolean>>;
  after: string[];
};

/** The SDK calls that declare a game; their result carries the game's host runtime factory. */
export const GAME_DECLARATION_CALLS = ["defineAirJamGame", "createAirJamApp"];

const SDK_NAMESPACE = "*";
const MODULE = "module:";
/** Array methods whose result is the same items. */
const ARRAY_KEEPS = new Set(["filter", "slice", "toSorted", "toReversed"]);
const ARRAY_CALLBACKS = new Set([
  "filter",
  "find",
  "findLast",
  "findIndex",
  "findLastIndex",
  "some",
  "every",
  "forEach",
  "map",
  "flatMap",
]);

const SOURCE_EXTENSION = /\.(?:[cm]?ts|tsx)$/;
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
]);

export function loadGameTypeScript(cwd: string): typeof TS {
  try {
    return createRequire(path.join(cwd, "package.json"))(
      "typescript",
    ) as typeof TS;
  } catch {
    throw Object.assign(
      new Error(
        "AJ_MIGRATE_TYPESCRIPT_MISSING: Install typescript in this game's dependencies, then run migrate again.",
      ),
      { code: "AJ_MIGRATE_TYPESCRIPT_MISSING" },
    );
  }
}

export function listGameSources(cwd: string): string[] {
  const files: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(full);
      } else if (
        entry.isFile() &&
        SOURCE_EXTENSION.test(entry.name) &&
        !entry.name.endsWith(".d.ts")
      )
        files.push(full);
    }
  };
  walk(cwd);
  return files.sort();
}

export function readGameSources(cwd: string): Map<string, string> {
  return new Map(
    listGameSources(cwd).map((file) => [file, readFileSync(file, "utf8")]),
  );
}

/** One parse of the game's source for one migration; edits apply after it finishes. */
export class SourceProject {
  readonly files: TS.SourceFile[];
  readonly checker: TS.TypeChecker;
  readonly decisions: FoundDecision[] = [];
  readonly notes: FoundNote[] = [];
  private readonly edits = new Map<string, Edit[]>();
  private readonly importPlans = new Map<TS.SourceFile, ImportPlan>();
  private readonly attributeRemovals = new Map<
    TS.JsxAttributes,
    Set<TS.JsxAttributeLike>
  >();

  constructor(
    readonly ts: typeof TS,
    readonly cwd: string,
    readonly texts: Map<string, string>,
    readonly migration: { id: string; guide: string },
    private readonly history: Map<string, EditLayer[]>,
  ) {
    const options: TS.CompilerOptions = {
      noLib: true,
      types: [],
      skipLibCheck: true,
      allowJs: false,
      jsx: ts.JsxEmit.Preserve,
      target: ts.ScriptTarget.Latest,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
    };
    const host = ts.createCompilerHost(options);
    host.getCurrentDirectory = () => cwd;
    host.fileExists = (file) => texts.has(path.resolve(file));
    host.readFile = (file) => texts.get(path.resolve(file));
    host.getSourceFile = (file, languageVersion) => {
      const text = texts.get(path.resolve(file));
      return text === undefined
        ? undefined
        : ts.createSourceFile(file, text, languageVersion, true);
    };
    host.resolveModuleNames = (names, containingFile) =>
      names.map((name) =>
        name.startsWith(".")
          ? ts.resolveModuleName(name, containingFile, options, host)
              .resolvedModule
          : undefined,
      );
    const program = ts.createProgram([...texts.keys()], options, host);
    this.checker = program.getTypeChecker();
    this.files = program
      .getSourceFiles()
      .filter((file) => texts.has(path.resolve(file.fileName)));
  }

  relative(file: TS.SourceFile): string {
    return path.relative(this.cwd, file.fileName).split(path.sep).join("/");
  }

  isTest(file: TS.SourceFile): boolean {
    const relative = this.relative(file);
    return (
      /\.(?:test|spec)\.[cm]?tsx?$/.test(relative) ||
      relative.split("/").includes("tests")
    );
  }

  /** The game's declaration module, by its canonical name. */
  configFile(): TS.SourceFile | undefined {
    return this.files.find(
      (file) => this.relative(file) === "src/airjam.config.ts",
    );
  }

  /** A decision a person or agent must make before the game moves; never guessed. */
  decide(node: TS.Node, message: string, guide = this.migration.guide) {
    this.decisions.push({
      migration: this.migration.id,
      message,
      guide,
      at: this.position(node),
    });
  }

  note(message: string, node?: TS.Node) {
    this.notes.push({
      migration: this.migration.id,
      message,
      ...(node ? { at: this.position(node) } : {}),
    });
  }

  private position(node: TS.Node): SourcePosition {
    const file = node.getSourceFile();
    const key = path.resolve(file.fileName);
    return {
      file: key,
      offset: node.getStart(file),
      layer: this.history.get(key)?.length ?? 0,
    };
  }

  replace(node: TS.Node, text: string) {
    const file = node.getSourceFile();
    this.edit(file, node.getStart(file), node.getEnd(), text);
  }

  insert(file: TS.SourceFile, position: number, text: string) {
    this.edit(file, position, position, text);
  }

  edit(file: TS.SourceFile, start: number, end: number, text: string) {
    const key = path.resolve(file.fileName);
    const list = this.edits.get(key) ?? [];
    list.push({ start, end, text });
    this.edits.set(key, list);
  }

  /** Removes one element of a comma-separated list (properties, arguments, attributes) with its separator. */
  removeListElement(element: TS.Node, list: TS.NodeArray<TS.Node>) {
    const file = element.getSourceFile();
    const index = list.indexOf(element);
    if (index < 0) throw new Error("Element is not part of the list.");
    const text = file.text;
    const lineStart = (position: number) =>
      text.lastIndexOf("\n", position - 1) + 1;
    const start = element.getStart(file);
    const onOwnLine = text.slice(lineStart(start), start).trim() === "";
    let end = element.getEnd();
    const comma = text.indexOf(",", end);
    const next = list[index + 1];
    if (
      comma >= 0 &&
      (!next || comma < next.getStart(file)) &&
      text.slice(end, comma).trim() === ""
    )
      end = comma + 1;
    if (onOwnLine) {
      const newline = text.indexOf("\n", end);
      const rest = newline < 0 ? text.slice(end) : text.slice(end, newline);
      if (rest.trim() === "") {
        this.edit(
          file,
          lineStart(start),
          newline < 0 ? text.length : newline + 1,
          "",
        );
        return;
      }
    }
    if (index > 0 && !next) {
      // Last element without a trailing comma: take the separator before it.
      const previousEnd = list[index - 1].getEnd();
      const between = text.slice(previousEnd, start);
      const separator = between.indexOf(",");
      if (separator >= 0 && text.slice(end, end + 1) !== ",") {
        this.edit(file, previousEnd + separator, end, "");
        return;
      }
    }
    while (end < text.length && (text[end] === " " || text[end] === "\t"))
      end++;
    this.edit(file, start, end, "");
  }

  indentOf(node: TS.Node): string {
    const file = node.getSourceFile();
    const start = file.text.lastIndexOf("\n", node.getStart(file)) + 1;
    return /^[ \t]*/.exec(file.text.slice(start))![0];
  }

  /** Adds properties after the object literal's last one, in its own layout. */
  appendProperties(literal: TS.ObjectLiteralExpression, added: string[]) {
    const file = literal.getSourceFile();
    const last = literal.properties[literal.properties.length - 1];
    if (!last) {
      this.replace(literal, `{ ${added.join(", ")} }`);
      return;
    }
    const multiline = file.text
      .slice(literal.getStart(file), literal.getEnd())
      .includes("\n");
    if (!multiline) {
      this.insert(
        file,
        last.getEnd(),
        added.map((each) => `, ${each}`).join(""),
      );
      return;
    }
    const lines = added.map((each) => `\n${this.indentOf(last)}${each}`);
    if (literal.properties.hasTrailingComma)
      this.insert(
        file,
        file.text.indexOf(",", last.getEnd()) + 1,
        lines.map((line) => `${line},`).join(""),
      );
    else
      this.insert(
        file,
        last.getEnd(),
        lines.map((line) => `,${line}`).join(""),
      );
  }

  /** Removes a JSX attribute with the whitespace that introduced it; an emptied tag closes up. */
  removeJsxAttribute(attribute: TS.JsxAttributeLike) {
    const attributes = attribute.parent;
    const removed = this.attributeRemovals.get(attributes) ?? new Set();
    removed.add(attribute);
    this.attributeRemovals.set(attributes, removed);
  }

  private flushAttributes() {
    for (const [attributes, removed] of this.attributeRemovals) {
      const file = attributes.getSourceFile();
      const element = attributes.parent;
      if (removed.size === attributes.properties.length) {
        const selfClosing = this.ts.isJsxSelfClosingElement(element);
        const head = element.typeArguments?.end ?? element.tagName.getEnd();
        this.edit(
          file,
          head,
          element.getEnd() - (selfClosing ? 2 : 1),
          selfClosing ? " " : "",
        );
        continue;
      }
      for (const attribute of removed) {
        let start = attribute.getStart(file);
        while (start > 0 && /\s/.test(file.text[start - 1])) start--;
        this.edit(file, start, attribute.getEnd(), "");
      }
    }
    this.attributeRemovals.clear();
  }

  /** Removes a statement or JSX child with its line, and a blank line it would leave at a block's start. */
  removeNode(statement: TS.Node) {
    const file = statement.getSourceFile();
    const text = file.text;
    let start = statement.getStart(file);
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    if (text.slice(lineStart, start).trim() !== "") {
      this.edit(file, start, statement.getEnd(), "");
      return;
    }
    start = lineStart;
    let end = statement.getEnd();
    const newline = text.indexOf("\n", end);
    if (text.slice(end, newline < 0 ? text.length : newline).trim() === "")
      end = newline < 0 ? text.length : newline + 1;
    const before = text.slice(0, start).trimEnd();
    const nextLineEnd = text.indexOf("\n", end);
    if (
      /[{(]$/.test(before) &&
      nextLineEnd >= 0 &&
      text.slice(end, nextLineEnd).trim() === ""
    )
      end = nextLineEnd + 1;
    this.edit(file, start, end, "");
  }

  namedImports(file: TS.SourceFile, module: string): NamedImport[] {
    const result: NamedImport[] = [];
    for (const statement of file.statements) {
      if (
        !this.ts.isImportDeclaration(statement) ||
        !this.ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.moduleSpecifier.text !== module
      )
        continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !this.ts.isNamedImports(bindings)) continue;
      for (const specifier of bindings.elements)
        result.push({
          declaration: statement,
          specifier,
          imported: (specifier.propertyName ?? specifier.name).text,
          local: specifier.name.text,
          typeOnly:
            Boolean(statement.importClause?.isTypeOnly) || specifier.isTypeOnly,
        });
    }
    return result;
  }

  namespaceImports(file: TS.SourceFile, module: string): TS.Identifier[] {
    const result: TS.Identifier[] = [];
    for (const statement of file.statements)
      if (
        this.ts.isImportDeclaration(statement) &&
        this.ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text === module &&
        statement.importClause?.namedBindings &&
        this.ts.isNamespaceImport(statement.importClause.namedBindings)
      )
        result.push(statement.importClause.namedBindings.name);
    return result;
  }

  /** Every identifier in the file that resolves to the binding declared at `name`. */
  references(name: TS.Identifier): TS.Identifier[] {
    const file = name.getSourceFile();
    const target = this.checker.getSymbolAtLocation(name);
    if (!target) return [];
    const found: TS.Identifier[] = [];
    const visit = (node: TS.Node) => {
      if (
        this.ts.isIdentifier(node) &&
        node !== name &&
        node.text === name.text &&
        this.symbolAt(node) === target
      )
        found.push(node);
      this.ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
  }

  private symbolAt(node: TS.Identifier) {
    const parent = node.parent;
    if (this.ts.isShorthandPropertyAssignment(parent) && parent.name === node)
      return this.checker.getShorthandAssignmentValueSymbol(parent);
    if (this.ts.isExportSpecifier(parent))
      return this.checker.getExportSpecifierLocalTargetSymbol(parent);
    return this.checker.getSymbolAtLocation(node);
  }

  /** Uses of an SDK export in the file, through any local alias. */
  importedReferences(
    file: TS.SourceFile,
    modules: readonly string[],
    name: string,
  ): { entry: NamedImport; uses: TS.Identifier[] }[] {
    return modules.flatMap((module) =>
      this.namedImports(file, module)
        .filter((entry) => entry.imported === name)
        .map((entry) => ({
          entry,
          uses: this.references(entry.specifier.name),
        })),
    );
  }

  /**
   * Where a value comes from, as a path from an @air-jam/* import such as
   * `replayAirJamInputLog().runtime.inputLog().entries[]`; undefined unless every step is
   * followed through the game's own declarations. A path proves where its root came from, not
   * what its later members are: rules compare whole paths against Air Jam's known return shapes.
   */
  sdkPath(node: TS.Node): string | undefined {
    return this.trace(node, new Set());
  }

  /** The SDK export a type annotation names, such as `AirJamInputLog`. */
  sdkTypePath(type: TS.TypeNode | undefined): string | undefined {
    const ts = this.ts;
    if (!type || !ts.isTypeReferenceNode(type)) return undefined;
    const name = type.typeName;
    if (ts.isIdentifier(name)) return this.sdkPath(name);
    const base = this.sdkPath(name.left);
    return base === SDK_NAMESPACE ? name.right.text : undefined;
  }

  private trace(node: TS.Node, active: Set<TS.Node>): string | undefined {
    if (active.has(node)) return undefined;
    active.add(node);
    try {
      return this.traceStep(node, active);
    } finally {
      active.delete(node);
    }
  }

  private traceStep(node: TS.Node, active: Set<TS.Node>): string | undefined {
    const ts = this.ts;
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isNonNullExpression(node)
    )
      return this.trace(node.expression, active);
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node))
      return this.sdkTypePath(node.type) ?? this.trace(node.expression, active);
    if (ts.isIdentifier(node))
      return this.traceSymbol(this.symbolAt(node), active);
    if (ts.isPropertyAccessExpression(node)) {
      const base = this.trace(node.expression, active);
      return base && this.member(base, node.name.text, active);
    }
    if (ts.isElementAccessExpression(node)) {
      const base = this.trace(node.expression, active);
      return base && !base.startsWith(MODULE) ? `${base}[]` : undefined;
    }
    if (!ts.isCallExpression(node)) return undefined;
    const callee = node.expression;
    if (callee.kind === ts.SyntaxKind.ImportKeyword) {
      const module = node.arguments[0]
        ? this.checker.getSymbolAtLocation(node.arguments[0])
        : undefined;
      const file = module?.valueDeclaration;
      return file && ts.isSourceFile(file)
        ? `${MODULE}${path.resolve(file.fileName)}`
        : undefined;
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const method = callee.name.text;
      if (ARRAY_KEEPS.has(method)) {
        const base = this.trace(callee.expression, active);
        return base && !base.startsWith(MODULE) ? base : undefined;
      }
    }
    const local = ts.isIdentifier(callee)
      ? this.localFunction(this.symbolAt(callee))
      : undefined;
    if (local) {
      const returned = this.returnedExpressions(local);
      const paths = new Set(
        returned.map((expression) => this.trace(expression, active)),
      );
      const [only] = paths;
      return paths.size === 1 ? only : undefined;
    }
    const base = this.trace(callee, active);
    return base && !base.startsWith(MODULE) ? `${base}()` : undefined;
  }

  private member(base: string, name: string, active: Set<TS.Node>) {
    if (base === SDK_NAMESPACE) return name;
    if (!base.startsWith(MODULE)) return `${base}.${name}`;
    const file = this.files.find(
      (each) => path.resolve(each.fileName) === base.slice(MODULE.length),
    );
    const module = file && this.checker.getSymbolAtLocation(file);
    return this.traceSymbol(
      module &&
        this.checker
          .getExportsOfModule(module)
          .find((each) => each.name === name),
      active,
    );
  }

  private traceSymbol(
    symbol: TS.Symbol | undefined,
    active: Set<TS.Node>,
  ): string | undefined {
    const ts = this.ts;
    const declaration = symbol?.declarations?.[0];
    if (!symbol || !declaration) return undefined;
    if (
      ts.isImportSpecifier(declaration) ||
      ts.isNamespaceImport(declaration)
    ) {
      const statement = ts.findAncestor(declaration, ts.isImportDeclaration)!;
      const module = (statement.moduleSpecifier as TS.StringLiteral).text;
      if (module.startsWith("@air-jam/"))
        return ts.isNamespaceImport(declaration)
          ? SDK_NAMESPACE
          : (declaration.propertyName ?? declaration.name).text;
    }
    if (
      ts.isImportSpecifier(declaration) ||
      ts.isExportSpecifier(declaration)
    ) {
      const target = this.checker.getAliasedSymbol(symbol);
      return target === symbol ? undefined : this.traceSymbol(target, active);
    }
    if (ts.isVariableDeclaration(declaration)) {
      const statement = declaration.parent.parent;
      if (ts.isForOfStatement(statement)) {
        const items = this.trace(statement.expression, active);
        return items && !items.startsWith(MODULE) ? `${items}[]` : undefined;
      }
      return (
        this.sdkTypePath(declaration.type) ??
        (declaration.initializer &&
        (declaration.parent.flags & ts.NodeFlags.Const ||
          !this.reassigned(declaration))
          ? this.trace(declaration.initializer, active)
          : undefined)
      );
    }
    if (ts.isParameter(declaration))
      return (
        this.sdkTypePath(declaration.type) ?? this.element(declaration, active)
      );
    if (ts.isBindingElement(declaration)) {
      const pattern = declaration.parent;
      if (!ts.isObjectBindingPattern(pattern) || declaration.dotDotDotToken)
        return undefined;
      const holder = pattern.parent;
      const base = ts.isVariableDeclaration(holder)
        ? holder.type
          ? this.sdkTypePath(holder.type)
          : holder.initializer && this.trace(holder.initializer, active)
        : ts.isParameter(holder)
          ? (this.sdkTypePath(holder.type) ?? this.element(holder, active))
          : undefined;
      const name = declaration.propertyName ?? declaration.name;
      return base && ts.isIdentifier(name)
        ? this.member(base, name.text, active)
        : undefined;
    }
    return undefined;
  }

  /** The first parameter of a callback an array method receives is one of its items. */
  private element(parameter: TS.ParameterDeclaration, active: Set<TS.Node>) {
    const ts = this.ts;
    const callback = parameter.parent;
    const call = callback.parent;
    if (
      callback.parameters[0] !== parameter ||
      !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ||
      !ts.isCallExpression(call) ||
      call.arguments[0] !== callback ||
      !ts.isPropertyAccessExpression(call.expression) ||
      !ARRAY_CALLBACKS.has(call.expression.name.text)
    )
      return undefined;
    const items = this.trace(call.expression.expression, active);
    return items && !items.startsWith(MODULE) ? `${items}[]` : undefined;
  }

  private localFunction(symbol: TS.Symbol | undefined) {
    const ts = this.ts;
    const declaration = symbol?.declarations?.[0];
    if (!declaration) return undefined;
    if (ts.isFunctionDeclaration(declaration)) return declaration;
    if (
      ts.isVariableDeclaration(declaration) &&
      declaration.parent.flags & ts.NodeFlags.Const &&
      declaration.initializer &&
      (ts.isArrowFunction(declaration.initializer) ||
        ts.isFunctionExpression(declaration.initializer))
    )
      return declaration.initializer;
    return undefined;
  }

  private returnedExpressions(
    fn: TS.FunctionDeclaration | TS.ArrowFunction | TS.FunctionExpression,
  ): TS.Expression[] {
    const ts = this.ts;
    if (!fn.body) return [];
    if (!ts.isBlock(fn.body)) return [fn.body];
    const found: TS.Expression[] = [];
    const visit = (node: TS.Node) => {
      if (ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression)
        found.push(node.expression);
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(fn.body, visit);
    return found;
  }

  private reassigned(declaration: TS.VariableDeclaration) {
    const ts = this.ts;
    if (!ts.isIdentifier(declaration.name)) return true;
    return this.references(declaration.name).some((reference) => {
      const parent = reference.parent;
      return (
        ts.isBinaryExpression(parent) &&
        parent.left === reference &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      );
    });
  }

  /** Files importing `name` from `target` by a relative path, with that binding's uses. */
  importers(target: TS.SourceFile, name: string) {
    const targetPath = path.resolve(target.fileName);
    const result: {
      file: TS.SourceFile;
      local: string;
      uses: TS.Identifier[];
    }[] = [];
    for (const file of this.files)
      for (const statement of file.statements) {
        if (
          !this.ts.isImportDeclaration(statement) ||
          !this.ts.isStringLiteral(statement.moduleSpecifier)
        )
          continue;
        const specifier = statement.moduleSpecifier.text;
        if (!specifier.startsWith(".")) continue;
        const base = path.resolve(path.dirname(file.fileName), specifier);
        const candidates = [
          base,
          `${base}.ts`,
          `${base}.tsx`,
          path.join(base, "index.ts"),
          path.join(base, "index.tsx"),
        ];
        if (!candidates.includes(targetPath)) continue;
        for (const entry of this.namedImports(file, specifier))
          if (entry.imported === name && entry.declaration === statement)
            result.push({
              file,
              local: entry.local,
              uses: this.references(entry.specifier.name),
            });
      }
    return result;
  }

  /** The module specifier `from` uses to import `target`, without its extension. */
  specifierFor(from: TS.SourceFile, target: TS.SourceFile) {
    const relative = path
      .relative(path.dirname(from.fileName), target.fileName)
      .split(path.sep)
      .join("/")
      .replace(/(?:\/index)?\.tsx?$/, "");
    return relative.startsWith(".") ? relative : `./${relative}`;
  }

  removeImport(entry: NamedImport) {
    this.importPlan(entry.declaration.getSourceFile()).remove.add(
      entry.specifier,
    );
  }

  addImport(
    file: TS.SourceFile,
    module: string,
    name: string,
    typeOnly = false,
  ) {
    const plan = this.importPlan(file);
    const names = plan.add.get(module) ?? new Map<string, boolean>();
    names.set(name, (names.get(name) ?? true) && typeOnly);
    plan.add.set(module, names);
  }

  /** Adds a top-level statement right after the file's imports, once they are settled. */
  insertAfterImports(file: TS.SourceFile, statement: string) {
    this.importPlan(file).after.push(statement);
  }

  private importPlan(file: TS.SourceFile) {
    let plan = this.importPlans.get(file);
    if (!plan) {
      plan = { remove: new Set(), add: new Map(), after: [] };
      this.importPlans.set(file, plan);
    }
    return plan;
  }

  private flushImports() {
    const ts = this.ts;
    for (const [file, plan] of this.importPlans) {
      const quote = /^\s*import[^;]*?(['"])/m.exec(file.text)?.[1] ?? '"';
      const semicolon = file.statements.some(
        (statement) =>
          ts.isImportDeclaration(statement) &&
          statement.getText(file).endsWith(";"),
      )
        ? ";"
        : "";
      const touched = new Map<TS.ImportDeclaration, string[]>();
      const keep = (declaration: TS.ImportDeclaration) => {
        let names = touched.get(declaration);
        if (!names) {
          const bindings = declaration.importClause?.namedBindings;
          names =
            bindings && ts.isNamedImports(bindings)
              ? bindings.elements
                  .filter((element) => !plan.remove.has(element))
                  .map((element) => element.getText(file))
              : [];
          touched.set(declaration, names);
        }
        return names;
      };
      for (const specifier of plan.remove)
        keep(specifier.parent.parent.parent as TS.ImportDeclaration);
      const created: string[] = [];
      for (const [module, names] of plan.add) {
        const target = file.statements.find(
          (statement): statement is TS.ImportDeclaration =>
            ts.isImportDeclaration(statement) &&
            ts.isStringLiteral(statement.moduleSpecifier) &&
            statement.moduleSpecifier.text === module &&
            !statement.importClause?.isTypeOnly &&
            !statement.importClause?.name &&
            Boolean(statement.importClause?.namedBindings) &&
            ts.isNamedImports(statement.importClause!.namedBindings!),
        );
        const existing = new Set(
          this.namedImports(file, module)
            .filter((entry) => !plan.remove.has(entry.specifier))
            .map((entry) => entry.local),
        );
        const fresh = [...names]
          .filter(([name]) => !existing.has(name))
          .map(([name, typeOnly]) => (typeOnly ? `type ${name}` : name));
        if (!fresh.length) continue;
        if (target) keep(target).push(...fresh);
        else
          created.push(
            `import { ${fresh.join(", ")} } from ${quote}${module}${quote}${semicolon}`,
          );
      }
      const emptied = new Set(
        [...touched]
          .filter(
            ([declaration, names]) =>
              !names.length && !declaration.importClause?.name,
          )
          .map(([declaration]) => declaration),
      );
      for (const [declaration, names] of touched) {
        if (emptied.has(declaration)) continue;
        const bindings = declaration.importClause!
          .namedBindings as TS.NamedImports;
        const multiline = bindings.getText(file).includes("\n");
        const indent = multiline
          ? (/\n([ \t]*)\S/.exec(bindings.getText(file))?.[1] ?? "  ")
          : "";
        this.replace(
          bindings,
          !names.length
            ? "{}"
            : multiline
              ? `{\n${names.map((name) => `${indent}${name},`).join("\n")}\n}`
              : `{ ${names.join(", ")} }`,
        );
      }
      const kept = file.statements.filter(
        (statement): statement is TS.ImportDeclaration =>
          ts.isImportDeclaration(statement) && !emptied.has(statement),
      );
      const isPackage = (text: string) => !/from ['"]\./.test(text);
      const [reused, ...rest] = emptied;
      // New package imports take the place of a declaration this migration emptied.
      const packageImports = created.filter(isPackage);
      const replacing = reused && packageImports.length > 0;
      if (replacing) this.replace(reused, packageImports.join("\n"));
      for (const declaration of replacing ? rest : emptied)
        this.removeNode(declaration);
      for (const text of replacing
        ? created.filter((each) => !isPackage(each))
        : created) {
        const anchors = isPackage(text)
          ? kept.filter((statement) => isPackage(statement.getText(file)))
          : kept;
        const last = anchors[anchors.length - 1] ?? kept[kept.length - 1];
        if (last) this.insert(file, last.getEnd(), `\n${text}`);
        else if (replacing) this.insert(file, reused.getEnd(), `\n${text}`);
        else this.insert(file, 0, `${text}\n`);
      }
      const settled = kept[kept.length - 1] ?? (replacing ? reused : undefined);
      for (const statement of plan.after)
        if (settled) this.insert(file, settled.getEnd(), `\n\n${statement}`);
        else this.insert(file, 0, `${statement}\n\n`);
    }
    this.importPlans.clear();
  }

  /** Applies this migration's edits to the shared texts; returns the files it changed. */
  commit(): string[] {
    this.flushImports();
    this.flushAttributes();
    const changed: string[] = [];
    for (const [file, all] of this.edits) {
      const edits = [
        ...new Map(
          all.map((edit) => [`${edit.start}:${edit.end}:${edit.text}`, edit]),
        ).values(),
      ];
      const spans = edits.filter((edit) => edit.end > edit.start);
      // An edit inside text another edit rewrites is moot; the outer edit wins.
      const absorbed = (edit: Edit) =>
        spans.some(
          (span) =>
            span !== edit &&
            span.start <= edit.start &&
            edit.end <= span.end &&
            (edit.end > edit.start
              ? span.start < edit.start ||
                edit.end < span.end ||
                (!span.text && Boolean(edit.text))
              : span.start < edit.start && edit.end < span.end),
        );
      const ordered = edits
        .filter((edit) => !absorbed(edit))
        // Insertions at one position keep the order they were made in.
        .sort(
          (a, b) =>
            b.start - a.start ||
            b.end - a.end ||
            edits.indexOf(b) - edits.indexOf(a),
        );
      for (let index = 1; index < ordered.length; index++)
        if (ordered[index].end > ordered[index - 1].start)
          throw new Error(
            `${this.migration.id} produced overlapping edits in ${path.relative(this.cwd, file)}.`,
          );
      const before = this.texts.get(file)!;
      let text = before;
      for (const edit of ordered)
        text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
      const layers = this.history.get(file) ?? [];
      layers.push(
        ordered
          .map(({ start, end, text }) => ({ start, end, length: text.length }))
          .reverse(),
      );
      const leading = before.startsWith("\n")
        ? 0
        : /^\n*/.exec(text)![0].length;
      if (leading) {
        text = text.slice(leading);
        layers.push([{ start: 0, end: leading, length: 0 }]);
      }
      this.history.set(file, layers);
      if (text !== before) {
        this.texts.set(file, text);
        changed.push(path.relative(this.cwd, file).split(path.sep).join("/"));
      }
    }
    this.edits.clear();
    return changed;
  }
}

/** One SDK change, moved in every game that still has its old shape and a no-op elsewhere. */
export type GameMigration = {
  id: string;
  /** The stable release that removed the old shape; its prereleases come before it. */
  introducedIn: string;
  title: string;
  guide: string;
  apply(project: SourceProject): void;
};

export const migrationGuide = (anchor: string) =>
  `/docs/getting-started/migrating-legacy-games#${anchor}`;
