import { describe, expect, it, vi } from "vitest";
import { AIR_JAM_PROTOCOL_V2 } from "../src/contracts/v2";
import { localInputOperationSchema } from "../src/core/local-input";
import { stagePictureRequestSchema } from "../src/runtime/contracts/stage-picture";
import {
  AIRJAM_BRIDGE_INIT,
  AIRJAM_GAME_SETTINGS_UPDATE,
  AIRJAM_SETTINGS_SYNC,
  airJamGameSettingsUpdateMessageSchema,
  createBridgeHandshake,
  isAirJamSettingsSyncMessage,
  parseAirJamBridgeInitMessage,
} from "../src/runtime/iframe-bridge";
import { localSeatKeyboardSchema } from "../src/runtime/local-seats";
import { requestEmbeddingRoom } from "../src/runtime/room-bridge";
import { DEFAULT_SURFACE_SETTINGS } from "../src/settings/platform-settings";

describe("iframe bridge contracts", () => {
  it("creates a valid v2 handshake for arcade runtime bridge", () => {
    const handshake = createBridgeHandshake({
      sdkVersion: "1.2.3",
      runtimeKind: "arcade-runtime",
      capabilityFlags: { settingsSync: true },
    });

    expect(handshake).toEqual({
      protocolVersion: AIR_JAM_PROTOCOL_V2,
      sdkVersion: "1.2.3",
      runtimeKind: "arcade-runtime",
      capabilityFlags: { settingsSync: true },
    });
  });

  it("parses valid bridge init messages and rejects invalid ones", () => {
    const initMessage = {
      type: AIRJAM_BRIDGE_INIT,
      payload: {
        handshake: createBridgeHandshake({
          sdkVersion: "1.0.0",
          runtimeKind: "arcade-runtime",
        }),
      },
    };

    expect(parseAirJamBridgeInitMessage(initMessage)).toEqual(initMessage);
    expect(parseAirJamBridgeInitMessage({ type: "NOPE" })).toBeNull();
  });

  it("recognizes settings sync messages", () => {
    expect(
      isAirJamSettingsSyncMessage({
        type: AIRJAM_SETTINGS_SYNC,
        payload: {
          settings: DEFAULT_SURFACE_SETTINGS,
        },
      }),
    ).toBe(true);

    expect(
      isAirJamSettingsSyncMessage({
        type: AIRJAM_SETTINGS_SYNC,
        payload: {
          settings: {
            ...DEFAULT_SURFACE_SETTINGS,
            audio: { volume: "loud", music: 1, effects: 1 },
          },
        },
      }),
    ).toBe(false);
  });

  it("asks the parent for a room only when a link opens, with one port per link", () => {
    const postMessage = vi.fn();
    const connector = requestEmbeddingRoom({
      parent: {
        window: { postMessage } as unknown as Window,
        origin: "https://arcade.test",
      },
      role: "host",
      context: { arcadeSurface: { epoch: 2, kind: "game", gameId: "pong" } },
    });
    expect(postMessage).not.toHaveBeenCalled();
    const handlers = { open: vi.fn(), message: vi.fn(), close: vi.fn() };
    const first = connector({ role: "host", code: null }, handlers);
    connector({ role: "host", code: null }, handlers);
    expect(postMessage).toHaveBeenCalledTimes(2);
    const [message, origin, transfer] = postMessage.mock.calls[0] ?? [];
    expect(origin).toBe("https://arcade.test");
    expect(message).toMatchObject({
      type: "AIRJAM_ROOM_BRIDGE_REQUEST",
      payload: {
        role: "host",
        arcadeSurface: { epoch: 2, kind: "game", gameId: "pong" },
      },
    });
    expect(transfer[0]).not.toBe(postMessage.mock.calls[1]?.[2][0]);
    first.close();
  });

  it("reads past fields a later platform adds to anything it tells a published game", () => {
    const later = { later: true };
    const messages: [
      { safeParse(value: unknown): { success: boolean } },
      object,
    ][] = [
      [
        airJamGameSettingsUpdateMessageSchema,
        {
          type: AIRJAM_GAME_SETTINGS_UPDATE,
          payload: { requestId: "1", patch: {}, expectedRevision: 0, ...later },
        },
      ],
      [
        localSeatKeyboardSchema,
        {
          type: "airjam.local-seat.keyboard",
          event: { kind: "keyup", code: "KeyA", ...later },
        },
      ],
      [localInputOperationSchema, { op: "press", control: "fire", hold: 1 }],
      [
        stagePictureRequestSchema,
        { type: "AIRJAM_STAGE_PICTURE", requestId: "1" },
      ],
    ];
    for (const [schema, message] of messages)
      expect(schema.safeParse({ ...message, ...later }).success).toBe(true);
  });
});
