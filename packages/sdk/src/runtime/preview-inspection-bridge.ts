import { z } from "zod";
import { resolvePhoneJoinUrl } from "../core/phone-join-url";
import { standardMatchPhaseSchema } from "../lifecycle";
import { controllerOrientationSchema } from "../room-protocol";
import type { ResolvedAirJamRuntimeTopology } from "../runtime-topology";
import {
  hostStateEpochSchema,
  subscribeHostStateOwners,
} from "./contracts/control";
import type { HostRuntimeInspectionContract } from "./contracts/inspection";
import { embeddedRuntimeParent } from "./embedded-parent";

const snapshotType = "AIRJAM_HOST_PREVIEW_SNAPSHOT";
const requestType = "AIRJAM_HOST_PREVIEW_INSPECT";

const snapshotSchema = z.object({
  hostAgentSupported: z.boolean().optional(),
  /**
   * The host posts `AIRJAM_HOST_REVEAL` once it is ready to be seen, so the
   * page may keep its cover up until then. Hosts from before the reveal omit it.
   */
  hostReveal: z.boolean().optional(),
  controllerOrientation: controllerOrientationSchema.optional(),
  /** The phase the game declares; absent while it declares none and from hosts on older SDKs. */
  matchPhase: standardMatchPhaseSchema.optional(),
  documentId: z.string().min(1).max(128).optional(),
  /**
   * Echoes the request this snapshot answers. The document sends its snapshots in order, so every earlier
   * one has arrived by the time its answer does.
   */
  requestId: z.string().min(1).max(64).optional(),
  stateEpochs: z
    .array(hostStateEpochSchema)
    .max(64)
    .refine(
      (epochs) =>
        new Set(epochs.map((entry) => entry.storeDomain)).size ===
        epochs.length,
      "State domains must have one reported owner.",
    )
    .optional(),
  roomId: z.string().max(8),
  joinUrl: z.string().max(4096),
  localControllerUrl: z.string().max(4096),
  joinUrlStatus: z.enum(["loading", "ready", "unavailable"]),
  connectionStatus: z.enum([
    "idle",
    "connecting",
    "connected",
    "disconnected",
    "reconnecting",
  ]),
  controllers: z
    .array(
      z.object({
        controllerId: z.string().min(1).max(128),
        connected: z.boolean(),
        /** The room's number for the player; absent from games on older SDKs. */
        number: z.number().int().min(1).optional(),
        /** The player's name and colour as the game shows them. */
        label: z.string().max(64).optional(),
        color: z.string().max(32).optional(),
      }),
    )
    .max(256),
});

export type HostPreviewSnapshot = z.infer<typeof snapshotSchema>;

/**
 * The game's snapshot, trusted only from its own frame and origin. Its local
 * controller link must lead to `controllerOrigin` for the same room: the
 * game's own origin, unless the screen serves its phones itself (the Arcade).
 */
export function readHostPreviewSnapshot(
  event: MessageEvent<unknown>,
  expectedWindow: Window,
  expectedOrigin: string,
  controllerOrigin = expectedOrigin,
): HostPreviewSnapshot | null {
  if (event.source !== expectedWindow || event.origin !== expectedOrigin)
    return null;
  const parsed = z
    .object({
      type: z.literal(snapshotType),
      snapshot: snapshotSchema,
    })
    .safeParse(event.data);
  if (!parsed.success) return null;
  const snapshot = parsed.data.snapshot;
  if (
    snapshot.joinUrlStatus === "ready" &&
    !resolvePhoneJoinUrl(snapshot.joinUrl)
  )
    return null;
  if (snapshot.localControllerUrl) {
    let join: URL;
    try {
      join = new URL(snapshot.localControllerUrl);
    } catch {
      return null;
    }
    if (
      join.origin !== controllerOrigin ||
      join.searchParams.get("room") !== snapshot.roomId ||
      join.username ||
      join.password
    )
      return null;
  }
  return snapshot;
}

export function requestHostPreviewSnapshot(
  target: Window,
  origin: string,
  requestId?: string,
) {
  target.postMessage(
    requestId ? { type: requestType, requestId } : { type: requestType },
    origin,
  );
}

const snapshotRequestSchema = z
  .object({
    type: z.literal(requestType),
    requestId: z.string().min(1).max(64).optional(),
  })
  .strict();

// Presentation inspection only: no callable host actions or game state cross this bridge.
export function publishEmbeddedHostPreview(
  inspection: HostRuntimeInspectionContract,
  topology: ResolvedAirJamRuntimeTopology,
  hostAgentSupported = false,
) {
  const parent = embeddedRuntimeParent(topology);
  if (!parent) return () => {};
  const publish = (requestId?: string) => {
    const snapshot: HostPreviewSnapshot = {
      hostAgentSupported,
      hostReveal: true,
      controllerOrientation: inspection.controllerOrientation,
      ...(inspection.matchPhase ? { matchPhase: inspection.matchPhase } : {}),
      documentId: inspection.documentId,
      ...(requestId ? { requestId } : {}),
      stateEpochs: inspection.stateEpochs,
      roomId: inspection.roomId,
      joinUrl: inspection.joinUrl,
      localControllerUrl: inspection.localControllerUrl,
      joinUrlStatus: inspection.joinUrlStatus,
      connectionStatus: inspection.connectionStatus,
      controllers: inspection.players.map(
        ({ id, number, connected, label, color }) => ({
          controllerId: id,
          number,
          connected,
          label,
          color,
        }),
      ),
    };
    parent.window.postMessage({ type: snapshotType, snapshot }, parent.origin);
  };
  const inspect = (event: MessageEvent<unknown>) => {
    if (event.source !== parent.window || event.origin !== parent.origin)
      return;
    const request = snapshotRequestSchema.safeParse(event.data);
    if (request.success) publish(request.data.requestId);
  };
  window.addEventListener("message", inspect);
  const unsubscribe = subscribeHostStateOwners(window, () => publish());
  publish();
  return () => {
    unsubscribe();
    window.removeEventListener("message", inspect);
  };
}
