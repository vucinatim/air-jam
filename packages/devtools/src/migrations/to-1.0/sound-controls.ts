import type * as TS from "typescript";
import {
  migrationGuide,
  type GameMigration,
  type SourceProject,
} from "../source-project.js";

/**
 * Air Jam Settings owns volume and mute. The game's mute button goes, with the
 * props that only fed it. Where the old preference fed Air Jam's own audio it reads
 * as never muted, since room mute now silences that audio; any other use is the
 * game's own sound and needs a decision.
 */
export const soundControlsInSettings: GameMigration = {
  id: "sound-controls-in-settings",
  introducedIn: "1.0.0",
  title: "Sound controls belong to Air Jam Settings",
  guide: migrationGuide("sound-controls-belong-to-air-jam-settings"),
  apply(project) {
    for (const file of project.files) migrateFile(project, file);
  },
};

function migrateFile(project: SourceProject, file: TS.SourceFile) {
  const { ts } = project;
  const removed: TS.Node[] = [];
  const isRemoved = (node: TS.Node) =>
    removed.some((range) => range.pos <= node.pos && node.end <= range.end);
  const remove = (node: TS.Node) => {
    if (ts.isJsxAttribute(node)) project.removeJsxAttribute(node);
    else project.removeNode(node);
    removed.push(node);
  };

  for (const { uses } of project.importedReferences(
    file,
    ["@air-jam/sdk/ui"],
    "HostMuteButtonProps",
  ))
    for (const use of uses)
      project.decide(
        use,
        "HostMuteButtonProps was removed with the mute button; remove this type's use.",
      );
  for (const { uses } of project.importedReferences(
    file,
    ["@air-jam/sdk"],
    "HostAudioMutePreference",
  ))
    for (const use of uses)
      project.decide(
        use,
        "HostAudioMutePreference was removed; Air Jam Settings owns mute. Remove this type's use.",
      );

  const buttons = project.importedReferences(
    file,
    ["@air-jam/sdk/ui"],
    "HostMuteButton",
  );
  for (const { entry, uses } of buttons) {
    let handled = true;
    for (const use of uses) {
      const element = jsxElementOf(ts, use);
      const holder = element?.parent;
      if (
        element &&
        holder &&
        ts.isJsxExpression(holder) &&
        ts.isJsxAttribute(holder.parent)
      )
        remove(holder.parent);
      else if (
        element &&
        holder &&
        (ts.isJsxElement(holder) || ts.isJsxFragment(holder))
      )
        remove(element);
      else {
        handled = false;
        project.decide(
          use,
          "HostMuteButton was removed; Air Jam Settings owns mute. Remove this use of the game's own mute button.",
        );
      }
    }
    if (handled) project.removeImport(entry);
  }
  removeOrphanedProps(project, file, removed, isRemoved, remove);

  for (const { entry, uses } of project.importedReferences(
    file,
    ["@air-jam/sdk"],
    "useHostAudioMutePreference",
  )) {
    let handled = true;
    for (const use of uses) {
      const call = use.parent;
      const declaration = call.parent;
      if (
        !ts.isCallExpression(call) ||
        !ts.isVariableDeclaration(declaration) ||
        !ts.isIdentifier(declaration.name) ||
        !ts.isVariableDeclarationList(declaration.parent) ||
        declaration.parent.declarations.length !== 1
      ) {
        handled = false;
        project.decide(
          use,
          "useHostAudioMutePreference was removed; Air Jam Settings owns mute. Remove the game's own mute preference here.",
        );
        continue;
      }
      let unresolved = false;
      for (const reference of project.references(declaration.name)) {
        if (isRemoved(reference)) continue;
        const access = reference.parent;
        const sink =
          ts.isPropertyAccessExpression(access) && access.name.text === "muted"
            ? sdkAudioRead(project, access)
            : undefined;
        if (sink) project.replace(sink.read, String(sink.negated));
        else {
          unresolved = true;
          project.decide(
            reference,
            ts.isPropertyAccessExpression(access) &&
              access.name.text === "muted"
              ? "The game's own mute preference was removed. Air Jam Settings now silences Air Jam's audio (useAudio sounds and MusicPlaylist), but this value goes elsewhere. Decide whether that sound should follow room mute, or remove the use."
              : "The game's own mute preference was removed; Air Jam Settings owns mute. Decide what this use should do without it.",
          );
        }
      }
      if (unresolved) handled = false;
      else remove(declaration.parent.parent);
    }
    if (handled && uses.length) {
      project.removeImport(entry);
      project.note(
        "The game's own mute is gone: Air Jam Settings now mutes its sound.",
        entry.specifier,
      );
    }
  }
}

