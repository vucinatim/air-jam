import { SimulationClock } from "@air-jam/sdk/core";
import type { PlayerProfile } from "@air-jam/sdk/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pongSimulation } from "../../../src/game/engine/pong-simulation";
import { pongStore } from "../../../src/game/stores/pong-store";

const human: PlayerProfile = { id: "alpha", label: "Alpha" };
const settings = {
  paddleSpeed: 720,
  ballSpeed: 360,
  get countdownSeconds() {
    return 3;
  },
};
const controller = {
  actorId: human.id,
  role: "controller" as const,
  players: [
    {
      ...human,
      number: 1,
      color: "#ffffff",
      kind: "phone" as const,
      connected: true,
    },
  ],
  now: 0,
  settings: {},
};

const startMatchAgainstBot = () => {
  const reconnecting: string[] = [];
  const clock = openScreen(reconnecting);
  const actions = pongStore.getState().actions;
  actions.joinTeam(controller, { team: "team1" });
  actions.setBotCount(controller, { team: "team2", count: 1 });
  actions.startMatch(controller, undefined);
  return { clock, reconnecting };
};

/** A screen's simulation, begun where the last one stood; its store actions run on its game time. */
const openScreen = (reconnecting: string[], startTick = 0) => {
  const clock = new SimulationClock(
    pongSimulation,
    {
      beginStep: () => {},
      input: () => ({ direction: 0 }),
      players: () => [human],
      reconnectingPlayerIds: () => reconnecting,
      settings: () => settings,
      playing: () => true,
    },
    7,
    startTick,
  );
  const asHost = (action: "callServe" | "beginRally") => () => {
    const host = { ...controller, role: "host" as const, now: clock.timeMs };
    pongStore.getState().actions[action](host, undefined);
    return Promise.resolve({ status: "accepted" });
  };
  vi.spyOn(pongStore, "actions", "get").mockReturnValue({
    ...pongStore.actions,
    callServe: asHost("callServe"),
    beginRally: asHost("beginRally"),
  } as typeof pongStore.actions);
  return clock;
};

const secondsOfPlay = (
  clock: { advance: (ms: number) => void },
  seconds: number,
) => clock.advance(seconds * 1000);

afterEach(() => {
  vi.restoreAllMocks();
  pongStore.getState().actions.returnToLobby(controller, undefined);
});

describe("Pong waits for a seated player whose phone dropped", () => {
  it("holds the ball, paddles and score until they are back", () => {
    const { clock, reconnecting } = startMatchAgainstBot();
    secondsOfPlay(clock, 4);
    expect(clock.sim.countdown).toBeNull();

    reconnecting.push(human.id);
    clock.advance(clock.stepMs);
    const held = structuredClone(clock.sim.buffers.current);
    const tick = clock.sim.tick;
    secondsOfPlay(clock, 30);

    expect(clock.sim.waitingFor).toEqual([human.id]);
    expect(clock.sim.buffers.current).toEqual(held);
    expect(clock.sim.tick).toBe(tick);
    expect(pongStore.getState().scores).toEqual({ team1: 0, team2: 0 });
  });

  it("re-serves after the countdown once they are back", () => {
    const { clock, reconnecting } = startMatchAgainstBot();
    secondsOfPlay(clock, 4);
    reconnecting.push(human.id);
    secondsOfPlay(clock, 5);

    reconnecting.length = 0;
    clock.advance(clock.stepMs);
    expect(clock.sim.waitingFor).toEqual([]);
    expect(clock.sim.countdown).toBe(settings.countdownSeconds);
    expect(clock.sim.buffers.current).toMatchObject({
      ballX: expect.any(Number),
      awaitingServe: false,
    });
    const servedFrom = clock.sim.buffers.current.ballX;

    secondsOfPlay(clock, 2);
    expect(clock.sim.buffers.current.ballX).toBe(servedFrom);
    secondsOfPlay(clock, 2);
    expect(clock.sim.countdown).toBeNull();
    expect(clock.sim.buffers.current.ballX).not.toBe(servedFrom);
  });

  it("goes on with a serve countdown when the screen reloads, and serves again after a rally", () => {
    const { clock, reconnecting } = startMatchAgainstBot();
    secondsOfPlay(clock, 1.5);
    expect(clock.sim.countdown).toBe(2);
    // Drawn before the first step, while the match may still wait for its people.
    const reloaded = openScreen(reconnecting, clock.ticks);
    expect(reloaded.sim.countdown).toBe(2);
    secondsOfPlay(reloaded, 1.6);
    expect(reloaded.sim.countdown).toBeNull();

    const again = openScreen(reconnecting, reloaded.ticks);
    again.advance(clock.stepMs);
    expect(again.sim.countdown).toBe(settings.countdownSeconds);
    expect(pongStore.getState().scores).toEqual({ team1: 0, team2: 0 });
  });

  it("serves once when the screen reloads just before the ball leaves", () => {
    const { clock, reconnecting } = startMatchAgainstBot();
    clock.advance(2_990);
    const reloaded = openScreen(reconnecting, clock.ticks);
    expect(reloaded.sim.countdown).toBe(1);
    reloaded.advance(clock.stepMs);
    const servedFrom = reloaded.sim.buffers.current.ballX;
    secondsOfPlay(reloaded, 0.1);
    expect(reloaded.sim.countdown).toBeNull();
    expect(reloaded.sim.buffers.current.ballX).not.toBe(servedFrom);
  });

  it("keeps a rally in play when the countdown setting changes", () => {
    const { clock } = startMatchAgainstBot();
    secondsOfPlay(clock, 3.25);
    vi.spyOn(settings, "countdownSeconds", "get").mockReturnValue(6);
    clock.advance(clock.stepMs);
    expect(clock.sim.countdown).toBeNull();
  });

  it("ignores reconnecting players who have no seat", () => {
    const { clock, reconnecting } = startMatchAgainstBot();
    reconnecting.push("spectator");
    secondsOfPlay(clock, 1);
    expect(clock.sim.waitingFor).toEqual([]);
    expect(clock.sim.tick).toBeGreaterThan(0);
  });
});
