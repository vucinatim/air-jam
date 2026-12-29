import type { GameEvent } from "../src/declarations";
import type { PlayerId } from "../src/fields";
import type { Game } from "../src/game";
import type { Happening } from "../src/step";
import {
  networkProfiles,
  pretendMatch,
  type Bot,
  type NetworkProfile,
  type PretendMatch,
} from "../src/testing";
import type { World } from "../src/world";

/**
 * Breaks a match on purpose and tells what somebody at a screen would notice.
 * It is played over pretend lines and in no real time, so a busy machine
 * changes nothing about it.
 */

/** A phone that lends its connection, with somebody walking about. */
const hotspot: NetworkProfile = {
  delayMs: 45,
  jitterMs: 35,
  loss: 0.01,
  carries: "stream",
  pauses: { everyMs: 5_000, lastMs: 450 },
};
export const lines = { ...networkProfiles, hotspot };
export type LineName = keyof typeof lines;

/** What happens to them: each is told every second which second it is. */
export type Trouble = (match: PretendMatch, second: number) => void;

export interface Evening {
  readonly players: number;
  readonly line: LineName;
  /** Those whose line is another one than the others'. */
  readonly own?: Readonly<Record<number, LineName>>;
  readonly trouble?: Trouble;
}

/** One screen over the whole time. */
class Screen {
  readonly places = new Map<number, [x: number, y: number, z: number]>();
  readonly jumps = new Map<number, number>();
  drawnAt: number | null = null;
  shown = 0;
  movedAt = 0;
  corrected: number | null = null;
  /** Metres others went in one picture beyond what anybody can. */
  farthest = 0;
  leaps = 0;
  /** Metres their own figure was put right in one picture, and in all. */
  ownFarthest = 0;
  ownSum = 0;
  /** The longest the world stood on this screen while the page itself drew. */
  stoodMs = 0;
  /** When each step of their own was taken here, by step. */
  readonly takenAt = new Map<number, number>();
  taken = 0;
  answered = 0;
  /** How long after a step of theirs the match's word on that very step was here. */
  readonly answers: number[] = [];
  /** How often they hit something, as the match counts it, and how long the news took of each they heard of. */
  hits = 0;
  readonly hitsTold: number[] = [];
  /** The run of the match their steps are counted in; another one counts anew. */
  run = 0;
  /** How far their own steps are ahead of the newest news: a gap between clocks, not a wait. */
  readonly ahead: number[] = [];
  apartMs = 0;
  backAt = Number.NEGATIVE_INFINITY;
  pictures = 0;
  readonly behind: number[] = [];
}

const at = (values: readonly number[], share: number): number =>
  [...values].sort((one, other) => one - other)[
    Math.min(values.length - 1, Math.floor(values.length * share))
  ] ?? 0;

/** A leap that is seen, in the game's unit. */
const SEEN = 0.3;
const BACK_MS = 500;
/** What comes in first is loading, not playing. */
const WARM_SECONDS = 5;

