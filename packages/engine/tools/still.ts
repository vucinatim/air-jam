import { Session } from "node:inspector/promises";
import {
  button,
  component,
  defineAirJamInput,
  defineGame,
  float,
  int,
  oneOf,
  position3,
  prefab,
  rule,
  stick,
  stopwatch,
  system,
  vec3,
} from "../src/index";
import { networkProfiles, pretendMatch } from "../src/testing";

/**
 * What things that stand still cost: `pnpm run still [things] [profile]`. Run it
 * under `perf stat -e instructions:u` with and without things to compare.
 */
const things = Number(process.argv[2] ?? 0);
const isProfiled = process.argv[3] === "profile";
const MOVING = 30;

const controls = defineAirJamInput({ move: stick(), hit: button("held") });
const Body = component("body", {
  position: position3(),
  velocity: vec3(),
  facing: float(),
});
const Hero = component("hero", { health: float(100), hit: stopwatch() });
const Beast = component("beast", {
  health: float(10),
  act: oneOf("walk", "strike"),
  since: stopwatch(),
});
const Thing = component("thing", {
  position: position3(),
  worth: int(1),
  kind: oneOf("stone", "stick", "leaf"),
  since: stopwatch(),
});
const HeroBody = prefab("hero", [Body, Hero]);
const BeastBody = prefab("beast", [Body, Beast]);
const ThingBody = prefab("thing", [Thing]);

const game = defineGame({
  name: "still",
  input: controls,
  world: [Body, Hero, Beast, Thing],
  prefabs: [HeroBody, BeastBody, ThingBody],
  players: 2,
  awaitsPlayers: true,
  systems: [
    rule("seat", ({ world, random }) => {
      for (const { id } of world.players)
        if (!world.each(Hero).some(({ owner }) => owner === id))
          world.spawn(HeroBody, { owner: id });
      if (world.each(Beast).length > 0) return;
      const anywhere = () => ({
        x: random() * 90 - 45,
        y: 0,
        z: random() * 90 - 45,
      });
      for (let index = 0; index < MOVING; index += 1)
        world.spawn(BeastBody, { body: { position: anywhere() } });
      for (let index = 0; index < things; index += 1)
        world.spawn(ThingBody, { thing: { position: anywhere() } });
    }),
    system("move", [Body, Hero], ({ self, seen, input, dt }) => {
      const { move } = input(controls);
      self.body.position.x += move.x * dt * 6;
      self.body.position.z += move.y * dt * 6;
      for (const { body } of seen.each(Body, Beast))
        if (Math.abs(body.position.x - self.body.position.x) < 1)
          self.hero.health -= dt;
    }),
    rule("walk", ({ world, tick, dt }) => {
      for (const { id, body } of world.each(Body, Beast)) {
        body.facing = Math.sin(tick / 40 + id);
        body.position.x += Math.sin(body.facing) * 3 * dt;
        body.position.z += Math.cos(body.facing) * 3 * dt;
      }
    }),
  ],
});

const match = pretendMatch(game, {
  bots: [1, 2].map((each) => ({ now }: { now: number }) => ({
    move: { x: Math.sin(now / 700 + each), y: Math.cos(now / 900) },
    hit: false,
  })),
  network: networkProfiles.good,
  seed: 3,
});
match.play(3);
const took = { server: 0, page: 0 };
const timed = <Given extends unknown[]>(
  target: { [name: string]: unknown },
  name: string,
  into: keyof typeof took,
) => {
  const inner = (target[name] as (...given: Given) => void).bind(target);
  target[name] = (...given: Given) => {
    const began = performance.now();
    inner(...given);
    took[into] += performance.now() - began;
  };
};
timed(match.authority as never, "advance", "server");
timed(match.clients.get(1) as never, "frame", "page");
const session = new Session();
if (isProfiled) {
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.start");
}
const SECONDS = 20;
match.play(SECONDS);
if (isProfiled) {
  const { profile } = await session.post("Profiler.stop");
  const own = new Map<string, number>();
  for (const { callFrame, hitCount } of profile.nodes) {
    const name = `${callFrame.functionName} ${callFrame.url.split("/").at(-1)}:${callFrame.lineNumber + 1}`;
    own.set(name, (own.get(name) ?? 0) + (hitCount ?? 0));
  }
  const all = [...own.values()].reduce((sum, hits) => sum + hits, 0);
  for (const [name, hits] of [...own]
    .sort((one, other) => other[1] - one[1])
    .slice(0, 26))
    console.log(`${((hits / all) * 100).toFixed(1).padStart(5)} %  ${name}`);
}
console.log(
  `${things} things: a step ${(took.server / SECONDS / 60).toFixed(3)} ms, a picture ${(took.page / SECONDS / 60).toFixed(3)} ms, corrections ${match.clients.get(1)!.report.movedByCorrections.toFixed(4)}`,
);
