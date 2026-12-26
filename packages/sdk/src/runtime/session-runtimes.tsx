import type { AirJamInput } from "@air-jam/engine/input";
import type { ComponentType, JSX, ReactNode } from "react";
import { Fragment, useEffect, useMemo, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import type { AnyAirJamAgentContract } from "../agent/agent-contract";
import { useAirJamConfig, useAirJamContext } from "../context/air-jam-context";
import {
  ControllerSessionProvider,
  HostSessionProvider,
  type AirJamProviderProps,
} from "../context/session-providers";
import type { AirJamInputBindings } from "../core/input-bindings";
import type { AttachableStore } from "../core/replicated-store";
import type { AirJamSettings, SettingsValues } from "../core/settings";
import type { AirJamSimulationDeclaration } from "../core/simulation";
import { useControllerRuntimeApi } from "../hooks/internal/use-controller-runtime-api";
import { useHostRuntimeApi } from "../hooks/internal/use-host-runtime-api";
import {
  useControllerRuntimeInspectionContract,
  useHostRuntimeInspectionContract,
} from "../hooks/internal/use-runtime-inspection-contract";
import type { AirJamControllerOptions } from "../hooks/use-air-jam-controller";
import type { AirJamHostOptions } from "../hooks/use-air-jam-host";
import type { PrefabDeclarationCatalog } from "../prefabs/types";
import { PlatformSettingsBoundary } from "../settings/platform-settings-runtime";
import { isAirJamReplayDocument } from "./browser-replay";
import {
  publishRuntimeInspectionContract,
  readRuntimeInspectionContract,
} from "./contracts/inspection";
import { PhoneNotice, ScreenNotice } from "./game-room-notice";
import {
  publishEmbeddedHostAgent,
  supportsEmbeddedHostAgent,
} from "./host-agent-bridge";
import { HostCaptureBoundary } from "./host-capture-boundary";
import { HoldReveal, HostReveal } from "./host-reveal";
import { LocalPlayersHost } from "./local-players";
import { isAirJamInspectionDocument } from "./prefab-inspection-bridge";
import { PrefabInspectionRuntime } from "./prefab-inspection-runtime";
import { publishEmbeddedHostPreview } from "./preview-inspection-bridge";
import { ReplayRuntime } from "./replay-runtime";
import {
  controllerRuntimeContext,
  declaredStoresContext,
  fixedControllerOrientationContext,
  hostRuntimeContext,
} from "./runtime-owner-contexts";
import { publishEmbeddedStagePicture } from "./stage-picture-bridge";

export type AirJamHostRuntimeProps = AirJamProviderProps &
  AirJamHostOptions & {
    children: ReactNode;
    /** Set false at mount for composing hosts that embed another document. */
    captureStage?: boolean;
    prefabs?: PrefabDeclarationCatalog;
    prefabStage?: ComponentType;
    fixedControllerOrientation?: "landscape" | null;
    agent?: AnyAirJamAgentContract;
    gameId?: string;
    /** Replicated stores this host owns; they sync while it runs. */
    stores?: readonly AttachableStore[];
    /** The game's simulation, advanced on the SDK clock while the host runs. */
    simulation?: AirJamSimulationDeclaration<
      unknown,
      unknown,
      unknown,
      SettingsValues
    >;
    settings?: AirJamSettings;
    /** The game's declared controls, read in simulation steps. */
    input?: AirJamInput;
    /** Keyboard layouts and gamepads that join as local players. */
    inputBindings?: AirJamInputBindings;
    /**
     * The page is a game's own: what the room knows is told over it, and every
     * run draws it anew. A shell does both its own way.
     */
    saysRoomNotices?: boolean;
    /** Whether a game is on this screen, which then stays awake; a shell says when one is. */
    gameOpen?: boolean;
  };

export type AirJamControllerRuntimeProps = AirJamProviderProps &
  AirJamControllerOptions & {
    children: ReactNode;
    fixedControllerOrientation?: "landscape" | null;
    /** Replicated stores this controller mirrors while it runs. */
    stores?: readonly AttachableStore[];
    /** The game's declared controls; this controller sends them. */
    input?: AirJamInput;
    /** Tells the player what the room knows, over the page; shells say it their own way. */
    saysRoomNotices?: boolean;
  };

const NO_STORES: readonly AttachableStore[] = [];

const HostRuntimeInspectionPublisher = (): null => {
  const inspection = useHostRuntimeInspectionContract();
  const { topology } = useAirJamConfig();

  useEffect(() => {
    if (typeof window === "undefined") return;
    return publishEmbeddedStagePicture(topology, (signal) =>
      import("./stage-document-capture").then((module) =>
        module.captureStagePicture(signal),
      ),
    );
  }, [topology]);

  const roomId = inspection.roomId;
  // Bound to the room, not each snapshot: a pending agent reply outlives the game's state changes.
  useEffect(() => {
    if (typeof window === "undefined") return;
    return publishEmbeddedHostAgent(roomId, topology);
  }, [roomId, topology]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    publishRuntimeInspectionContract(window, inspection);
    const stopPublishing = publishEmbeddedHostPreview(
      inspection,
      topology,
      supportsEmbeddedHostAgent(topology),
    );
    return () => {
      stopPublishing();
      if (readRuntimeInspectionContract(window)?.role === "host") {
        publishRuntimeInspectionContract(window, null);
      }
    };
  }, [inspection, topology]);

  return null;
};