export const playEvening = (
  game: Game,
  { players, line, own = {}, trouble }: Evening,
  {
    bot,
    seconds,
    fastest,
    seed = 5,
    hit,
  }: {
    bot: () => Bot;
    seconds: number;
    /** Faster than this nobody moves by themselves, in the game's unit a second. */
    fastest: number;
    seed?: number;
    /** An event only the match decides, such as a kill, and whose doing it was. */
    hit?: {
      readonly event: GameEvent;
      readonly by: (values: never, world: World) => PlayerId | null;
    };
  },
) => {
  const match = pretendMatch(
    { ...game, players },
    { bots: Array.from({ length: players }, bot), network: lines[line], seed },
  );
  for (const [player, name] of Object.entries(own))
    match.lines.set(Number(player), lines[name]);
  match.play(WARM_SECONDS);
  const screens = new Map(
    [...match.clients.keys()].map((player) => [player, new Screen()]),
  );
  const before = new Map(
    [...match.clients.keys()].map((player) => {
      const { down, up } = match.traffic(player);
      return [player, [down * match.now, up * match.now] as const];
    }),
  );
  for (const [player, client] of match.clients) {
    const screen = screens.get(player)!;
    const { tick, taken } = client as unknown as Record<string, number>;
    screen.taken = tick;
    screen.answered = taken;
    screen.run = client.run;
    if (!hit) continue;
    // What is told says itself in which step it happened, so nothing is paired by its turn.
    const page = client as unknown as { tell(happening: Happening): void };
    const tell = page.tell.bind(client);
    page.tell = (happening) => {
      const { event, values, step, tick: at } = happening;
      const isTheirs =
        event === hit.event &&
        hit.by(values as never, client.world as World) === player;
      const from = isTheirs ? screen.takenAt.get(step ?? at) : undefined;
      if (from !== undefined) screen.hitsTold.push(match.now - from);
      tell(happening);
    };
  }
  /** Notes in which of their steps somebody hit, as the match counts it. */
  const listen = () => {
    const { authority } = match;
    const step = authority.match.step.bind(authority.match);
    authority.match.step = (arrivals) => {
      const result = step(arrivals);
      for (const { event, values } of result.happenings) {
        if (event !== hit?.event) continue;
        const player = hit.by(values as never, authority.match.world);
        if (player !== null) screens.get(player)!.hits += 1;
      }
      return result;
    };
    return authority;
  };
  let heardOf = listen();
  const from = match.now;
  for (let second = 0; second < seconds; second += 1) {
    trouble?.(match, second);
    if (match.authority !== heardOf) heardOf = listen();
    match.play(1, ({ player, client, now }) => {
      const screen = screens.get(player)!;
      const world = client.world as World;
      const { report } = client;
      const tookMs = screen.drawnAt === null ? 0 : now - screen.drawnAt;
      screen.drawnAt = now;
      screen.pictures += 1;
      if (client.status.phase !== "playing") {
        screen.apartMs += tookMs;
        screen.backAt = now;
      }
      // A page that stood itself says nothing of the match.
      const isWhole = tookMs < 100;
      // Going on by itself it slows to a rest, and a crawl is a stand to whoever looks.
      const isMoving =
        world.tick - screen.shown > (0.1 * tookMs * game.stepsPerSecond) / 1000;
      if (isMoving || !isWhole) screen.movedAt = now;
      screen.shown = world.tick;
      screen.stoodMs = Math.max(screen.stoodMs, now - screen.movedAt);
      const { movedByCorrections } = report;
      const put = movedByCorrections - (screen.corrected ?? movedByCorrections);
      screen.corrected = movedByCorrections;
      screen.ownFarthest = Math.max(screen.ownFarthest, put);
      screen.ownSum += put;
      screen.ahead.push((report.aheadSteps * 1000) / game.stepsPerSecond);
      // Looked up inside the page, for nothing outside needs to know it.
      const { tick, taken } = client as unknown as Record<string, number>;
      if (client.run !== screen.run) {
        screen.run = client.run;
        screen.takenAt.clear();
        screen.taken = tick;
        screen.answered = taken;
      }
      for (; screen.taken < tick; screen.taken += 1)
        screen.takenAt.set(screen.taken + 1, now);
      for (; screen.answered < taken; screen.answered += 1) {
        const from = screen.takenAt.get(screen.answered + 1);
        if (from !== undefined) screen.answers.push(now - from);
      }
      screen.behind.push(report.behindMs);
      for (const slot of world.living()) {
        const owner = world.owners.array[slot];
        const place = world.placeOf(slot);
        if (owner === 0 || owner === client.me || !place) continue;
        const id = world.ids.array[slot];
        const jumps = world.jumps.array[slot];
        const old = screen.places.get(id);
        const [x, y, z = 0] = place;
        screen.places.set(id, [x, y, z]);
        const isMeant = screen.jumps.get(id) !== jumps;
        screen.jumps.set(id, jumps);
        // Where everybody is by now, after one was away, is news and no leap.
        if (!old || isMeant || now - screen.backAt < BACK_MS) continue;
        const beyond =
          Math.hypot(x - old[0], y - old[1], z - old[2]) -
          (fastest * Math.max(tookMs, 1000 / 60)) / 1000;
        if (beyond > SEEN) screen.leaps += 1;
        screen.farthest = Math.max(screen.farthest, beyond);
      }
    });
  }
  const { tick } = match.authority.match.world;
  return {
    match,
    tick,
    noticed: [...screens].map(([player, screen]) => {
      const { down, up } = match.traffic(player);
      const [downBefore, upBefore] = before.get(player)!;
      const rate = (all: number, was: number) =>
        (all * match.now - was) / (match.now - from) / 1000;
      const missed = match.authority.controlsReport(player);
      return {
        player,
        othersLeap: screen.farthest,
        leaps: screen.leaps,
        ownLeap: screen.ownFarthest,
        ownMetresAMinute: (screen.ownSum / seconds) * 60,
        stoodMs: screen.stoodMs,
        answeredMs: at(screen.answers, 0.5),
        answeredLateMs: at(screen.answers, 0.99),
        hits: screen.hits,
        hitsUntold: screen.hits - screen.hitsTold.length,
        hitToldMs: at(screen.hitsTold, 0.5),
        hitToldLateMs: at(screen.hitsTold, 0.95),
        aheadMs: at(screen.ahead, 0.5),
        behindMs: at(screen.behind, 0.5),
        apartMs: screen.apartMs,
        downKb: rate(down, downBefore),
        upKb: rate(up, upBefore),
        stepsMissed: missed ? missed.missed / Math.max(1, missed.steps) : 0,
      };
    }),
  };
};
export type Noticed = ReturnType<typeof playEvening>["noticed"][number];

