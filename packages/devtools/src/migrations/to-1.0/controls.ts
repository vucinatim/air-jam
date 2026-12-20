import type * as TS from "typescript";
import {
  GAME_DECLARATION_CALLS,
  migrationGuide,
  type GameMigration,
  type SourceProject,
} from "../source-project.js";

const GAME_DECLARATIONS = new Set(GAME_DECLARATION_CALLS);

/**
 * A Stick throws at runtime unless the game declares joystick input, and a joystick
 * game's phone is always landscape, so a viewport asking for another orientation throws.
 */
export const stickDeclaresJoystick: GameMigration = {
  id: "stick-declares-joystick",
  introducedIn: "1.0.0",
  title: "A game that renders a Stick declares joystick input",
  guide: migrationGuide("input-is-declared"),
  apply(project) {
    const { ts } = project;
    const sticks = jsxUses(project, "Stick");
    const declarations = project.files
      .filter((file) => !project.isTest(file))
      .flatMap((file) => modalityDeclarations(project, file));
    const [declaration] = declarations;
    const modalities =
      declarations.length === 1 &&
      ts.isArrayLiteralExpression(declaration.initializer) &&
      declaration.initializer.elements.every(ts.isStringLiteral)
        ? declaration.initializer
        : undefined;
    const declared = modalities?.elements.some(
      (element) => (element as TS.StringLiteral).text === "joystick",
    );
    if (!declared && !sticks.length) return;
    const orientations = jsxUses(project, "SurfaceViewport").flatMap((tag) =>
      attributesOf(tag).filter(
        (attribute) =>
          ts.isJsxAttribute(attribute) &&
          attribute.name.getText() === "orientation" &&
          !(
            attribute.initializer &&
            ts.isStringLiteral(attribute.initializer) &&
            attribute.initializer.text === "landscape"
          ),
      ),
    );
    for (const orientation of orientations)
      project.decide(
        orientation,
        `${declared ? "This game declares 'joystick' input" : "This controller renders a Stick, which needs 'joystick' input"}, and joystick games always use a landscape phone, so a SurfaceViewport asking for another orientation throws. Decide how this screen lays out in landscape, then remove its orientation.`,
      );
    if (declared || !sticks.length) return;
    if (!modalities) {
      project.decide(
        sticks[0],
        "This controller renders a Stick, which requires 'joystick' in the game's metadata inputModalities. Add it where the metadata declares its input modalities.",
      );
      return;
    }
    const file = modalities.getSourceFile();
    const last = modalities.elements[modalities.elements.length - 1];
    const quote = last ? last.getText(file)[0] : '"';
    if (last) project.insert(file, last.getEnd(), `, ${quote}joystick${quote}`);
    else project.replace(modalities, `[${quote}joystick${quote}]`);
    project.note(
      "Declared 'joystick' input because the controller renders a Stick; joystick games get a landscape phone controller.",
      modalities,
    );
  },
};

/** Tags of an @air-jam/sdk/ui component rendered outside tests. */
function jsxUses(project: SourceProject, name: string) {
  const { ts } = project;
  return project.files
    .filter((file) => !project.isTest(file))
    .flatMap((file) =>
      project
        .importedReferences(file, ["@air-jam/sdk/ui"], name)
        .flatMap(({ uses }) => uses)
        .filter(
          (use) =>
            (ts.isJsxOpeningElement(use.parent) ||
              ts.isJsxSelfClosingElement(use.parent)) &&
            use.parent.tagName === use,
        ),
    );
}

const attributesOf = (tag: TS.Identifier) =>
  (tag.parent as TS.JsxOpeningElement | TS.JsxSelfClosingElement).attributes
    .properties as readonly TS.JsxAttributeLike[];

/** `inputModalities` in the metadata Air Jam reads: defineAirJamGameMetadata's, or the game declaration's own. */
function modalityDeclarations(project: SourceProject, file: TS.SourceFile) {
  const { ts } = project;
  const found: TS.PropertyAssignment[] = [];
  const metadataOf = (call: TS.CallExpression) => {
    const callee = project.sdkPath(call.expression);
    const argument = call.arguments[0];
    if (!argument || !ts.isObjectLiteralExpression(argument)) return undefined;
    if (callee === "defineAirJamGameMetadata") return argument;
    if (!callee || !GAME_DECLARATIONS.has(callee)) return undefined;
    const metadata = argument.properties.find(
      (property): property is TS.PropertyAssignment =>
        ts.isPropertyAssignment(property) &&
        ts.isIdentifier(property.name) &&
        property.name.text === "metadata",
    )?.initializer;
    return metadata && ts.isObjectLiteralExpression(metadata)
      ? metadata
      : undefined;
  };
  const visit = (node: TS.Node) => {
    if (ts.isCallExpression(node)) {
      const metadata = metadataOf(node);
      const modalities = metadata?.properties.find(
        (property): property is TS.PropertyAssignment =>
          ts.isPropertyAssignment(property) &&
          ts.isIdentifier(property.name) &&
          property.name.text === "inputModalities",
      );
      if (modalities) found.push(modalities);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}
