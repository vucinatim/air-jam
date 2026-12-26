import {
  networkProfiles,
  pretendMatch,
  type NetworkProfile,
} from "@air-jam/engine/testing";
import { createBot } from "../src/game/bot";
import { suzu } from "../src/game/game";
import { SEATS } from "../src/game/garden";
import { BELL, DASH } from "../src/game/tuning";
import { Bell, Body, Ringer, Round, Seed } from "../src/game/world";
import { networkOf } from "../src/menu/line";

/**
 * Plays bots over each pretend network and looks for movement no rule allows:
 * anything drawn further from its last frame than its fastest speed could take it.
 *
 * `pnpm run feel [seconds] [network]`, where a network is one of the engine's
 * by name or a line as the strip shows it, such as `150,75,7.5` for its delay,
 * jitter and loss. DETAIL=1 lists every such frame.
 */
const seconds = Number(process.argv[2] ?? 40);
const asked = process.argv[3];
const [delay, jitter = 0, loss = 0] = (asked ?? "").split(",").map(Number);
const networks: Record<string, NetworkProfile> =
  Number.isFinite(delay) && asked
    ? { [asked]: networkOf({ delay, jitter, loss }) }
    : networkProfiles;
for (const [name, network] of Object.entries(networks)) {
  if (asked && name !== asked) continue;
  const jumps = { own: [], rival: [], bell: [], seed: [] } as Record<
    string,
    number[]
  >;
  let frames = 0;
  const match = pretendMatch(suzu, {
    bots: [createBot(), createBot()],
    network,
    seed: 11,
  });
  const last = new Map<number, { x: number; y: number }>();
  match.play(seconds, ({ player, client }) => {
    if (player !== 1) return;
    frames += 1;
    const { world } = client;
    // A new round puts everybody back in place, which is a jump on purpose.
    if (world.facts(Round).phase === "ready") return last.clear();
    for (const { id, owner, body } of world.each(Body)) {
      const { x, y } = body.position;
      const before = last.get(id);
      last.set(id, { x, y });
      if (!before) continue;
      const bell = world.get(id, Bell);
      const kind = bell
        ? "bell"
        : world.get(id, Seed)
          ? "seed"
          : owner === client.me
            ? "own"
            : "rival";
      const most = (bell ? BELL.fastest : DASH.speed) / 60;
      const beyond = Math.hypot(x - before.x, y - before.y) - most;
      // The player's own ringer is put back a moment before the round shown says so.
      const seat = owner && SEATS[owner - 1];
      if (seat && Math.hypot(x - seat.x, y - seat.y) < 0.6 && beyond > 1)
        continue;
      if (beyond <= 0.02) continue;
      jumps[kind].push(beyond);
      if (process.env.DETAIL)
        console.log(
          `  ${kind} ${beyond.toFixed(2)} m at ${(match.now / 1000).toFixed(2)} s, ${world.get(id, Ringer)?.ringer.act ?? ""}`,
        );
    }
  });
  const { corrections, behindMs } = match.clients.get(1)!.report;
  const say = Object.entries(jumps)
    .map(
      ([kind, all]) =>
        `${kind} ${all.length}${all.length ? ` (worst ${Math.max(...all).toFixed(2)} m)` : ""}`,
    )
    .join(", ");
  const { down, up } = match.traffic(1);
  console.log(
    `${name.padEnd(11)} ${frames} frames; too far: ${say}; ${corrections} corrections; rival ${Math.round(behindMs)} ms ago; ${Math.round(down / 100) / 10} kB/s down, ${Math.round(up / 100) / 10} up`,
  );
}
