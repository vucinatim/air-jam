/**
 * @module useAirJamHost
 * @description Primary hook for host/game functionality in the AirJam SDK.
 *
 * This hook connects your game to the AirJam server as a "host" and provides
 * all the functionality needed to manage a multiplayer session:
 * - Room management (create/join rooms)
 * - Player tracking (join/leave events, player list)
 * - Signaling (send haptic feedback, toast notifications to controllers)
 * - Runtime pause/play controls and controller state broadcasts
 *
 * **Standalone (default):** creates or reconnects a room from session storage / options.
 *
 * **Embedded child host:** when `aj_room` + `aj_cap` are present, the hook binds to that
 * room and skips create-room; resolution is centralized in
 * {@link ../runtime/embedded-runtime-adapters.readEmbeddedHostChildSession}.
 */
import { useContext } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useAirJamContext } from "../context/air-jam-context";
import { useAssertSessionScope } from "../context/session-scope";
import type {
  AirJamConnectionState,
  JoinUrlStatus,
} from "../core/connection-store";
import type { HostRuntime } from "../core/host-runtime";
import type { RoomActionAck } from "../core/room-action-ack";
import type { SimulationClock } from "../core/simulation";
import { createAirJamDiagnosticError } from "../diagnostics";
import type { StandardMatchPhase } from "../lifecycle";
import type {
  AirJamPlayer,
  ConnectionStatus,
  RoomCode,
  RunMode,
} from "../protocol";
import type {
  ControllerOrientation,
  HapticSignalPayload,
  RuntimeState,
  ToastSignalPayload,
} from "../room-protocol";
import type { HostRoom } from "../room-session/host-room-session";
import { hostRuntimeContext } from "../runtime/runtime-owner-contexts";

export type { JoinUrlStatus };

/**
 * Options for configuring the host runtime boundary.
 *
 * @example Runtime boundary usage with callbacks
 * ```tsx
 * <airjam.Host
 *   onPlayerJoin={(player) => {
 *     console.log(`${player.label} joined!`);
 *     spawnPlayerShip(player.id);
 *   }}
 *   onPlayerLeave={(controllerId) => {
 *     console.log(`Player ${controllerId} left`);
 *     removePlayerShip(controllerId);
 *   }}
 * >
 *   <HostView />
 * </airjam.Host>
 * ```
 *
 * @example With custom room ID
 * ```tsx
 * <airjam.Host roomId="GAME1">
 *   <HostView />
 * </airjam.Host>
 * ```
 */
export interface AirJamHostOptions {
  /**
   * Room ID (4-character code) to use for this session.
   * If not provided, a random room code will be generated.
   * Can also be set via URL query parameter: `?room=XXXX`
   */
  roomId?: string;
  /**
   * Called when a player successfully joins the room.
   * Use this to spawn player entities, update UI, etc.
   */
  onPlayerJoin?: (player: AirJamPlayer) => void;
  /**
   * Called when a player leaves the room (disconnects or exits).
   * Use this to remove player entities, handle cleanup.
   */
  onPlayerLeave?: (controllerId: string) => void;
}

/**
 * Return type of useAirJamHost hook.
 *
 * Provides all the state and functions needed to run a multiplayer game session.
 */
export interface AirJamHostApi {
  /** The room code for this session (e.g., "ABCD") */
  roomId: RoomCode;
  /** Phone join URL from topology; empty when phones cannot reach this room. */
  joinUrl: string;
  /** Controller URL for the same computer only; never display as a phone QR. */
  localControllerUrl: string;
  /** Whether the join URL is still being resolved, ready to render, or unavailable */
  joinUrlStatus: JoinUrlStatus;
  /** Current connection status to the server */
  connectionStatus: ConnectionStatus;
  /** The room's players, each with whether their phone is connected and what kind of device holds the seat */
  players: AirJamPlayer[];
  /** Last error message, if any */
  lastError?: string;
  /** This host's place in the server's queue while its room waits to open */
  queuePosition: number | null;
  /** Current run mode (standalone, arcade, platform) */
  mode: RunMode;
  /** Current runtime pause/play state */
  runtimeState: RuntimeState;
  /** The pause is the SDK's own, for a match nobody was at; it says so itself, so a game's pause screen stays away. */
  awaitsPeople: boolean;
  /** Controller orientation published by the authoritative game runtime. */
  controllerOrientation: ControllerOrientation;
  /** The phase the game declares with `useHostMatchPhase`; null while it declares none. */
  matchPhase: StandardMatchPhase | null;
  /** Pause the runtime for every connected surface. */
  pauseRuntime: () => void;
  /** Resume the runtime for every connected surface. */
  resumeRuntime: () => void;
  /** Set the runtime pause/play state explicitly. */
  setRuntimeState: (state: RuntimeState) => void;
  /**
   * Send a signal (haptic feedback or toast) to controllers.
   *
   * @example Send haptic to specific player
   * ```ts
   * host.sendSignal("HAPTIC", { pattern: "heavy" }, playerId);
   * ```
   *
   * @example Send toast to all players
   * ```ts
   * host.sendSignal("TOAST", {
   *   title: "Round Start!",
   *   message: "Game begins in 3 seconds",
   * });
   * ```
   */
  sendSignal: {
    (type: "HAPTIC", payload: HapticSignalPayload, targetId?: string): void;
    (type: "TOAST", payload: ToastSignalPayload, targetId?: string): void;
  };
  /**
   * Frees a player's seat and closes their phone for good; settles once the
   * room confirms the player left.
   */
  removeController: (controllerId: string) => Promise<RoomActionAck>;
  /**
   * Gives a player the colour the game shows them in (a hex colour,
   * `#rrggbb`), for example when they pick a team, so the screen's player
   * bar, its controller windows and their own phone show them the same way.
   * Until a game sets one, each player has a colour the room picked.
   *
   * @example
   * ```ts
   * host.setPlayerColor(playerId, team === "red" ? "#ef4444" : "#3b82f6");
   * ```
   */
  setPlayerColor: (controllerId: string, color: string) => void;
  /** Whether new players may join this host's room; held across reconnects. */
  setRoomLocked: (locked: boolean) => void;
  /**
   * Ends the room for every device and opens a fresh empty room for this
   * host; settles once the new room welcomes it.
   */
  resetRoom: () => Promise<RoomActionAck>;
  /** The room session while the host runs; null before it starts. */
  room: HostRoom | null;
  /** The game's simulation clock, or null when the game declares no simulation. */
  simulation: SimulationClock<
    unknown,
    unknown,
    unknown,
    import("../core/settings").SettingsValues
  > | null;
}

