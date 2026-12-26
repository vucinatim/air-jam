import { createStore, type StoreApi } from "zustand/vanilla";
import type { StandardMatchPhase } from "../lifecycle";
import type {
  AirJamPlayer,
  ConnectionRole,
  ConnectionStatus,
  RunMode,
} from "../protocol";
import type { ControllerOrientation, RuntimeState } from "../room-protocol";
import type { RoomSituation } from "./room-situation";

/** Whether a host's controller join link can be shown yet. */
export type JoinUrlStatus = "loading" | "ready" | "unavailable";

/** What a surface's bindings read about its room: who is in it and how it is going. */
export interface AirJamConnectionState {
  role: ConnectionRole | null;
  /**
   * Host only: which run of the game this page is in, counted from 1; zero
   * until a returning page hears whether its room still has one.
   */
  run: number;
  roomId: string | null;
  /** This phone's seat; null on a host. */
  controllerId: string | null;
  connectionStatus: ConnectionStatus;
  /** This host's place in the server's queue while its room waits to open. */
  queuePosition: number | null;
  /** How this surface stands with its room, for whoever tells the person. */
  situation: RoomSituation;
  mode: RunMode;
  runtimeState: RuntimeState;
  /** The pause is the host's own, until somebody is there to play on. */
  awaitsPeople: boolean;
  controllerOrientation: ControllerOrientation;
  /** Host only: the phase the game declares with `useHostMatchPhase`; null while it declares none. */
  matchPhase: StandardMatchPhase | null;
  players: AirJamPlayer[];
  lastError?: string;
  joinUrl: string;
  /** Host only: controller link for this computer, never for a phone QR. */
  localControllerUrl: string;
  joinUrlStatus: JoinUrlStatus;
  setRole: (role: ConnectionRole | null) => void;
  setRun: (run: number) => void;
  setRoomId: (roomId: string | null) => void;
  setControllerId: (controllerId: string | null) => void;
  setStatus: (status: ConnectionStatus) => void;
  setQueuePosition: (position: number | null) => void;
  setSituation: (situation: RoomSituation) => void;
  setMode: (mode: RunMode) => void;
  setRuntimeState: (state: RuntimeState, awaitsPeople?: boolean) => void;
  setControllerOrientation: (orientation: ControllerOrientation) => void;
  setMatchPhase: (phase: StandardMatchPhase | null) => void;
  setError: (message?: string) => void;
  setPlayers: (players: readonly AirJamPlayer[]) => void;
  resetRuntimeState: () => void;
  setJoinUrls: (
    joinUrl: string,
    localControllerUrl: string,
    joinUrlStatus: JoinUrlStatus,
  ) => void;
}

/** Players whose phone dropped and whose seat the room still holds. */
export const getReconnectingPlayerIds = (
  players: readonly AirJamPlayer[],
): string[] =>
  players.filter((player) => !player.connected).map((player) => player.id);

export const createConnectionStore = (): StoreApi<AirJamConnectionState> =>
  createStore<AirJamConnectionState>((set) => ({
    role: null,
    run: 0,
    roomId: null,
    controllerId: null,
    connectionStatus: "idle",
    queuePosition: null,
    situation: { kind: "settled" },
    mode: "standalone",
    runtimeState: "playing",
    awaitsPeople: false,
    controllerOrientation: "portrait",
    matchPhase: null,
    players: [],
    lastError: undefined,
    joinUrl: "",
    localControllerUrl: "",
    joinUrlStatus: "loading",
    setRole: (role) => set({ role }),
    setRun: (run) => set({ run }),
    setRoomId: (roomId) => set({ roomId }),
    setControllerId: (controllerId) => set({ controllerId }),
    setStatus: (connectionStatus) => set({ connectionStatus }),
    setQueuePosition: (queuePosition) => set({ queuePosition }),
    setSituation: (situation) => set({ situation }),
    setMode: (mode) => set({ mode }),
    setRuntimeState: (runtimeState, awaitsPeople = false) =>
      set({ runtimeState, awaitsPeople }),
    setControllerOrientation: (controllerOrientation) =>
      set({ controllerOrientation }),
    setMatchPhase: (matchPhase) => set({ matchPhase }),
    setError: (message) => set({ lastError: message }),
    setPlayers: (players) => set({ players: [...players] }),
    resetRuntimeState: () =>
      set({
        runtimeState: "playing",
        awaitsPeople: false,
        controllerOrientation: "portrait",
      }),
    setJoinUrls: (joinUrl, localControllerUrl, joinUrlStatus) =>
      set({ joinUrl, localControllerUrl, joinUrlStatus }),
  }));
