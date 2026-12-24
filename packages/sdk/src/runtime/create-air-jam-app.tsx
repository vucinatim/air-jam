import type { ComponentType, JSX, ReactNode } from "react";
import type { SoundManifest } from "../audio/audio-manager";
import { AudioRuntime } from "../audio/hooks";
import { type AirJamProviderProps } from "../context/session-providers";
import { isAirJamGame, type AirJamGame } from "../core/game";
import type { AirJamControllerOptions } from "../hooks/use-air-jam-controller";
import type { AirJamHostOptions } from "../hooks/use-air-jam-host";
import { fixedControllerOrientation } from "../metadata/manifest";
import {
  parseRuntimeTopology,
  resolveProjectRuntimeTopology,
} from "../runtime-topology";
import {
  resolveEnvironmentRuntimeTopology,
  type ResolveAirJamConfigInput,
} from "./air-jam-config";
import {
  AirJamErrorBoundary,
  type AirJamErrorBoundaryProps,
  type AirJamErrorFallbackRenderer,
} from "./air-jam-error-boundary";
import { ConnectedRuntimeErrorBoundary } from "./connected-runtime-error-boundary";
import { AirJamControllerRuntime, AirJamHostRuntime } from "./session-runtimes";

type HostSessionProps = Omit<AirJamProviderProps, "children">;

type ControllerSessionProps = Omit<AirJamProviderProps, "children">;

export interface AirJamRuntimeErrorBoundaryOptions {
  renderFallback?: AirJamErrorFallbackRenderer;
  onError?: AirJamErrorBoundaryProps["onError"];
}

export interface AirJamAppErrorBoundaryOptions {
  host?: AirJamRuntimeErrorBoundaryOptions;
  controller?: AirJamRuntimeErrorBoundaryOptions;
}

export interface CreateAirJamAppOptions {
  runtime?: ResolveAirJamConfigInput;
  errorBoundary?: AirJamAppErrorBoundaryOptions;
}

export interface AirJamApp {
  Host: (
    props: AirJamHostOptions & {
      children: ReactNode;
      prefabStage?: ComponentType;
    },
  ) => JSX.Element;
  Controller: (
    props: AirJamControllerOptions & { children: ReactNode },
  ) => JSX.Element;
  paths: {
    controller: string;
  };
  session: {
    host: HostSessionProps;
    controller: ControllerSessionProps;
  };
}

export interface ViteEnvLike {
  DEV?: boolean;
  VITE_AIR_JAM_RUNTIME_TOPOLOGY?: string;
  VITE_AIR_JAM_SERVER_URL?: string;
  VITE_AIR_JAM_APP_ID?: string;
  VITE_AIR_JAM_HOST_GRANT_ENDPOINT?: string;
  VITE_AIR_JAM_PUBLIC_HOST?: string;
}

type ViteEnvSource = Record<string, unknown> | undefined;

const toViteEnvLike = (source?: ViteEnvSource): ViteEnvLike | undefined => {
  if (!source) {
    return undefined;
  }

  const readString = (key: keyof ViteEnvLike): string | undefined => {
    const value = source[key];
    // A blank line, as .env.example has them, sets nothing.
    return typeof value === "string" && value.trim() ? value : undefined;
  };

  return {
    DEV: source.DEV === true,
    VITE_AIR_JAM_RUNTIME_TOPOLOGY: readString("VITE_AIR_JAM_RUNTIME_TOPOLOGY"),
    VITE_AIR_JAM_SERVER_URL: readString("VITE_AIR_JAM_SERVER_URL"),
    VITE_AIR_JAM_APP_ID: readString("VITE_AIR_JAM_APP_ID"),
    VITE_AIR_JAM_HOST_GRANT_ENDPOINT: readString(
      "VITE_AIR_JAM_HOST_GRANT_ENDPOINT",
    ),
    VITE_AIR_JAM_PUBLIC_HOST: readString("VITE_AIR_JAM_PUBLIC_HOST"),
  };
};

const readViteEnv = (): ViteEnvLike | null => {
  try {
    const candidate = import.meta as ImportMeta & { env?: ViteEnvLike };
    if (candidate && typeof candidate.env === "object") {
      return candidate.env;
    }
  } catch {
    return null;
  }
  return null;
};

/** The http origin this page is served from, where there is one. */
const readPageOrigin = (): string | undefined => {
  const origin =
    typeof window === "undefined" ? undefined : window.location?.origin;
  return origin?.startsWith("http") ? origin : undefined;
};

