import type * as TS from "typescript";
import {
  GAME_DECLARATION_CALLS,
  migrationGuide,
  type GameMigration,
  type SourceProject,
} from "../source-project.js";

const RETIRED_LOG_EVENTS = new Set([
  "server:controllerJoined",
  "server:controllerLeft",
  "server:controllerDisconnected",
  "server:playerUpdated",
  "server:state",
  "server:input",
  "airjam:action_rpc",
]);
const MATCHERS = new Set([
  "toMatchObject",
  "toEqual",
  "toStrictEqual",
  "toContainEqual",
]);
const COMPARISONS = new Set(["===", "!==", "==", "!="]);

// Whole paths of Air Jam's own return shapes; a path that merely ends like one is the game's.
const HOST_RUNTIME_FACTORIES = new Set(
  GAME_DECLARATION_CALLS.map((call) => `${call}().createHostRuntime`),
);
const LOGS = new Set([
  "AirJamInputLog",
  ...["replayAirJamInputLog()", "openAirJamReplay()", "AirJamReplay"].map(
    (replay) => `${replay}.runtime.inputLog()`,
  ),
  ...[...HOST_RUNTIME_FACTORIES].map((factory) => `${factory}().inputLog()`),
]);
const SNAPSHOT_PROJECTION = "defineAirJamAgentContract().projectSnapshot";

const isLog = (path: string | undefined) =>
  path !== undefined && LOGS.has(path);
const isEntries = (path: string | undefined) =>
  Boolean(path?.endsWith(".entries")) &&
  isLog(path!.slice(0, -".entries".length));
const isEntry = (path: string | undefined) =>
  path === "AirJamInputLogEntry" ||
  (Boolean(path?.endsWith("[]")) && isEntries(path!.slice(0, -2)));
const isEvent = (path: string | undefined) =>
  path === "AirJamInputLogEvent" ||
  (Boolean(path?.endsWith(".event")) &&
    isEntry(path!.slice(0, -".event".length)));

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

const unwrap = (ts: typeof TS, node: TS.Expression): TS.Expression =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node)
    ? unwrap(ts, node.expression)
    : node;

/** The object literal an expression is, or that a const it names was initialised with. */
function literalOf(project: SourceProject, node: TS.Expression | undefined) {
  const { ts } = project;
  if (!node) return undefined;
  const value = unwrap(ts, node);
  if (ts.isObjectLiteralExpression(value)) return value;
  if (!ts.isIdentifier(value)) return undefined;
  const declaration =
    project.checker.getSymbolAtLocation(value)?.valueDeclaration;
  return declaration &&
    ts.isVariableDeclaration(declaration) &&
    declaration.parent.flags & ts.NodeFlags.Const &&
    declaration.initializer &&
    ts.isObjectLiteralExpression(unwrap(ts, declaration.initializer))
    ? (unwrap(ts, declaration.initializer) as TS.ObjectLiteralExpression)
    : undefined;
}

/** `expect(subject).toEqual(expected)`: the subject's SDK path and the expected value. */
function expectation(project: SourceProject, call: TS.CallExpression) {
  const { ts } = project;
  const matcher = call.expression;
  if (
    !ts.isPropertyAccessExpression(matcher) ||
    !MATCHERS.has(matcher.name.text) ||
    !ts.isCallExpression(matcher.expression) ||
    !ts.isIdentifier(matcher.expression.expression) ||
    matcher.expression.expression.text !== "expect" ||
    !matcher.expression.arguments[0] ||
    !call.arguments[0]
  )
    return undefined;
  return {
    subject: project.sdkPath(matcher.expression.arguments[0]),
    expected: unwrap(ts, call.arguments[0]),
  };
}