const ControllerRuntimeInspectionPublisher = (): null => {
  const inspection = useControllerRuntimeInspectionContract();

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    publishRuntimeInspectionContract(window, inspection);
    return () => {
      if (readRuntimeInspectionContract(window)?.role === "controller") {
        publishRuntimeInspectionContract(window, null);
      }
    };
  }, [inspection]);

  return null;
};

const HostRuntimeOwner = ({
  children,
  roomId,
  onPlayerJoin,
  onPlayerLeave,
  agent,
  gameId,
  stores = NO_STORES,
  simulation,
  settings,
  input,
  inputBindings,
  fixedControllerOrientation,
  saysRoomNotices,
  gameOpen = true,
}: Pick<
  AirJamHostRuntimeProps,
  | "children"
  | "roomId"
  | "onPlayerJoin"
  | "onPlayerLeave"
  | "agent"
  | "gameId"
  | "stores"
  | "simulation"
  | "settings"
  | "input"
  | "inputBindings"
  | "fixedControllerOrientation"
  | "saysRoomNotices"
  | "gameOpen"
>): JSX.Element => {
  const declared = useMemo(() => new Set(stores), [stores]);
  const game = useMemo(
    () => ({
      stores,
      fixedControllerOrientation,
      simulation,
      settings,
      input,
      agent: agent && { contract: agent, gameId: gameId ?? "game" },
    }),
    [
      stores,
      simulation,
      settings,
      input,
      agent,
      gameId,
      fixedControllerOrientation,
    ],
  );
  const runtime = useHostRuntimeApi(
    {
      roomId,
      onPlayerJoin,
      onPlayerLeave,
    },
    "AirJamHostRuntime",
    game,
    gameOpen,
  );
  const currentRun = useStore(useAirJamContext().store, (state) => state.run);
  // A shell speaks for its room itself and outlives every run in it, so it is always drawn.
  const run = saysRoomNotices ? currentRun : "shell";

  return (
    <hostRuntimeContext.Provider value={runtime}>
      <HostCaptureBoundary
        setObservationCapture={runtime.setObservationCapture}
      >
        <declaredStoresContext.Provider value={declared}>
          <HostRuntimeInspectionPublisher />
          <LocalPlayersHost input={input} bindings={inputBindings}>
            <HostReveal>
              {/* The game is drawn anew for every run, once there is one and its simulation has loaded. */}
              {run === 0 || (simulation && !runtime.simulation) ? (
                <HoldReveal />
              ) : (
                <Fragment key={run}>{children}</Fragment>
              )}
            </HostReveal>
          </LocalPlayersHost>
          {saysRoomNotices && <ScreenNotice />}
        </declaredStoresContext.Provider>
      </HostCaptureBoundary>
    </hostRuntimeContext.Provider>
  );
};

