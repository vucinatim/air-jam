import path from "node:path";
import type * as TS from "typescript";
import {
  migrationGuide,
  type GameMigration,
  type SourceProject,
} from "../source-project.js";

const DECLARATION_KEYS = new Set([
  "metadata",
  "controllerPath",
  "stores",
  "simulation",
  "settings",
  "assets",
  "prefabs",
  "theme",
  "input",
  "inputBindings",
  "agent",
  "testing",
]);
const APP_OPTION_KEYS = ["runtime", "errorBoundary"];
const APP_MEMBERS = new Set(["Host", "Controller", "paths", "session"]);
const FRAMEWORK_MODULES = new Set([
  "react",
  "react-dom",
  "react/jsx-runtime",
  "@air-jam/sdk",
  "@air-jam/sdk/ui",
]);

/**
 * The game is declared framework-free in core and bound to React in app.tsx:
 * `createAirJamApp({ runtime, ...game })` becomes `defineAirJamGame({ ...game })`
 * plus `createAirJamApp(airjam, { runtime })` where the host and controller render.
 */
export const gameDeclaredInCore: GameMigration = {
  id: "game-declared-in-core",
  introducedIn: "1.0.0",
  title: "The game is declared in core and bound in app.tsx",
  guide: migrationGuide("the-game-is-declared-in-core"),
  apply(project) {
    const config = project.configFile();
    if (!config) return;
    const { ts } = project;
    const [found, ...more] = project
      .importedReferences(config, ["@air-jam/sdk"], "createAirJamApp")
      .flatMap(({ entry, uses }) => uses.map((use) => ({ entry, use })));
    if (!found) return;
    if (more.length) {
      project.decide(
        found.use,
        "Declare the game with exactly one createAirJamApp call in airjam.config.ts.",
      );
      return;
    }
    const call = found.use.parent;
    const variable = call.parent;
    if (
      !ts.isCallExpression(call) ||
      call.expression !== found.use ||
      call.arguments.length !== 1 ||
      !ts.isObjectLiteralExpression(call.arguments[0]) ||
      !ts.isVariableDeclaration(variable) ||
      !ts.isIdentifier(variable.name)
    ) {
      project.decide(
        found.use,
        "Move this game's createAirJamApp options into defineAirJamGame from @air-jam/sdk/core, and bind it in app.tsx with createAirJamApp(airjam, { runtime }).",
      );
      return;
    }
    const literal = call.arguments[0];
    const options = new Map<string, TS.PropertyAssignment>();
    let valid = true;
    for (const property of literal.properties) {
      const name =
        (ts.isPropertyAssignment(property) ||
          ts.isShorthandPropertyAssignment(property)) &&
        (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
          ? property.name.text
          : undefined;
      if (name && APP_OPTION_KEYS.includes(name)) {
        if (ts.isPropertyAssignment(property)) options.set(name, property);
        else {
          valid = false;
          project.decide(
            property,
            `Write ${name} as an explicit property so it can move to createAirJamApp in app.tsx.`,
          );
        }
      } else if (!name || !DECLARATION_KEYS.has(name)) {
        valid = false;
        project.decide(
          property,
          "defineAirJamGame has no such field. Decide where this belongs in the 1.0 declaration.",
        );
      } else if (
        name === "testing" &&
        ts.isPropertyAssignment(property) &&
        !ts.isStringLiteralLike(property.initializer)
      ) {
        project.decide(
          property,
          "testing is now the relative path of a development module that exports `testing = defineAirJamTesting(...)`.",
        );
      } else if (
        name === "input" &&
        ts.isPropertyAssignment(property) &&
        ts.isObjectLiteralExpression(property.initializer)
      ) {
        project.decide(
          property,
          "Input is declared with defineAirJamInput controls now, not a schema; the simulation reads them in each step.",
          migrationGuide("input-is-declared"),
        );
      }
    }
    if (!valid) return;

    const exported = variable.name;
    const users = project.importers(config, exported.text);
    const needsApp = users.filter(({ uses }) =>
      uses.some(
        (use) =>
          ts.isPropertyAccessExpression(use.parent) &&
          APP_MEMBERS.has(use.parent.name.text),
      ),
    );
    if (needsApp.length !== 1) {
      project.decide(
        call,
        needsApp.length
          ? `Host and controller render from ${needsApp.map(({ file }) => project.relative(file)).join(", ")}. Bind the declaration once with createAirJamApp(airjam, { runtime }) and share that app.`
          : "Bind the declaration where the host and controller render, with createAirJamApp(airjam, { runtime }) from @air-jam/sdk.",
      );
      return;
    }
    const [{ file: appFile, local, uses }] = needsApp;
    const appName = ["app", "airJamApp"].find(
      (name) => !topLevelNames(ts, appFile).has(name),
    );
    if (!appName) {
      project.decide(
        uses[0],
        "Name the binding of createAirJamApp(airjam, { runtime }) in this file.",
      );
      return;
    }

    const carried = carriedImports(project, config, [...options.values()]);
    if (!carried) return;
    for (const property of options.values())
      project.removeListElement(property, literal.properties);
    project.replace(found.use, "defineAirJamGame");
    project.removeImport(found.entry);
    project.addImport(config, "@air-jam/sdk/core", "defineAirJamGame");
    project.addImport(appFile, "@air-jam/sdk", "createAirJamApp");
    for (const { entry, onlyMoved } of carried) {
      if (onlyMoved) project.removeImport(entry);
      project.addImport(
        appFile,
        entry.declaration.moduleSpecifier.getText(config).slice(1, -1),
        entry.imported,
      );
    }
    const optionText = [...options]
      .map(
        ([name, property]) =>
          `${name}: ${property.initializer.getText(config)}`,
      )
      .join(", ");
    project.insertAfterImports(
      appFile,
      `const ${appName} = createAirJamApp(${local}${optionText ? `, { ${optionText} }` : ""});`,
    );
    for (const use of uses)
      if (
        ts.isPropertyAccessExpression(use.parent) &&
        APP_MEMBERS.has(use.parent.name.text)
      )
        project.replace(use, appName);
    checkFrameworkFree(
      project,
      [config],
      new Set([
        found.entry.specifier,
        ...carried
          .filter(({ onlyMoved }) => onlyMoved)
          .map(({ entry }) => entry.specifier),
      ]),
    );
  },
};

function topLevelNames(ts: typeof TS, file: TS.SourceFile) {
  const names = new Set<string>();
  for (const statement of file.statements) {
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
    if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement)) &&
      statement.name
    )
      names.add(statement.name.text);
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.name) names.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements) names.add(element.name.text);
      if (bindings && ts.isNamespaceImport(bindings))
        names.add(bindings.name.text);
    }
  }
  return names;
}

