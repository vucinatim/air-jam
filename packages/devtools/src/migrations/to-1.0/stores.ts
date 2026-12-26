import type * as TS from "typescript";
import {
  migrationGuide,
  type GameMigration,
  type SourceProject,
} from "../source-project.js";
import { checkFrameworkFree } from "./game-declaration.js";

const HOOK_MEMBERS = new Set([
  "useActions",
  "useHostActionListener",
  "useLiveStateRef",
]);

/**
 * `createAirJamStore` returns a store object instead of a hook. Reads go through
 * `useAirJamStore(store, selector)`, actions through `store.actions`, and every
 * store is declared in the game.
 */
export const storesArePlainObjects: GameMigration = {
  id: "stores-are-plain-objects",
  introducedIn: "1.0.0",
  title: "Stores are plain objects, declared in the game",
  guide: migrationGuide("stores-are-plain-objects"),
  apply(project) {
    const { ts } = project;
    for (const file of project.files)
      for (const { uses } of project.importedReferences(
        file,
        ["@air-jam/sdk", "@air-jam/sdk/core"],
        "createAirJamStore",
      ))
        for (const use of uses) {
          const declaration = ts.findAncestor(use, ts.isVariableDeclaration);
          if (!declaration || !ts.isIdentifier(declaration.name)) continue;
          const store = declaration.name;
          const users = [
            { file, local: store.text, uses: project.references(store) },
            ...project.importers(file, store.text),
          ];
          const hookStyle = users.some(({ uses }) =>
            uses.some((reference) => isHookUse(ts, reference)),
          );
          if (!hookStyle) continue;
          for (const user of users)
            for (const reference of user.uses) rewriteUse(project, reference);
          declareStore(project, file, store);
          if (store.text.startsWith("use"))
            project.note(
              `${store.text} is a store object now, not a hook; a name without "use" will read better.`,
              store,
            );
        }
  },
};

function isHookUse(ts: typeof TS, reference: TS.Identifier) {
  const parent = reference.parent;
  if (ts.isCallExpression(parent) && parent.expression === reference)
    return true;
  return (
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === reference &&
    HOOK_MEMBERS.has(parent.name.text)
  );
}

function rewriteUse(project: SourceProject, reference: TS.Identifier) {
  const { ts } = project;
  const file = reference.getSourceFile();
  const parent = reference.parent;
  if (ts.isCallExpression(parent) && parent.expression === reference) {
    project.addImport(file, "@air-jam/sdk", "useAirJamStore");
    const [selector] = parent.arguments;
    if (selector)
      project.edit(
        file,
        reference.getStart(file),
        selector.getStart(file),
        `useAirJamStore(${reference.text}, `,
      );
    else project.replace(parent, `useAirJamStore(${reference.text})`);
    return;
  }
  if (!ts.isPropertyAccessExpression(parent) || parent.expression !== reference)
    return;
  const call = parent.parent;
  if (!HOOK_MEMBERS.has(parent.name.text)) return;
  if (!ts.isCallExpression(call) || call.expression !== parent) {
    project.decide(
      parent,
      `${reference.text}.${parent.name.text} is gone now that stores are plain objects; decide what this reference should be.`,
    );
    return;
  }
  switch (parent.name.text) {
    case "useActions":
      project.replace(call, `${reference.text}.actions`);
      return;
    case "useHostActionListener":
      project.addImport(file, "@air-jam/sdk", "useHostActionListener");
      project.edit(
        file,
        call.getStart(file),
        call.arguments.length
          ? call.arguments[0].getStart(file)
          : call.getEnd(),
        call.arguments.length
          ? `useHostActionListener(${reference.text}, `
          : `useHostActionListener(${reference.text})`,
      );
      return;
    case "useLiveStateRef": {
      const current = call.parent;
      if (
        ts.isPropertyAccessExpression(current) &&
        current.name.text === "current"
      )
        project.replace(current, `${reference.text}.getState()`);
      else
        project.decide(
          call,
          `useLiveStateRef is gone; ${reference.text}.getState() is always current. Decide how this ref is used.`,
        );
    }
  }
}