const ControllerRuntimeOwner = ({
  children,
  roomId,
  nickname,
  avatarId,
  stores = NO_STORES,
  input,
  saysRoomNotices,
}: Pick<
  AirJamControllerRuntimeProps,
  | "children"
  | "roomId"
  | "nickname"
  | "avatarId"
  | "stores"
  | "input"
  | "saysRoomNotices"
>): JSX.Element => {
  const declared = useMemo(() => new Set(stores), [stores]);
  const runtime = useControllerRuntimeApi(
    {
      roomId,
      nickname,
      avatarId,
    },
    "AirJamControllerRuntime",
    stores,
    input,
  );

  return (
    <controllerRuntimeContext.Provider value={runtime}>
      <declaredStoresContext.Provider value={declared}>
        <ControllerRuntimeInspectionPublisher />
        {children}
        {saysRoomNotices && <PhoneNotice />}
      </declaredStoresContext.Provider>
    </controllerRuntimeContext.Provider>
  );
};

const subscribeToNothing = () => () => {};
/**
 * Session runtimes read the page's address, storage and frames, so they mount
 * only in the browser: server rendering emits nothing for them, and hydration
 * matches before the runtime starts.
 */
const useInBrowser = () =>
  useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );

export const AirJamHostRuntime = ({
  children,
  captureStage,
  roomId,
  onPlayerJoin,
  onPlayerLeave,
  agent,
  gameId,
  stores,
  simulation,
  settings,
  input,
  inputBindings,
  fixedControllerOrientation,
  prefabs,
  prefabStage,
  saysRoomNotices,
  gameOpen,
  ...providerProps
}: AirJamHostRuntimeProps): JSX.Element | null => {
  if (!useInBrowser()) return null;
  if (isAirJamInspectionDocument())
    return (
      <PrefabInspectionRuntime
        {...providerProps}
        prefabs={prefabs}
        prefabStage={prefabStage}
      />
    );
  if (isAirJamReplayDocument())
    return (
      <fixedControllerOrientationContext.Provider
        value={fixedControllerOrientation ?? null}
      >
        <HostSessionProvider {...providerProps} captureStage={captureStage}>
          <ReplayRuntime
            {...providerProps}
            fixedControllerOrientation={fixedControllerOrientation}
            stores={stores}
            simulation={simulation}
            settings={settings}
            input={input}
            agent={agent}
            gameId={gameId}
          >
            {children}
          </ReplayRuntime>
        </HostSessionProvider>
      </fixedControllerOrientationContext.Provider>
    );
  return (
    <fixedControllerOrientationContext.Provider
      value={fixedControllerOrientation ?? null}
    >
      <HostSessionProvider {...providerProps} captureStage={captureStage}>
        <PlatformSettingsBoundary surface="screen">
          <HostRuntimeOwner
            roomId={roomId}
            onPlayerJoin={onPlayerJoin}
            onPlayerLeave={onPlayerLeave}
            agent={agent}
            gameId={gameId}
            stores={stores}
            simulation={simulation}
            settings={settings}
            input={input}
            inputBindings={inputBindings}
            fixedControllerOrientation={fixedControllerOrientation}
            saysRoomNotices={saysRoomNotices}
            gameOpen={gameOpen}
          >
            {children}
          </HostRuntimeOwner>
        </PlatformSettingsBoundary>
      </HostSessionProvider>
    </fixedControllerOrientationContext.Provider>
  );
};

export const AirJamControllerRuntime = ({
  children,
  roomId,
  nickname,
  avatarId,
  fixedControllerOrientation,
  stores,
  input,
  saysRoomNotices,
  ...providerProps
}: AirJamControllerRuntimeProps): JSX.Element | null => {
  if (!useInBrowser()) return null;
  return (
    <fixedControllerOrientationContext.Provider
      value={fixedControllerOrientation ?? null}
    >
      <ControllerSessionProvider {...providerProps}>
        <PlatformSettingsBoundary surface="phone">
          <ControllerRuntimeOwner
            roomId={roomId}
            nickname={nickname}
            avatarId={avatarId}
            stores={stores}
            input={input}
            saysRoomNotices={saysRoomNotices}
          >
            {children}
          </ControllerRuntimeOwner>
        </PlatformSettingsBoundary>
      </ControllerSessionProvider>
    </fixedControllerOrientationContext.Provider>
  );
};
