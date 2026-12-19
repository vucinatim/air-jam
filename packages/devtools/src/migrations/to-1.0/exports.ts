import type * as TS from "typescript";
import {
  migrationGuide,
  type GameMigration,
  type SourceProject,
} from "../source-project.js";

const ROOT = "@air-jam/sdk";
const CORE = "@air-jam/sdk/core";
const UI = "@air-jam/sdk/ui";
const PROTOCOL = "@air-jam/sdk/protocol";

const MOVED_FROM_ROOT: Record<string, string> = Object.fromEntries([
  ...[
    "agentAction",
    "agentActionInput",
    "agentStore",
    "defineAirJamAgentContract",
    "defineAirJamAgentStores",
    "AirJamAgentActionContract",
    "AirJamAgentActionCustomOptions",
    "AirJamAgentActionOptions",
    "AirJamAgentActionPayloadKind",
    "AirJamAgentActionPayloadMetadata",
    "AirJamAgentActionTarget",
    "AirJamAgentContract",
    "AirJamAgentContractActionOptions",
    "AirJamAgentContractPayloadKind",
    "AirJamAgentContractPayloadMetadata",
    "AirJamAgentJsonObject",
    "AirJamAgentResolvedActionContract",
    "AirJamAgentSnapshotContext",
    "AirJamAgentStoreDeclaration",
    "AirJamAgentStoreDeclarations",
    "AirJamAgentStores",
    "AnyAirJamAgentContract",
    "InferAirJamAgentActionInputPayload",
    "InferAirJamAgentStores",
    "SoundConfig",
    "createAirJamStore",
    "CreateAirJamStoreOptions",
    "acceptAirJamAction",
    "rejectAirJamAction",
    "AirJamActionContext",
    "AirJamActionRejection",
    "AirJamActionAcceptance",
    "AirJamHostActionEvent",
    "AirJamHostActionListener",
    "AirJamHostActionSubscriptionOptions",
  ].map((name) => [name, CORE]),
  ...[
    "AirJamActionAccepted",
    "AirJamActionRejected",
    "RoomCode",
    "RunMode",
  ].map((name) => [name, PROTOCOL]),
]);

type Removal = { replacement: string; anchor: string };
const loop = (replacement: string): Removal => ({
  replacement,
  anchor: "the-sdk-owns-the-loop",
});
const input = (replacement: string): Removal => ({
  replacement,
  anchor: "input-is-declared",
});
const removed = (replacement: string): Removal => ({
  replacement,
  anchor: "removed-exports",
});
const roomSettings = removed(
  "Air Jam Settings owns room volume and mute; read music level with useMusicVolume and surface settings with useAirJamSurfaceSettings.",
);
const roomSettingsNames = [
  "usePlatformAudioSettings",
  "useInheritedPlatformSettings",
  "getEffectiveAudioVolume",
  "useAudioCategoryVolume",
  "AudioVolumeCategory",
  "DEFAULT_PLATFORM_SETTINGS",
  "DEFAULT_ROOM_PLATFORM_SETTINGS",
  "toRoomPlatformSettingsSnapshot",
  "mergeRoomPlatformSettingsSnapshot",
  "RoomPlatformSettingsSnapshot",
  "PartialRoomPlatformSettingsPatch",
  "PlatformAccessibilitySettings",
  "PlatformAudioSettings",
  "PlatformAudioSettingsApi",
  "PlatformFeedbackSettings",
  "PlatformPreviewControllerSettings",
  "PlatformSettings",
  "PlatformSettingsOwnerApi",
  "PlatformSettingsPersistence",
  "PlatformSettingsSnapshot",
];
const removedProtocol = removed(
  "These 0.9 transport types have no 1.0 counterpart; games talk through stores, signals and declared input.",
);