/** A read Air Jam's audio consumes directly, as a useAudio manager's mute or a MusicPlaylist prop, with its negations. */
function sdkAudioRead(project: SourceProject, access: TS.Expression) {
  const { ts } = project;
  let read: TS.Expression = access;
  let negated = false;
  while (
    ts.isParenthesizedExpression(read.parent) ||
    (ts.isPrefixUnaryExpression(read.parent) &&
      read.parent.operator === ts.SyntaxKind.ExclamationToken)
  ) {
    if (ts.isPrefixUnaryExpression(read.parent)) negated = !negated;
    read = read.parent;
  }
  const holder = read.parent;
  const consumed =
    ts.isCallExpression(holder) && holder.arguments[0] === read
      ? project.sdkPath(holder.expression) === "useAudio().mute"
      : ts.isJsxExpression(holder) &&
        ts.isJsxAttribute(holder.parent) &&
        project.sdkPath(holder.parent.parent.parent.tagName) ===
          "MusicPlaylist";
  return consumed ? { read, negated } : undefined;
}

function jsxElementOf(ts: typeof TS, tag: TS.Identifier) {
  const parent = tag.parent;
  if (ts.isJsxSelfClosingElement(parent) && parent.tagName === tag)
    return parent;
  if (ts.isJsxOpeningElement(parent) && parent.tagName === tag)
    return parent.parent;
  return undefined;
}

/** A prop of a component in this file whose every use was removed goes, with each place that passes it. */
function removeOrphanedProps(
  project: SourceProject,
  file: TS.SourceFile,
  removed: TS.Node[],
  isRemoved: (node: TS.Node) => boolean,
  remove: (node: TS.Node) => void,
) {
  const { ts, checker } = project;
  const done = new Set<TS.BindingElement>();
  const orphaned = new Map<TS.ObjectBindingPattern, Set<TS.BindingElement>>();
  for (let index = 0; index < removed.length; index++) {
    const visit = (node: TS.Node) => {
      if (ts.isIdentifier(node)) {
        const binding = checker.getSymbolAtLocation(node)?.valueDeclaration;
        if (binding && ts.isBindingElement(binding) && !done.has(binding)) {
          done.add(binding);
          removeProp(binding);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(removed[index]);
  }

  function removeProp(binding: TS.BindingElement) {
    const pattern = binding.parent;
    const parameter = pattern.parent;
    if (
      binding.getSourceFile() !== file ||
      !ts.isObjectBindingPattern(pattern) ||
      !ts.isParameter(parameter) ||
      !ts.isIdentifier(binding.name) ||
      binding.dotDotDotToken
    )
      return;
    if (!project.references(binding.name).every(isRemoved)) return;
    const component = parameter.parent;
    const name = componentName(ts, component);
    const prop = (binding.propertyName ?? binding.name).getText(file);
    const member =
      parameter.type && ts.isTypeLiteralNode(parameter.type)
        ? parameter.type.members.find(
            (each) => each.name?.getText(file) === prop,
          )
        : undefined;
    const tags = name ? project.references(name) : [];
    const exported = name && isExported(ts, name);
    if (
      component.parameters[0] !== parameter ||
      !name ||
      exported ||
      !member ||
      !tags.every((tag) => isRemoved(tag) || jsxElementOf(ts, tag))
    ) {
      project.decide(
        binding,
        `The prop ${prop} only fed the removed mute button. Remove it and the values passed for it.`,
      );
      return;
    }
    project.removeListElement(binding, pattern.elements);
    project.removeNode(member);
    const gone = orphaned.get(pattern) ?? new Set<TS.BindingElement>();
    gone.add(binding);
    orphaned.set(pattern, gone);
    if (gone.size === pattern.elements.length)
      project.removeListElement(parameter, component.parameters);
    for (const tag of tags) {
      const element = jsxElementOf(ts, tag);
      if (!element || isRemoved(tag)) continue;
      const attributes = ts.isJsxElement(element)
        ? element.openingElement.attributes
        : element.attributes;
      for (const attribute of attributes.properties)
        if (
          ts.isJsxAttribute(attribute) &&
          attribute.name.getText(file) === prop
        )
          remove(attribute);
    }
  }
}

function componentName(ts: typeof TS, component: TS.SignatureDeclaration) {
  if (ts.isFunctionDeclaration(component)) return component.name;
  const holder = component.parent;
  return (ts.isArrowFunction(component) ||
    ts.isFunctionExpression(component)) &&
    ts.isVariableDeclaration(holder) &&
    ts.isIdentifier(holder.name)
    ? holder.name
    : undefined;
}

function isExported(ts: typeof TS, name: TS.Identifier) {
  const statement = ts.findAncestor(
    name,
    (node) => ts.isVariableStatement(node) || ts.isFunctionDeclaration(node),
  );
  return Boolean(
    statement &&
    ts.canHaveModifiers(statement) &&
    ts
      .getModifiers(statement)
      ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword),
  );
}