export const env = {
  auto: (): ResolveAirJamConfigInput => ({
    resolveEnv: true,
  }),
  vite: (viteEnvInput?: ViteEnvSource): ResolveAirJamConfigInput => {
    const viteEnv = toViteEnvLike(viteEnvInput) ?? readViteEnv();
    const explicitTopology = viteEnv?.VITE_AIR_JAM_RUNTIME_TOPOLOGY
      ? parseRuntimeTopology(viteEnv.VITE_AIR_JAM_RUNTIME_TOPOLOGY)
      : null;
    // A deployed game knows its own address: only the page's backend needs configuring.
    const publicHost = viteEnv?.VITE_AIR_JAM_PUBLIC_HOST || readPageOrigin();
    const secure = publicHost?.startsWith("https://") ?? false;
    const projectTopology =
      !explicitTopology && viteEnv && publicHost
        ? resolveProjectRuntimeTopology({
            runtimeMode: viteEnv.DEV
              ? secure
                ? "standalone-secure"
                : "standalone-dev"
              : "self-hosted-production",
            surfaceRole: "host",
            appOrigin: publicHost,
            backendOrigin: viteEnv.VITE_AIR_JAM_SERVER_URL || publicHost,
            publicHost,
            secureTransport: secure,
          })
        : null;
    const topology = resolveEnvironmentRuntimeTopology(
      explicitTopology ?? projectTopology,
      viteEnv?.DEV === true,
    );
    return {
      ...(topology ? { topology } : {}),
      appId: viteEnv?.VITE_AIR_JAM_APP_ID,
      hostGrantEndpoint: viteEnv?.VITE_AIR_JAM_HOST_GRANT_ENDPOINT,
      resolveEnv: topology ? false : true,
    };
  },
  next: (): ResolveAirJamConfigInput => ({
    resolveEnv: true,
  }),
  explicit: (
    runtime: Omit<ResolveAirJamConfigInput, "resolveEnv">,
  ): ResolveAirJamConfigInput => ({
    ...runtime,
    resolveEnv: false,
  }),
} as const;

export const createAirJamApp = (
  game: AirJamGame,
  { runtime = {}, errorBoundary }: CreateAirJamAppOptions = {},
): AirJamApp => {
  if (!isAirJamGame(game))
    throw new Error(
      "createAirJamApp requires a game from defineAirJamGame in @air-jam/sdk/core; pass runtime options as the second argument.",
    );
  const {
    metadata,
    controllerPath,
    agent,
    stores,
    simulation,
    settings,
    input,
    inputBindings,
  } = game;

  const soundsFor = (surface: "host" | "controller"): SoundManifest =>
    Object.fromEntries(
      Object.entries(game.assets?.sounds ?? {}).filter(
        ([, sound]) => !sound.surface || sound.surface === surface,
      ),
    );
  const hostSounds = soundsFor("host");
  const controllerSounds = soundsFor("controller");
  const themeProperties = Object.entries(game.theme ?? {})
    .flatMap(([kind, tokens]) =>
      Object.entries(tokens).map(
        ([id, value]) =>
          `--airjam-${kind === "colors" ? "color" : "font"}-${id.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:${value};`,
      ),
    )
    .join("");
  const themeStyle = `:root{${themeProperties}}`;

  const hostSession: HostSessionProps = {
    ...runtime,
    maxPlayers: metadata.maxPlayers,
  };

  const controllerSession: ControllerSessionProps = {
    ...runtime,
  };

  const Host = ({
    children,
    ...runtimeOptions
  }: AirJamHostOptions & {
    children: ReactNode;
    prefabStage?: ComponentType;
  }): JSX.Element => {
    const hostErrorBoundary = errorBoundary?.host;
    return (
      <AirJamErrorBoundary
        role="host"
        roomId={runtimeOptions.roomId}
        appId={hostSession.appId}
        renderFallback={hostErrorBoundary?.renderFallback}
        onError={hostErrorBoundary?.onError}
      >
        <AirJamHostRuntime
          {...hostSession}
          {...runtimeOptions}
          saysRoomNotices
          prefabs={game.prefabs}
          agent={agent}
          gameId={metadata.slug}
          fixedControllerOrientation={fixedControllerOrientation(
            metadata.inputModalities,
          )}
          stores={stores}
          simulation={simulation}
          settings={settings}
          input={input}
          inputBindings={inputBindings}
        >
          <ConnectedRuntimeErrorBoundary
            role="host"
            roomId={runtimeOptions.roomId}
            appId={hostSession.appId}
            renderFallback={hostErrorBoundary?.renderFallback}
            onError={hostErrorBoundary?.onError}
          >
            <style>{themeStyle}</style>
            <AudioRuntime manifest={hostSounds}>{children}</AudioRuntime>
          </ConnectedRuntimeErrorBoundary>
        </AirJamHostRuntime>
      </AirJamErrorBoundary>
    );
  };

  const Controller = ({
    children,
    ...runtimeOptions
  }: AirJamControllerOptions & { children: ReactNode }): JSX.Element => {
    const controllerErrorBoundary = errorBoundary?.controller;
    return (
      <AirJamErrorBoundary
        role="controller"
        roomId={runtimeOptions.roomId}
        appId={controllerSession.appId}
        renderFallback={controllerErrorBoundary?.renderFallback}
        onError={controllerErrorBoundary?.onError}
      >
        <AirJamControllerRuntime
          {...controllerSession}
          {...runtimeOptions}
          saysRoomNotices
          fixedControllerOrientation={fixedControllerOrientation(
            metadata.inputModalities,
          )}
          stores={stores}
          input={input}
        >
          <ConnectedRuntimeErrorBoundary
            role="controller"
            roomId={runtimeOptions.roomId}
            appId={controllerSession.appId}
            renderFallback={controllerErrorBoundary?.renderFallback}
            onError={controllerErrorBoundary?.onError}
          >
            <style>{themeStyle}</style>
            <AudioRuntime manifest={controllerSounds}>{children}</AudioRuntime>
          </ConnectedRuntimeErrorBoundary>
        </AirJamControllerRuntime>
      </AirJamErrorBoundary>
    );
  };

  return {
    Host,
    Controller,
    paths: {
      controller: controllerPath,
    },
    session: {
      host: hostSession,
      controller: controllerSession,
    },
  };
};
