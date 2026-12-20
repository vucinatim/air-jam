import type * as TS from "typescript";
import {
  migrationGuide,
  type GameMigration,
  type SourceProject,
} from "../source-project.js";

const SDK = ["@air-jam/sdk"];
const SDK_AND_CORE = ["@air-jam/sdk", "@air-jam/sdk/core"];

export const reconnectingFromPlayers: GameMigration = {
  id: "reconnecting-from-players",
  introducedIn: "1.0.0",
  title: "Reconnecting players are read from players alone",
  guide: migrationGuide("removed-exports"),
  apply(project) {
    const { ts } = project;
    for (const file of project.files)
      for (const { uses } of project.importedReferences(
        file,
        SDK_AND_CORE,
        "getReconnectingPlayerIds",
      ))
        for (const use of uses) {
          const call = use.parent;
          if (!ts.isCallExpression(call) || call.expression !== use) continue;
          if (call.arguments.length === 2)
            project.edit(
              file,
              call.arguments[0].getEnd(),
              call.arguments[1].getEnd(),
              "",
            );
        }
  },
};

/** Old capture returned an encoded image; the SDK now encodes and hands the game a canvas to draw into. */
export const captureDrawsIntoCanvas: GameMigration = {
  id: "capture-draws-into-canvas",
  introducedIn: "1.0.0",
  title: "Host capture draws into the SDK's canvas",
  guide: migrationGuide("the-sdk-owns-the-loop"),
  apply(project) {
    const { ts } = project;
    for (const file of project.files) {
      const capture = project.importedReferences(
        file,
        SDK,
        "captureAgentCanvas",
      );
      const captureUses = new Set(capture.flatMap(({ uses }) => uses));
      const replaced = new Set<TS.Identifier>();
      for (const { uses } of project.importedReferences(
        file,
        SDK,
        "useHostAgentCapture",
      ))
        for (const use of uses) {
          const call = use.parent;
          if (!ts.isCallExpression(call) || call.expression !== use) continue;
          const callback = call.arguments[0];
          if (
            call.arguments.length !== 1 ||
            !callback ||
            !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))
          ) {
            project.decide(
              call,
              "Pass useHostAgentCapture one function that draws the game's canvas into the canvas it receives.",
            );
            continue;
          }
          if (callback.parameters.length === 2) continue;
          const old = oldCapture(project, callback, captureUses);
          if (!old) {
            project.decide(
              callback,
              "useHostAgentCapture now passes (canvas, options) and expects the game to draw into that canvas, returning whether it drew. Rewrite this capture to draw its render surface with drawAgentCanvas(surface, canvas, options).",
            );
            continue;
          }
          const names = identifierNames(ts, old.surface);
          const canvas = ["canvas", "image", "target"].find(
            (name) => !names.has(name),
          )!;
          const options = ["options", "captureOptions"].find(
            (name) => !names.has(name),
          )!;
          const draw = `drawAgentCanvas(${old.surface.getText(file)}, ${canvas}, ${options})`;
          const head = `(${canvas}, ${options}) =>`;
          const indent = project.indentOf(call);
          const bound = ts.isExpressionStatement(call.parent)
            ? "const captureFrame = "
            : "";
          // Wrap as the starter templates' formatter does when one line would be too long.
          if (`${indent}${bound}${use.text}(${head} ${draw});`.length <= 80)
            project.replace(callback, `${head} ${draw}`);
          else
            project.edit(
              file,
              callback.getStart(file),
              call.getEnd(),
              `${head}\n${indent}  ${draw},\n${indent})`,
            );
          replaced.add(old.callee);
          project.addImport(file, "@air-jam/sdk", "drawAgentCanvas");
          bindRenderedFrame(project, call);
        }
      for (const { entry, uses } of capture)
        if (uses.length && uses.every((use) => replaced.has(use)))
          project.removeImport(entry);
    }
  },
};

function oldCapture(
  project: SourceProject,
  callback: TS.ArrowFunction | TS.FunctionExpression,
  captureUses: Set<TS.Identifier>,
) {
  const { ts } = project;
  let body: TS.Node = callback.body;
  if (ts.isBlock(body)) {
    if (
      body.statements.length !== 1 ||
      !ts.isReturnStatement(body.statements[0])
    )
      return undefined;
    body = body.statements[0].expression ?? body;
  }
  if (
    !ts.isCallExpression(body) ||
    !ts.isIdentifier(body.expression) ||
    !captureUses.has(body.expression)
  )
    return undefined;
  const [surface, options, ...rest] = body.arguments;
  if (!surface || rest.length) return undefined;
  const parameter = callback.parameters[0];
  if (options) {
    if (
      !parameter ||
      !ts.isIdentifier(parameter.name) ||
      !ts.isIdentifier(options) ||
      options.text !== parameter.name.text
    )
      return undefined;
  } else if (parameter) return undefined;
  return { callee: body.expression, surface };
}

function identifierNames(ts: typeof TS, node: TS.Node) {
  const names = new Set<string>();
  const visit = (child: TS.Node) => {
    if (
      ts.isIdentifier(child) &&
      !(
        ts.isPropertyAccessExpression(child.parent) &&
        child.parent.name === child
      )
    )
      names.add(child.text);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return names;
}

/** Clip recordings draw a frame each time the game says it rendered one. */
function bindRenderedFrame(project: SourceProject, call: TS.CallExpression) {
  const { ts } = project;
  const file = call.getSourceFile();
  const statement = call.parent;
  const component = ts.findAncestor(call, ts.isFunctionLike);
  const body =
    component &&
    "body" in component &&
    component.body &&
    ts.isBlock(component.body)
      ? component.body
      : undefined;
  const frames = body
    ? project
        .importedReferences(file, SDK, "useSimulationFrame")
        .flatMap(({ uses }) => uses)
        .map((use) => use.parent)
        .filter(
          (frame): frame is TS.CallExpression =>
            ts.isCallExpression(frame) &&
            frame.parent.parent === body &&
            ts.isExpressionStatement(frame.parent),
        )
    : [];
  const callback = frames[0]?.arguments[0];
  const block =
    frames.length === 1 &&
    callback &&
    (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) &&
    ts.isBlock(callback.body)
      ? callback.body
      : undefined;
  const taken =
    body &&
    body.statements.some(
      (each) =>
        ts.isVariableStatement(each) &&
        each.declarationList.declarations.some(
          (declaration) =>
            ts.isIdentifier(declaration.name) &&
            declaration.name.text === "captureFrame",
        ),
    );
  if (!ts.isExpressionStatement(statement) || !block || taken) {
    project.note(
      "Snapshots capture as before. For clip recordings, call the function useHostAgentCapture returns after each frame the game draws.",
      call,
    );
    return;
  }
  project.insert(file, statement.getStart(file), "const captureFrame = ");
  const last = block.statements[block.statements.length - 1];
  const indent = last ? project.indentOf(last) : "  ";
  project.insert(
    file,
    last ? last.getEnd() : block.getStart(file) + 1,
    `\n${indent}captureFrame();`,
  );
}