/** Input logs and their events, found only where the value is proven to be Air Jam's input log. */
function inputLogUses(project: SourceProject, file: TS.SourceFile) {
  const { ts } = project;
  const logs = new Set<TS.ObjectLiteralExpression>();
  const events = new Set<TS.StringLiteral>();
  const entryLiteral = (node: TS.Expression) => {
    const literal = unwrap(ts, node);
    if (!ts.isObjectLiteralExpression(literal)) return;
    const event = properties(ts, literal).get("event");
    if (
      event &&
      ts.isPropertyAssignment(event) &&
      ts.isStringLiteral(event.initializer)
    )
      events.add(event.initializer);
  };
  const visit = (node: TS.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = project.sdkPath(node.expression);
      if (callee === "replayAirJamInputLog" || callee === "openAirJamReplay") {
        const log = literalOf(project, node.arguments[1]);
        if (log) logs.add(log);
      }
      const expected = expectation(project, node);
      if (expected) {
        const { subject, expected: value } = expected;
        if (isLog(subject) && ts.isObjectLiteralExpression(value))
          logs.add(value);
        else if (isEntries(subject) && ts.isArrayLiteralExpression(value))
          value.elements.forEach(entryLiteral);
        else if (isEntries(subject) || isEntry(subject)) entryLiteral(value);
      }
    } else if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      isLog(project.sdkTypePath(node.type))
    ) {
      const log = literalOf(project, node.initializer);
      if (log) logs.add(log);
    } else if (
      (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) &&
      isLog(project.sdkTypePath(node.type))
    ) {
      const log = literalOf(project, node.expression);
      if (log) logs.add(log);
    } else if (
      ts.isBinaryExpression(node) &&
      COMPARISONS.has(node.operatorToken.getText(file))
    ) {
      const [literal, other] = ts.isStringLiteral(node.right)
        ? [node.right, node.left]
        : [node.left, node.right];
      if (ts.isStringLiteral(literal) && isEvent(project.sdkPath(other)))
        events.add(literal);
    } else if (
      ts.isSwitchStatement(node) &&
      isEvent(project.sdkPath(node.expression))
    ) {
      for (const clause of node.caseBlock.clauses)
        if (ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression))
          events.add(clause.expression);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { logs, events };
}

/** Version 3 logs carry room events; empty logs and expectations move, recorded entries never do. */
export const inputLogVersion3: GameMigration = {
  id: "input-log-version-3",
  introducedIn: "1.0.0",
  title: "Input logs are version 3",
  guide: migrationGuide("settings-are-declared"),
  apply(project) {
    const { ts } = project;
    for (const file of project.files) {
      const { logs, events } = inputLogUses(project, file);
      for (const log of logs) {
        const version = properties(ts, log).get("version");
        if (
          !version ||
          !ts.isPropertyAssignment(version) ||
          !ts.isNumericLiteral(version.initializer) ||
          !["1", "2"].includes(version.initializer.text)
        )
          continue;
        const entries = properties(ts, log).get("entries");
        if (
          !entries ||
          (ts.isPropertyAssignment(entries) &&
            ts.isArrayLiteralExpression(entries.initializer) &&
            entries.initializer.elements.length === 0)
        )
          project.replace(version.initializer, "3");
        else
          project.decide(
            log,
            `This input log was recorded as version ${version.initializer.text}. Version 3 logs carry room events instead of Socket.IO events, so record it again; changing only its version is not a conversion.`,
          );
      }
      for (const event of events) {
        if (event.text === "airjam:settings")
          project.replace(
            event,
            event.getText(file).replace("airjam:settings", "settings"),
          );
        else if (RETIRED_LOG_EVENTS.has(event.text))
          project.decide(
            event,
            `Version 3 logs have no "${event.text}" event: room events are seat, left, input, runtime, action and settings. Decide which of them this check means.`,
          );
      }
    }
  },
};

export const recordingAlwaysOn: GameMigration = {
  id: "recording-always-on",
  introducedIn: "1.0.0",
  title: "Host runtimes always record their input log",
  guide: migrationGuide("settings-are-declared"),
  apply(project) {
    const { ts } = project;
    for (const file of project.files) {
      const visit = (node: TS.Node) => {
        if (
          ts.isCallExpression(node) &&
          HOST_RUNTIME_FACTORIES.has(project.sdkPath(node.expression) ?? "")
        ) {
          const options = node.arguments[1] && unwrap(ts, node.arguments[1]);
          const record =
            options &&
            ts.isObjectLiteralExpression(options) &&
            properties(ts, options).get("record");
          if (
            record &&
            ts.isPropertyAssignment(record) &&
            record.initializer.kind === ts.SyntaxKind.TrueKeyword
          )
            project.removeListElement(
              record,
              (options as TS.ObjectLiteralExpression).properties,
            );
          else if (record)
            project.decide(
              record,
              "Host runtimes now always record their input log and the record option is gone. Decide what this code relied on when recording was off.",
            );
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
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
    for (const file of project.files) {
      const visit = (node: TS.Node) => {
        const context =
          ts.isCallExpression(node) &&
          node.arguments[0] &&
          unwrap(ts, node.arguments[0]);
        if (
          context &&
          ts.isObjectLiteralExpression(context) &&
          project.sdkPath((node as TS.CallExpression).expression) ===
            SNAPSHOT_PROJECTION
        ) {
          const keys = properties(ts, context);
          if (
            keys.has("controllerId") &&
            keys.has("stores") &&
            !keys.has("players")
          )
            project.appendProperties(context, ["players: []"]);
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
  },
};