export interface AirJamHostState {
  roomId: RoomCode | null;
  connectionStatus: ConnectionStatus;
  players: AirJamPlayer[];
  lastError?: string;
  queuePosition: number | null;
  mode: RunMode;
  runtimeState: RuntimeState;
  /** The pause is the SDK's own, for a match nobody was at; it says so itself, so a game's pause screen stays away. */
  awaitsPeople: boolean;
  controllerOrientation: ControllerOrientation;
  matchPhase: StandardMatchPhase | null;
}

export type AirJamHostRuntimeControls = Pick<
  AirJamHostApi,
  | "roomId"
  | "localControllerUrl"
  | "joinUrl"
  | "joinUrlStatus"
  | "pauseRuntime"
  | "resumeRuntime"
  | "setRuntimeState"
  | "sendSignal"
  | "removeController"
  | "setPlayerColor"
  | "setRoomLocked"
  | "resetRoom"
  | "room"
  | "simulation"
> & {
  setObservationCapture: HostRuntime["setObservationCapture"];
  playSoundOnControllers: HostRuntime["playSoundOnControllers"];
  settings: HostRuntime["settings"];
};

const toHostState = (state: AirJamConnectionState): AirJamHostState => ({
  roomId: state.roomId,
  connectionStatus: state.connectionStatus,
  players: state.players,
  lastError: state.lastError,
  queuePosition: state.queuePosition,
  mode: state.mode,
  runtimeState: state.runtimeState,
  awaitsPeople: state.awaitsPeople,
  controllerOrientation: state.controllerOrientation,
  matchPhase: state.matchPhase,
});

/**
 * Read the mounted host runtime API.
 *
 * Use this inside the explicit `airjam.Host` runtime boundary. Runtime ownership
 * is mounted once at the boundary; child
 * code reads from that runtime through this hook.
 *
 * This hook is runtime-aware:
 * - standalone: creates/reconnects host rooms directly
 * - arcade iframe runtime: auto-detects `aj_room` + `aj_cap` and bridges through the platform-owned host session
 *
 * This hook no longer creates host runtime side effects.
 *
 * **Features:**
 * - Automatic room creation and management
 * - Real-time player join/leave events
 * - Haptic feedback and toast notifications
 * - Runtime state synchronization
 *
 * @returns API object with state and functions
 *
 * @example Basic usage
 * ```tsx
 * const HostView = () => {
 *   const host = useAirJamHost();
 *
 *   return (
 *     <div>
 *       <h1>Room: {host.roomId}</h1>
 *       <QRCode value={host.joinUrl} />
 *       <p>Players: {host.players.length}</p>
 *       <button
 *         onClick={
 *           host.runtimeState === "playing"
 *             ? host.pauseRuntime
 *             : host.resumeRuntime
 *         }
 *       >
 *         {host.runtimeState === "playing" ? "Pause" : "Resume"}
 *       </button>
 *     </div>
 *   );
 * };
 * ```
 *
 * @example Sending haptic feedback
 * ```tsx
 * const handleHit = (playerId: string) => {
 *   host.sendSignal("HAPTIC", { pattern: "heavy" }, playerId);
 * };
 * ```
 */
export function useAirJamHost(): AirJamHostApi;
export function useAirJamHost<TSelected>(
  selector: (state: AirJamHostState) => TSelected,
): TSelected;
export function useAirJamHost<TSelected = AirJamHostApi>(
  selector?: (state: AirJamHostState) => TSelected,
): AirJamHostApi | TSelected {
  useAssertSessionScope("host", "useAirJamHost");

  const { store } = useAirJamContext();
  const selectedState = useStore(
    store,
    useShallow((state) => {
      const hostState = toHostState(state);
      return selector ? selector(hostState) : hostState;
    }),
  );
  const runtime = useContext(
    hostRuntimeContext,
  ) as AirJamHostRuntimeControls | null;
  if (!runtime) {
    throw createAirJamDiagnosticError(
      "AJ_SCOPE_MISMATCH",
      "useAirJamHost requires a mounted host runtime boundary. Wrap the host tree with <airjam.Host> before reading host state.",
      {
        hookName: "useAirJamHost",
        expectedScope: "host",
        receivedScope: "host",
      },
    );
  }

  if (selector) {
    return selectedState as TSelected;
  }

  return {
    ...(selectedState as AirJamHostState),
    ...runtime,
  };
}