/** Reading an undeclared store throws, so the store joins the game's `stores`. */
function declareStore(
  project: SourceProject,
  storeFile: TS.SourceFile,
  store: TS.Identifier,
) {
  const { ts } = project;
  const config = project.configFile();
  const game = config && gameLiteral(project, config);
  if (!config || !game) {
    project.decide(
      store,
      `Declare ${store.text} in the game's stores in airjam.config.ts; reading an undeclared store throws.`,
    );
    return;
  }
  const imported =
    storeFile === config
      ? undefined
      : project
          .importers(storeFile, store.text)
          .find(({ file }) => file === config);
  const local =
    storeFile === config ? store.text : (imported?.local ?? store.text);
  const stores = game.properties.find(
    (property): property is TS.PropertyAssignment =>
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === "stores",
  );
  if (stores && !ts.isArrayLiteralExpression(stores.initializer)) {
    project.decide(
      stores,
      `Declare ${store.text} in this stores list; reading an undeclared store throws.`,
    );
    return;
  }
  const list = stores?.initializer as TS.ArrayLiteralExpression | undefined;
  if (
    list?.elements.some(
      (element) => ts.isIdentifier(element) && element.text === local,
    )
  )
    return;
  if (storeFile !== config && !imported)
    project.addImport(
      config,
      project.specifierFor(config, storeFile),
      store.text,
    );
  if (!list) project.appendProperties(game, [`stores: [${local}]`]);
  else {
    const last = list.elements[list.elements.length - 1];
    if (last) project.insert(config, last.getEnd(), `, ${local}`);
    else project.replace(list, `[${local}]`);
  }
  if (storeFile !== config) checkFrameworkFree(project, [storeFile]);
}

function gameLiteral(project: SourceProject, config: TS.SourceFile) {
  const { ts } = project;
  const calls = [
    ...project.importedReferences(
      config,
      ["@air-jam/sdk/core"],
      "defineAirJamGame",
    ),
    ...project.importedReferences(config, ["@air-jam/sdk"], "createAirJamApp"),
  ]
    .flatMap(({ uses }) => uses)
    .map((use) => use.parent)
    .filter(ts.isCallExpression);
  const argument = calls.length === 1 ? calls[0].arguments[0] : undefined;
  return argument && ts.isObjectLiteralExpression(argument)
    ? argument
    : undefined;
}

const OLD_LIST = "connectedPlayerIds";
const PLAYER_IDS = "players.map((player) => player.id)";

/** The old list left out sleeping phones, so games that pruned by it forgot people who were coming back. */
export const actionsReceivePlayers: GameMigration = {
  id: "actions-receive-players",
  introducedIn: "1.0.0",
  title: "Store actions receive everyone with a place, not only connected ids",
  guide: migrationGuide("actions-receive-players"),
  apply(project) {
    const { ts } = project;
    for (const file of project.files)
      for (const { uses } of project.importedReferences(
        file,
        ["@air-jam/sdk", "@air-jam/sdk/core"],
        "createAirJamStore",
      ))
        for (const use of uses) {
          const create = use.parent;
          if (!ts.isCallExpression(create) || create.expression !== use)
            continue;
          const visit = (node: TS.Node): void => {
            if (ts.isFunctionLike(node)) rewriteContext(project, node);
            ts.forEachChild(node, visit);
          };
          create.arguments.forEach(visit);
        }
  },
};

function rewriteContext(
  project: SourceProject,
  action: TS.SignatureDeclaration,
) {
  const { ts } = project;
  const context = action.parameters[0]?.name;
  if (!context) return;
  if (ts.isIdentifier(context)) {
    for (const use of project.references(context))
      if (
        ts.isPropertyAccessExpression(use.parent) &&
        use.parent.expression === use &&
        use.parent.name.text === OLD_LIST
      )
        project.replace(use.parent, `${context.text}.${PLAYER_IDS}`);
    return;
  }
  if (!ts.isObjectBindingPattern(context)) return;
  const old = context.elements.find(
    ({ name, propertyName }) => (propertyName ?? name).getText() === OLD_LIST,
  );
  if (!old || !ts.isIdentifier(old.name)) return;
  if (
    old.initializer ||
    context.elements.some(({ name }) => name.getText() === "players")
  ) {
    project.decide(
      old,
      "Actions receive ctx.players, everyone with a place, each with connected. Decide what this list should be.",
    );
    return;
  }
  for (const use of project.references(old.name))
    project.replace(
      use,
      ts.isShorthandPropertyAssignment(use.parent)
        ? `${use.text}: ${PLAYER_IDS}`
        : PLAYER_IDS,
    );
  project.replace(old, "players");
}
