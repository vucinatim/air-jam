import type * as TS from "typescript";
import {
  migrationGuide,
  type GameMigration,
  type SourceProject,
} from "../source-project.js";

const SDK_AND_CORE = ["@air-jam/sdk", "@air-jam/sdk/core"];
const RETIRED_LOG_EVENTS = new Set([
  "server:controllerJoined",
  "server:controllerLeft",
  "server:controllerDisconnected",
  "server:playerUpdated",
  "server:state",
  "server:input",
  "airjam:action_rpc",
]);

const properties = (ts: typeof TS, literal: TS.ObjectLiteralExpression) => {
  const result = new Map<string, TS.ObjectLiteralElementLike>();
  for (const property of literal.properties)
    if (
      property.name &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
    )
      result.set(property.name.text, property);
  return result;
};

const objectLiterals = (ts: typeof TS, file: TS.SourceFile) => {
  const found: TS.ObjectLiteralExpression[] = [];
  const visit = (node: TS.Node) => {
    if (ts.isObjectLiteralExpression(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
};

/** Version 3 logs carry room events; empty logs and expectations move, recorded entries never do. */
export const inputLogVersion3: GameMigration = {
  id: "input-log-version-3",
  introducedIn: "1.0.0",
  title: "Input logs are version 3",
  guide: migrationGuide("settings-are-declared"),
  apply(project) {
    const { ts } = project;
    for (const file of project.files) {
      const logImports = ["AirJamInputLog", "replayAirJamInputLog"].flatMap(
        (name) => project.importedReferences(file, SDK_AND_CORE, name),
      );
      if (!logImports.length) continue;
      const logTyped = new Set(
        logImports
          .filter(({ entry }) => entry.imported === "AirJamInputLog")
          .flatMap(({ uses }) => uses)
          .map((use) => use.parent)
          .filter(ts.isTypeReferenceNode)
          .map((reference) => reference.parent)
          .filter(ts.isVariableDeclaration)
          .map((declaration) => declaration.name)
          .filter(ts.isIdentifier)
          .map((name) => project.checker.getSymbolAtLocation(name)),
      );
      for (const literal of objectLiterals(ts, file)) {
        const version = properties(ts, literal).get("version");
        if (
          !version ||
          !ts.isPropertyAssignment(version) ||
          !ts.isNumericLiteral(version.initializer) ||
          !["1", "2"].includes(version.initializer.text)
        )
          continue;
        const entries = properties(ts, literal).get("entries");
        if (entries) {
          if (
            ts.isPropertyAssignment(entries) &&
            ts.isArrayLiteralExpression(entries.initializer) &&
            entries.initializer.elements.length === 0
          )
            project.replace(version.initializer, "3");
          else
            project.decide(
              literal,
              `This input log was recorded as version ${version.initializer.text}. Version 3 logs carry room events instead of Socket.IO events, so record it again; changing only its version is not a conversion.`,
            );
          continue;
        }
        if (expectsLog(project, literal, logTyped))
          project.replace(version.initializer, "3");
      }
      const visit = (node: TS.Node) => {
        if (ts.isStringLiteral(node)) {
          if (node.text === "airjam:settings")
            project.replace(
              node,
              node.getText(file).replace("airjam:settings", "settings"),
            );
          else if (RETIRED_LOG_EVENTS.has(node.text))
            project.decide(
              node,
              `Version 3 logs have no "${node.text}" event: room events are seat, left, input, runtime, action and settings. Decide which of them this check means.`,
            );
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
  },
};

/** `expect(log).toMatchObject({ version: 2, ... })` on a value typed as an input log. */
function expectsLog(
  project: SourceProject,
  literal: TS.ObjectLiteralExpression,
  logTyped: Set<TS.Symbol | undefined>,
) {
  const { ts } = project;
  const matcher = literal.parent;
  if (
    !ts.isCallExpression(matcher) ||
    !ts.isPropertyAccessExpression(matcher.expression)
  )
    return false;
  const expectation = matcher.expression.expression;
  if (
    !ts.isCallExpression(expectation) ||
    !ts.isIdentifier(expectation.expression) ||
    expectation.expression.text !== "expect"
  )
    return false;
  const subject = expectation.arguments[0];
  if (!subject) return false;
  if (ts.isIdentifier(subject))
    return logTyped.has(project.checker.getSymbolAtLocation(subject));
  return (
    ts.isCallExpression(subject) &&
    ts.isPropertyAccessExpression(subject.expression) &&
    subject.expression.name.text === "inputLog"
  );
}

export const recordingAlwaysOn: GameMigration = {
  id: "recording-always-on",
  introducedIn: "1.0.0",
  title: "Host runtimes always record their input log",
  guide: migrationGuide("settings-are-declared"),
  apply(project) {
    const { ts } = project;
    for (const file of project.files)
      for (const literal of objectLiterals(ts, file)) {
        const call = literal.parent;
        if (
          !ts.isCallExpression(call) ||
          call.arguments[1] !== literal ||
          !ts.isPropertyAccessExpression(call.expression) ||
          call.expression.name.text !== "createHostRuntime"
        )
          continue;
        const record = properties(ts, literal).get("record");
        if (!record) continue;
        if (
          ts.isPropertyAssignment(record) &&
          record.initializer.kind === ts.SyntaxKind.TrueKeyword
        )
          project.removeListElement(record, literal.properties);
        else
          project.decide(
            record,
            "Host runtimes now always record their input log and the record option is gone. Decide what this code relied on when recording was off.",
          );
      }
  },
};

/** Old snapshot contexts had no players, so an empty list keeps what the contract could see. */
export const snapshotKnowsPlayers: GameMigration = {
  id: "snapshot-knows-players",
  introducedIn: "1.0.0",
  title: "Agent snapshot contexts list players",
  guide: migrationGuide("the-game-is-declared-in-core"),
  apply(project) {
    const { ts } = project;
    for (const file of project.files)
      for (const literal of objectLiterals(ts, file)) {
        const call = literal.parent;
        if (
          !ts.isCallExpression(call) ||
          call.arguments[0] !== literal ||
          !ts.isPropertyAccessExpression(call.expression) ||
          call.expression.name.text !== "projectSnapshot"
        )
          continue;
        const keys = properties(ts, literal);
        if (
          keys.has("controllerId") &&
          keys.has("stores") &&
          !keys.has("players")
        )
          project.appendProperties(literal, ["players: []"]);
      }
  },
};
