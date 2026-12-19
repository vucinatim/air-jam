import type * as TS from "typescript";
import { migrationGuide, type GameMigration } from "../source-project.js";

const UI = ["@air-jam/sdk/ui"];

/** A Stick throws at runtime unless the game declares joystick input. */
export const stickDeclaresJoystick: GameMigration = {
  id: "stick-declares-joystick",
  introducedIn: "1.0.0",
  title: "A game that renders a Stick declares joystick input",
  guide: migrationGuide("input-is-declared"),
  apply(project) {
    const { ts } = project;
    const sticks = project.files
      .filter((file) => !project.isTest(file))
      .flatMap((file) =>
        project
          .importedReferences(file, UI, "Stick")
          .flatMap(({ uses }) => uses)
          .filter(
            (use) =>
              (ts.isJsxOpeningElement(use.parent) ||
                ts.isJsxSelfClosingElement(use.parent)) &&
              use.parent.tagName === use,
          ),
      );
    if (!sticks.length) return;
    const declarations: TS.PropertyAssignment[] = [];
    for (const file of project.files) {
      if (project.isTest(file)) continue;
      const visit = (node: TS.Node) => {
        if (
          ts.isPropertyAssignment(node) &&
          ts.isIdentifier(node.name) &&
          node.name.text === "inputModalities"
        )
          declarations.push(node);
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    const [declaration] = declarations;
    const modalities =
      declarations.length === 1 &&
      ts.isArrayLiteralExpression(declaration.initializer)
        ? declaration.initializer
        : undefined;
    if (!modalities || !modalities.elements.every(ts.isStringLiteral)) {
      project.decide(
        sticks[0],
        "This controller renders a Stick, which requires 'joystick' in the game's metadata inputModalities. Add it where the metadata declares its input modalities.",
      );
      return;
    }
    if (
      modalities.elements.some(
        (element) => (element as TS.StringLiteral).text === "joystick",
      )
    )
      return;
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