/** Somebody freezes, sleeps, falls out or comes back, one after another, and the server too. */
const hourOf =
  (...happens: readonly [every: number, first: number, what: Trouble][]) =>
  (match: PretendMatch, second: number): void => {
    for (const [every, first, what] of happens)
      if (second >= first && (second - first) % every === 0)
        what(match, second);
  };

let saved: Uint8Array | null = null;
/** A host saves every second, so another machine goes on from a moment ago. */
const save: Trouble = (match) => (saved = match.authority.save());
const throwOut: Trouble = (match) => match.restart(saved!);
export const troubles = {
  freeze: hourOf([12, 3, (match) => match.freeze(2, 4)]),
  hide: hourOf([20, 3, (match) => match.hide(2, 9)]),
  cut: hourOf(
    [16, 3, (match) => match.disconnect(2)],
    [16, 9, (match) => match.reconnect(2)],
  ),
  stall: hourOf([10, 3, (match) => match.stall(1)]),
  /** The machine is thrown out, and another goes on from its last save. */
  crash: hourOf([20, 9, save], [20, 10, throwOut]),
  /** One after another falls out and is back three seconds later. */
  come: (match: PretendMatch, second: number) => {
    const one = 2 + (Math.floor(second / 4) % (match.clients.size - 1));
    if (second % 4 === 0) match.disconnect(one);
    if (second % 4 === 3) match.reconnect(one);
  },
  everything: hourOf(
    [15, 2, (match) => match.freeze(2, 3)],
    [18, 5, (match) => match.disconnect(3)],
    [18, 9, (match) => match.reconnect(3)],
    [20, 1, (match) => match.hide(4, 6)],
    [25, 7, save],
    [25, 8, throwOut],
    [14, 12, (match) => match.stall(0.7)],
  ),
} satisfies Record<string, Trouble>;

const five = { players: 5, line: "good" } as const;
/** What is asked of every game. The person whose evening goes wrong is the second. */
export const evenings: Readonly<Record<string, Evening>> = {
  "two, good lines": { players: 2, line: "good" },
  "five, good lines": five,
  "five, all far away": { players: 5, line: "far" },
  "five, all losing packets": { players: 5, line: "bad" },
  "five, all on awful lines": { players: 5, line: "awful" },
  "five, all on hotspots": { players: 5, line: "hotspot" },
  "one far away": { ...five, own: { 2: "far" } },
  "one on a hotspot": { ...five, own: { 2: "hotspot" } },
  "one on an awful line": { ...five, own: { 2: "awful" } },
  "one with a full line": { ...five, own: { 2: "crowded" } },
  "one page freezes for 4 s": { ...five, trouble: troubles.freeze },
  "one page sleeps for 9 s": { ...five, trouble: troubles.hide },
  "one line cut for 6 s": { ...five, trouble: troubles.cut },
  "the server stands for 1 s": { ...five, trouble: troubles.stall },
  "the server is thrown out": { ...five, trouble: troubles.crash },
  "they come and go": { ...five, trouble: troubles.come },
  "everything at once": {
    ...five,
    own: { 2: "hotspot", 3: "far", 5: "bad" },
    trouble: troubles.everything,
  },
};