/** Imports the moved options use; a local declaration cannot move with them. */
function carriedImports(
  project: SourceProject,
  config: TS.SourceFile,
  moved: TS.PropertyAssignment[],
) {
  const { ts, checker } = project;
  const inside = (node: TS.Node) =>
    moved.some(
      (property) => property.pos <= node.pos && node.end <= property.end,
    );
  const carried = new Map<TS.ImportSpecifier, TS.ImportSpecifier>();
  let movable = true;
  const visit = (node: TS.Node) => {
    if (
      ts.isIdentifier(node) &&
      !(
        ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
      ) &&
      !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)
    ) {
      const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
      if (declaration && ts.isImportSpecifier(declaration))
        carried.set(declaration, declaration);
      else if (declaration && declaration.getSourceFile() === config) {
        movable = false;
        project.decide(
          node,
          `${node.text} is declared in airjam.config.ts; the runtime options move to app.tsx, so make it available there.`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const property of moved) visit(property.initializer);
  if (!movable) return undefined;
  const entries = [...carried.keys()].map((specifier) => {
    const declaration = specifier.parent.parent.parent as TS.ImportDeclaration;
    const module = (declaration.moduleSpecifier as TS.StringLiteral).text;
    const entry = project
      .namedImports(config, module)
      .find((each) => each.specifier === specifier)!;
    return {
      entry,
      onlyMoved: project.references(specifier.name).every(inside),
    };
  });
  const aliased = entries.find(
    ({ entry }) =>
      entry.local !== entry.imported ||
      entry.declaration.moduleSpecifier
        .getText(config)
        .slice(1, -1)
        .startsWith("."),
  );
  if (aliased) {
    project.decide(
      aliased.entry.specifier,
      `Make ${aliased.entry.local} available in app.tsx for the runtime options that move there.`,
    );
    return undefined;
  }
  return entries;
}

/** The declaration's import graph must not reach React, the SDK root, TSX or CSS. */
export function checkFrameworkFree(
  project: SourceProject,
  roots: TS.SourceFile[],
  leaving: Set<TS.ImportSpecifier> = new Set(),
) {
  const { ts } = project;
  const byPath = new Map(
    project.files.map((file) => [path.resolve(file.fileName), file]),
  );
  const seen = new Set<TS.SourceFile>();
  const walk = (file: TS.SourceFile) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const statement of file.statements) {
      if (
        !(
          ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)
        ) ||
        !statement.moduleSpecifier ||
        !ts.isStringLiteral(statement.moduleSpecifier)
      )
        continue;
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        if (clause?.isTypeOnly) continue;
        const bindings = clause?.namedBindings;
        if (
          clause &&
          !clause.name &&
          bindings &&
          ts.isNamedImports(bindings) &&
          bindings.elements.every(
            (element) => element.isTypeOnly || leaving.has(element),
          )
        )
          continue;
      } else if (statement.isTypeOnly) continue;
      const module = statement.moduleSpecifier.text;
      if (FRAMEWORK_MODULES.has(module) || /\.(?:tsx|css)$/.test(module)) {
        project.decide(
          statement,
          `AJ_DECLARATION_NOT_FRAMEWORK_FREE: the game's declaration imports ${module} through ${project.relative(file)}. Keep airjam.config.ts and what it imports free of React, the SDK root, TSX and CSS.`,
        );
        continue;
      }
      if (!module.startsWith(".")) continue;
      const base = path.resolve(path.dirname(file.fileName), module);
      const next = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        path.join(base, "index.ts"),
        path.join(base, "index.tsx"),
      ]
        .map((candidate) => byPath.get(candidate))
        .find(Boolean);
      if (next?.fileName.endsWith(".tsx"))
        project.decide(
          statement,
          `AJ_DECLARATION_NOT_FRAMEWORK_FREE: the game's declaration imports TSX module ${module} through ${project.relative(file)}. Keep airjam.config.ts and what it imports free of React, the SDK root, TSX and CSS.`,
        );
      else if (next) walk(next);
    }
  };
  for (const root of roots) walk(root);
}