const REMOVED: Record<string, Record<string, Removal>> = {
  [ROOT]: {
    useHostTick: loop(
      "Per-step logic moves into a declared simulation's step; drawing moves to useSimulationFrame.",
    ),
    HostTickInfo: loop(
      "Read dtSeconds and tick from the simulation step context.",
    ),
    HostTickOptions: loop("A declared simulation sets its own stepMs."),
    HostFrameInfo: loop("useSimulationFrame passes { sim, alpha }."),
    useHostAgentObservation: loop(
      "What agents read becomes the simulation's observe; images come from useHostAgentCapture.",
    ),
    useInputWriter: input(
      "Declare the controls with defineAirJamInput; the SDK's phone controls send them.",
    ),
    useControllerTick: input(
      "Declare the controls with defineAirJamInput; the controller runtime sends on change.",
    ),
    ControllerTickInfo: input("Controllers no longer run a send loop."),
    ControllerTickOptions: input("Controllers no longer run a send loop."),
    useGetInput: input("Read input(playerId) in the simulation's step."),
    AirJamSyncedStoreHook: {
      replacement:
        "Stores are plain objects now: use AirJamStore from @air-jam/sdk/core.",
      anchor: "stores-are-plain-objects",
    },
    usePlayers: removed(
      "Use useAirJamHost((state) => state.players) on the host.",
    ),
    useConnectionStatus: removed(
      "Use useAirJamHost((state) => state.connectionStatus) or useAirJamController((state) => state.connectionStatus).",
    ),
    isActiveMatchPhase: removed("Compare the match phase directly."),
    isEndedMatchPhase: removed("Compare the match phase directly."),
    isStandardMatchPhase: removed("Compare the match phase directly."),
    standardMatchPhases: removed("Compare the match phase directly."),
    AirJamErrorBoundary: removed(
      "createAirJamApp and the session runtimes mount it; remove the game's own.",
    ),
    AirJamErrorBoundaryProps: removed(
      "createAirJamApp and the session runtimes mount the error boundary.",
    ),
    PlatformSettingsBoundary: removed(
      "createAirJamApp and the session runtimes mount it; remove the game's own.",
    ),
    PlatformSettingsBoundaryProps: removed(
      "createAirJamApp and the session runtimes mount the settings boundary.",
    ),
    SignalPayload: removedProtocol,
    SignalType: removedProtocol,
    ControllerStatePayload: removedProtocol,
    ControllerUpdatePlayerProfileAck: removedProtocol,
    ...Object.fromEntries(
      roomSettingsNames.map((name) => [name, roomSettings]),
    ),
  },
  [CORE]: {
    DirectRealtimeClient: removed(
      "Games reach the room through the SDK's runtimes, not a direct client.",
    ),
    generateControllerResumeToken: removed(
      "The controller runtime owns resume tokens.",
    ),
  },
  [UI]: {
    VolumeControls: roomSettings,
    buttonVariants: removed("Use Button from @air-jam/sdk/ui."),
    getPlayerAvatarImageUrl: removed("Use PlayerAvatar from @air-jam/sdk/ui."),
    resolvePlayerAvatarSeed: removed("Use PlayerAvatar from @air-jam/sdk/ui."),
  },
};

/** Exports that kept their meaning but moved out of the SDK root. */
export const sdkExportsMoved: GameMigration = {
  id: "sdk-exports-moved",
  introducedIn: "1.0.0",
  title: "Agent, store and protocol helpers import from their own entry points",
  guide: migrationGuide("removed-exports"),
  apply(project) {
    for (const file of project.files) {
      const entries = project.namedImports(file, ROOT);
      const retargeted = new Set<(typeof entries)[number]["declaration"]>();
      for (const declaration of new Set(
        entries.map((entry) => entry.declaration),
      )) {
        const own = entries.filter(
          (entry) => entry.declaration === declaration,
        );
        const targets = new Set(
          own.map((entry) => MOVED_FROM_ROOT[entry.imported]),
        );
        const [target] = targets;
        // A declaration that moves whole keeps its layout: only its module changes.
        if (
          targets.size === 1 &&
          target &&
          !declaration.importClause?.name &&
          !project.namedImports(file, target).length &&
          !project.namespaceImports(file, target).length
        ) {
          const quote = declaration.moduleSpecifier.getText(file)[0];
          project.replace(
            declaration.moduleSpecifier,
            `${quote}${target}${quote}`,
          );
          retargeted.add(declaration);
        }
      }
      for (const entry of entries) {
        const target = MOVED_FROM_ROOT[entry.imported];
        if (!target || retargeted.has(entry.declaration)) continue;
        if (entry.local !== entry.imported) {
          project.decide(
            entry.specifier,
            `${entry.imported} moved to ${target}; import it from there under the name this file uses.`,
          );
          continue;
        }
        project.removeImport(entry);
        project.addImport(file, target, entry.imported, entry.typeOnly);
      }
      namespaceUses(project, file, ROOT, (name) =>
        MOVED_FROM_ROOT[name]
          ? `${name} moved to ${MOVED_FROM_ROOT[name]}; import it from there.`
          : undefined,
      );
    }
  },
};

/** Exports with no 1.0 counterpart: an unused import goes, every use is a decision. */
export const sdkExportsRemoved: GameMigration = {
  id: "sdk-exports-removed",
  introducedIn: "1.0.0",
  title: "Removed SDK exports",
  guide: migrationGuide("removed-exports"),
  apply(project) {
    for (const file of project.files)
      for (const [module, names] of Object.entries(REMOVED)) {
        for (const entry of project.namedImports(file, module)) {
          const removal = names[entry.imported];
          if (!removal) continue;
          const uses = project.references(entry.specifier.name);
          if (!uses.length) {
            project.removeImport(entry);
            continue;
          }
          for (const use of uses)
            project.decide(
              use,
              `${entry.imported} was removed from ${module}. ${removal.replacement}`,
              migrationGuide(removal.anchor),
            );
        }
        namespaceUses(project, file, module, (name) =>
          names[name]
            ? `${name} was removed from ${module}. ${names[name].replacement}`
            : undefined,
        );
      }
  },
};

function namespaceUses(
  project: SourceProject,
  file: TS.SourceFile,
  module: string,
  message: (name: string) => string | undefined,
) {
  const { ts } = project;
  for (const namespace of project.namespaceImports(file, module))
    for (const use of project.references(namespace)) {
      const access = use.parent;
      const text =
        (ts.isPropertyAccessExpression(access) || ts.isQualifiedName(access)) &&
        (ts.isPropertyAccessExpression(access) ? access.name : access.right)
          .text;
      const found = text ? message(text) : undefined;
      if (found) project.decide(access, found);
    }
}
