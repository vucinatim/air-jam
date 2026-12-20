import type { AirJamControllerApi } from "../../hooks/use-air-jam-controller";
import type {
  AirJamHostApi,
  JoinUrlStatus,
} from "../../hooks/use-air-jam-host";
import type { StandardMatchPhase } from "../../lifecycle";
import type {
  AirJamPlayer,
  ConnectionStatus,
  RoomCode,
  RunMode,
} from "../../protocol";
import {
  type ControllerOrientation,
  type RuntimeState,
} from "../../room-protocol";
import { hostRuntimeDocumentId, readHostStateEpochs } from "./control";

type HostInspectionApi = Pick<
  AirJamHostApi,
  | "roomId"
  | "joinUrl"
  | "localControllerUrl"
  | "joinUrlStatus"
  | "connectionStatus"
  | "players"
  | "lastError"
  | "mode"
  | "runtimeState"
  | "matchPhase"
> & { controllerOrientation?: ControllerOrientation };

type ControllerInspectionApi = Pick<
  AirJamControllerApi,
  | "roomId"
  | "controllerId"
  | "connectionStatus"
  | "lastError"
  | "runtimeState"
  | "controllerOrientation"
  | "players"
  | "selfPlayer"
>;

export interface HostRuntimeInspectionContract {
  documentId?: string;
  stateEpochs?: ReturnType<typeof readHostStateEpochs>;
  role: "host";
  roomId: RoomCode;
  joinUrl: string;
  localControllerUrl: string;
  joinUrlStatus: JoinUrlStatus;
  connectionStatus: ConnectionStatus;
  players: readonly AirJamPlayer[];
  controllerOrientation?: ControllerOrientation;
  lastError?: string;
  mode: RunMode;
  runtimeState: RuntimeState;
  matchPhase: StandardMatchPhase | null;
}

export interface ControllerRuntimeInspectionContract {
  role: "controller";
  roomId: RoomCode | null;
  controllerId: string | null;
  connectionStatus: ConnectionStatus;
  players: readonly AirJamPlayer[];
  selfPlayer: AirJamPlayer | null;
  lastError?: string;
  runtimeState: RuntimeState;
  controllerOrientation: ControllerOrientation;
}

export type RuntimeInspectionContract =
  | HostRuntimeInspectionContract
  | ControllerRuntimeInspectionContract;

export const AIR_JAM_RUNTIME_INSPECTION_KEY = "__airJamRuntimeInspection";

export const createHostRuntimeInspectionContract = (
  api: HostInspectionApi,
): HostRuntimeInspectionContract => ({
  get documentId() {
    return typeof window === "undefined"
      ? undefined
      : hostRuntimeDocumentId(window);
  },
  get stateEpochs() {
    return typeof window === "undefined"
      ? undefined
      : readHostStateEpochs(window, api.roomId);
  },
  role: "host",
  roomId: api.roomId,
  joinUrl: api.joinUrl,
  localControllerUrl: api.localControllerUrl,
  joinUrlStatus: api.joinUrlStatus,
  connectionStatus: api.connectionStatus,
  players: api.players,
  controllerOrientation: api.controllerOrientation,
  lastError: api.lastError,
  mode: api.mode,
  runtimeState: api.runtimeState,
  matchPhase: api.matchPhase,
});

export const createControllerRuntimeInspectionContract = (
  api: ControllerInspectionApi,
): ControllerRuntimeInspectionContract => ({
  role: "controller",
  roomId: api.roomId,
  controllerId: api.controllerId,
  connectionStatus: api.connectionStatus,
  players: api.players,
  selfPlayer: api.selfPlayer,
  lastError: api.lastError,
  runtimeState: api.runtimeState,
  controllerOrientation: api.controllerOrientation,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isHostRuntimeInspectionContract = (
  value: unknown,
): value is HostRuntimeInspectionContract =>
  isRecord(value) &&
  value.role === "host" &&
  typeof value.roomId === "string" &&
  typeof value.joinUrl === "string" &&
  typeof value.localControllerUrl === "string" &&
  typeof value.joinUrlStatus === "string" &&
  typeof value.connectionStatus === "string" &&
  Array.isArray(value.players) &&
  typeof value.mode === "string" &&
  typeof value.runtimeState === "string";

const isControllerRuntimeInspectionContract = (
  value: unknown,
): value is ControllerRuntimeInspectionContract =>
  isRecord(value) &&
  value.role === "controller" &&
  (typeof value.roomId === "string" || value.roomId === null) &&
  (typeof value.controllerId === "string" || value.controllerId === null) &&
  typeof value.connectionStatus === "string" &&
  Array.isArray(value.players) &&
  typeof value.runtimeState === "string" &&
  typeof value.controllerOrientation === "string";

export const readRuntimeInspectionContract = (
  target: object,
): RuntimeInspectionContract | null => {
  const candidate = (target as Record<string, unknown>)[
    AIR_JAM_RUNTIME_INSPECTION_KEY
  ];
  if (isHostRuntimeInspectionContract(candidate)) {
    return candidate;
  }
  if (isControllerRuntimeInspectionContract(candidate)) {
    return candidate;
  }
  return null;
};

export const publishRuntimeInspectionContract = (
  target: object,
  contract: RuntimeInspectionContract | null,
): void => {
  const hostTarget = target as Record<string, unknown>;
  if (contract) {
    hostTarget[AIR_JAM_RUNTIME_INSPECTION_KEY] = contract;
    return;
  }

  delete hostTarget[AIR_JAM_RUNTIME_INSPECTION_KEY];
};
