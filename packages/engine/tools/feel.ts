import { networkProfiles, pretendMatch } from "../src/testing";
import { ballArena, ballChaser, Body, Hit } from "../tests/ball-arena";

/**
 * Measures how an online match feels on each pretend network, medians and
 * worst moments, beside the same match on a perfect line:
 * `pnpm --filter @air-jam/engine feel [seconds] [players]`.
 */
const SEEDS = [5, 6, 7];
const seconds = Number(process.argv[2] ?? 20);
const players = Number(process.argv[3] ?? 2);

const spread = (values: number[]) => {
  const sorted = values.sort((one, other) => one - other);
  const at = (share: number) =>
    (
      sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ??
      0
    )
      .toFixed(3)
      .padStart(6);
  return `${at(0.5)} ${at(0.99)} ${at(1)}`;
};

console.log(
  `${players} players, ${seconds} s each on ${SEEDS.length} seeds. How much a drawn step differs from the one before, in arena units: median, 99th of 100, worst.\n`,
);
for (const [name, network] of Object.entries(networkProfiles)) {
  const rough = { own: [], rivals: [], ball: [] } as Record<string, number[]>;
  const totals = { corrections: 0, coasted: 0, missed: 0, steps: 0 };
  const hits = { seen: 0, counted: 0 };
  let line = "";
  for (const seed of SEEDS) {
    const match = pretendMatch(ballArena, {
      bots: Array.from({ length: players }, ballChaser),
      network,
      seed,
    });
    match.play(5);
    const before = { ...match.clients.get(1)!.report };
    match.clients.get(1)!.on(Hit, ({ by }) => {
      if (by === 1) hits.seen += 1;
    });
    match.clients.get(2)!.on(Hit, ({ by }) => {
      if (by === 1) hits.counted += 1;
    });
    const last = new Map<number, [number, number, number, number]>();
    match.play(seconds, ({ player, client }) => {
      if (player !== 1) return;
      for (const { id, owner, body } of client.world.each(Body)) {
        const { x, y } = body.position;
        const [oldX, oldY, oldStepX, oldStepY] = last.get(id) ?? [x, y, 0, 0];
        const [stepX, stepY] = [x - oldX, y - oldY];
        const kind =
          owner === null ? "ball" : owner === client.me ? "own" : "rivals";
        rough[kind].push(Math.hypot(stepX - oldStepX, stepY - oldStepY));
        last.set(id, [x, y, stepX, stepY]);
      }
    });
    const { report } = match.clients.get(1)!;
    const controls = match.authority.controlsReport(1)!;
    const traffic = match.traffic(1);
    totals.corrections += report.corrections - before.corrections;
    totals.coasted += report.coastedFrames - before.coastedFrames;
    totals.missed += controls.missed;
    totals.steps += controls.steps;
    line = `others held back ${report.behindMs.toFixed(0)} ms on top of the ${network.delayMs} ms trip, down ${(traffic.down / 1000).toFixed(1)} and up ${(traffic.up / 1000).toFixed(1)} kB/s`;
  }
  const played = seconds * SEEDS.length;
  console.log(
    `${name}: ${line}\n  corrections ${(totals.corrections / played).toFixed(2)}/s, frames without news ${((totals.coasted / played / 60) * 100).toFixed(2)}%, steps without controls ${((totals.missed / totals.steps) * 100).toFixed(2)}%, own hits seen ${hits.seen} and counted ${hits.counted}`,
  );
  for (const [kind, values] of Object.entries(rough))
    console.log(`  ${kind.padEnd(7)}${spread(values)}`);
}
