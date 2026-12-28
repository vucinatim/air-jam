import { describe, expect, it } from "vitest";
import {
  button,
  component,
  defineAirJamInput,
  defineGame,
  event,
  facts,
  int,
  prefab,
  replay,
  rule,
  system,
  type PlayerId,
} from "../src/index";
import {
  networkProfiles,
  practiceOnline,
  pretendMatch,
  type Bot,
  type NetworkProfile,
} from "../src/testing";
import * as cards from "./arena";
import {
  ballArena,
  ballChaser,
  BallMark,
  Body,
  Fighter,
  Hit,
} from "./ball-arena";

const still: Bot = () => ({});

/** A light comes on again and again, and whoever grabs first after it has it. */
const grabbing = defineAirJamInput({ grab: button("pressed") });
const Light = facts("light", {
  shown: int(),
  taken: int(),
  first: int(),
  second: int(),
});
const Hand = component("hand", { grabs: int() });
const HandPrefab = prefab("hand", [Hand]);
const race = defineGame({
  name: "race",
  input: grabbing,
  world: [Light, Hand],
  prefabs: [HandPrefab],
  systems: [
    rule("light", ({ world, tick }) => {
      if (tick % 45 === 0) world.facts(Light).shown += 1;
      for (const { id } of world.players)
        if (!world.each(Hand).some(({ owner }) => owner === id))
          world.spawn(HandPrefab, { owner: id });
    }),
    system("grab", [Hand], ({ self, input }) => {
      if (input(grabbing).grab) self.hand.grabs += 1;
    }),
    rule("give", ({ world, random }) => {
      const light = world.facts(Light);
      const grabbed = world.each(Hand).filter(({ hand }) => hand.grabs > 0);
      for (const { hand } of grabbed) hand.grabs = 0;
      if (grabbed.length === 0 || light.taken === light.shown) return;
      light.taken = light.shown;
      const { owner } = grabbed[Math.floor(random() * grabbed.length)];
      light[owner === 1 ? "first" : "second"] += 1;
    }),
  ],
});
const quickHand = (): Bot => {
  let shown = 0;
  let grabAt = Number.POSITIVE_INFINITY;
  return ({ session, now, random }) => {
    const light = session.world.facts(Light);
    if (light.shown !== shown) {
      shown = light.shown;
      grabAt = now + 200 + random() * 100;
    }
    const grab = now >= grabAt;
    if (grab) grabAt = Number.POSITIVE_INFINITY;
    return { grab };
  };
};

/** The largest change of a drawn step, frame to frame, by what was drawn. */
const roughest = (network: NetworkProfile, seed: number) => {
  const match = pretendMatch(ballArena, {
    bots: [ballChaser(), ballChaser()],
    network,
    seed,
  });
  match.play(4);
  const last = new Map<
    number,
    { x: number; y: number; dx: number; dy: number }
  >();
  const worst = { own: 0, rival: 0, ball: 0 };
  match.play(8, ({ player, client }) => {
    if (player !== 1) return;
    for (const { id, owner, body } of client.world.each(Body)) {
      const { x, y } = body.position;
      const before = last.get(id);
      const dx = before ? x - before.x : 0;
      const dy = before ? y - before.y : 0;
      const kind =
        owner === null ? "ball" : owner === client.me ? "own" : "rival";
      if (before)
        worst[kind] = Math.max(
          worst[kind],
          Math.hypot(dx - before.dx, dy - before.dy),
        );
      last.set(id, { x, y, dx, dy });
    }
  });
  return worst;
};

/** Follows the rival as drawn and strikes whenever they are in reach on this screen. */
const hunter = (): Bot => {
  let struckAt = 0;
  return ({ session, now }) => {
    const fighters = session.world.each(Body, Fighter);
    const me = fighters.find(({ owner }) => owner === session.me);
    const rival = fighters.find(({ owner }) => owner !== session.me);
    if (!me || !rival) return {};
    const x = rival.body.position.x - me.body.position.x;
    const y = rival.body.position.y - me.body.position.y;
    const distance = Math.hypot(x, y) || 1;
    const hit = distance < 1.7 && now - struckAt > 450;
    if (hit) struckAt = now;
    const aim = { x: x / distance, y: y / distance };
    return { move: aim, aim, hit };
  };
};

const wanderer = (): Bot => {
  let until = 0;
  let move = { x: 1, y: 0 };
  return ({ now, random }) => {
    if (now > until) {
      until = now + 300 + random() * 600;
      const angle = random() * Math.PI * 2;
      move = { x: Math.cos(angle), y: Math.sin(angle) };
    }
    return { move };
  };
};

describe("an online match", () => {
  // A dash changes a drawn step by 24 / 60 and turning round adds 16 / 60;
  // anything rougher was not the game but the network showing through.
  it.each([
    ["far", networkProfiles.far],
    ["Mac's Wi-Fi", networkProfiles.macWifi],
    ["bad", networkProfiles.bad],
    ["awful", networkProfiles.awful],
    ["bad, dropping packets", networkProfiles.badPackets],
  ])(
    "draws nothing rougher than the game itself moves on a %s line",
    (_name, network) => {
      const worst = roughest(network, 5);
      expect(worst.own).toBeLessThan(0.67);
      expect(worst.rival).toBeLessThan(0.67);
      // The ball's time also runs up to a third faster or slower on its way
      // between a rival's moment and the player's.
      expect(worst.ball).toBeLessThan(0.9);
    },
  );

  it("lets a resting ball answer at once, however far the authority is", () => {
    const walker: Bot = ({ session, now }) => {
      const me = session.world
        .each(Body, Fighter)
        .find(({ owner }) => owner === session.me);
      const [ball] = session.world.each(Body, BallMark);
      if (!me || !ball || now < 4000) return {};
      const x = ball.body.position.x - me.body.position.x;
      const y = ball.body.position.y - me.body.position.y;
      const distance = Math.hypot(x, y);
      return { move: { x: x / distance, y: y / distance } };
    };
    const match = pretendMatch(ballArena, {
      bots: [walker, still],
      network: networkProfiles.bad,
      seed: 3,
    });
    let touchedAt = Number.POSITIVE_INFINITY;
    let movedAt = Number.POSITIVE_INFINITY;
    match.play(8, ({ player, client, now }) => {
      const me = client.world
        .each(Body, Fighter)
        .find(({ owner }) => owner === 1);
      const [ball] = client.world.each(Body, BallMark);
      if (player !== 1 || !me || !ball) return;
      const { x, y } = ball.body.position;
      if (Math.hypot(x - me.body.position.x, y - me.body.position.y) < 1.56)
        touchedAt = Math.min(touchedAt, now);
      if (Math.hypot(x, y) > 0.02) movedAt = Math.min(movedAt, now);
    });
    expect(movedAt - touchedAt).toBeLessThan(40);
  });

  // On a line that loses packets some steps come too late to matter: that is
  // the price of not making everybody wait for the slowest.
  it.each([
    ["Mac's Wi-Fi", networkProfiles.macWifi, 0.95],
    ["bad", networkProfiles.bad, 0.8],
  ])(
    "counts the hits an attacker saw land on a %s line, and tells each once",
    (_name, network, share) => {
      const match = pretendMatch(ballArena, {
        bots: [hunter(), wanderer()],
        network,
        seed: 9,
      });
      let seen = 0;
      let felt = 0;
      match.clients.get(1)!.on(Hit, () => (seen += 1));
      match.clients.get(2)!.on(Hit, () => (felt += 1));
      match.play(16);
      expect(seen).toBeGreaterThan(20);
      expect(felt).toBeGreaterThanOrEqual(Math.floor(seen * share));
      expect(felt).toBeLessThanOrEqual(seen + 1);
      const decided = match.authority.match;
      // Health starts at 100, loses 5 a hit and stops at 1.
      const rival = decided.world
        .each(Fighter)
        .find(({ owner }) => owner === 2)!;
      const told = Math.max(1, 100 - felt * 5);
      // The last one may still be on its way.
      expect(told - rival.fighter.health).toBeLessThanOrEqual(5);
      expect(rival.fighter.health).toBeLessThanOrEqual(told);
      // What the attacker saw is part of the recording, so it replays as judged.
      expect(replay(ballArena, decided.recording()).world.hash()).toBe(
        decided.world.hash(),
      );
    },
  );

  it("shows a player all their shot met at once, and each of it once", () => {
    const aim = defineAirJamInput({ fire: button("pressed") });
    const Gun = component("gun", { shots: int() });
    const GunPrefab = prefab("gun", [Gun]);
    const Met = event("met", { shot: int(), target: int() });
    const range = defineGame({
      name: "range",
      input: aim,
      world: [Gun],
      prefabs: [GunPrefab],
      events: [Met],
      systems: [
        rule("enter", ({ world, tick }) => {
          if (tick === 1) world.spawn(GunPrefab, { owner: 1 });
        }),
        system("fire", [Gun], ({ self, input, emit }) => {
          if (!input(aim).fire) return;
          self.gun.shots += 1;
          for (const target of [1, 2, 3])
            emit(Met, { shot: self.gun.shots, target });
        }),
      ],
    });
    let pulls = 0;
    const match = pretendMatch(range, {
      bots: [({ now }) => ({ fire: now > 1000 * (pulls + 1) && !!++pulls })],
      network: networkProfiles.good,
      seed: 5,
    });
    const together: string[][] = [];
    let met: string[] = [];
    match.play(0.5);
    match.clients
      .get(1)!
      .on(Met, ({ shot, target }) => met.push(`${shot}.${target}`));
    match.play(4, () => {
      if (met.length > 0) together.push(met);
      met = [];
    });
    expect(together.length).toBeGreaterThan(2);
    expect(together).toEqual(
      together.map((_, index) =>
        [1, 2, 3].map((target) => `${index + 1}.${target}`),
      ),
    );
  });

  it("answers commands and never sends a player what they may not know", async () => {
    const match = pretendMatch(cards.arena, {
      bots: [still, still],
      network: networkProfiles.badPackets,
      seed: 4,
    });
    match.play(1);
    const [ana, bor] = [match.clients.get(1)!, match.clients.get(2)!];
    const answers = Promise.all([
      ana.send(cards.joinTeam, { team: "red" }),
      bor.send(cards.start, {}),
      ana.send(cards.start, {}),
    ]);
    match.play(1);
    expect((await answers).map(({ accepted }) => accepted)).toEqual([
      true,
      false,
      true,
    ]);
    expect(bor.world.facts(cards.Match).phase).toBe("playing");

    const [truth, known] = [match.authority.match.world, bor.world].map(
      (world) =>
        JSON.parse(JSON.stringify(world)) as {
          facts: { deck: { cards: string[] } };
          entities: { owner: number; hand?: { cards: string[] } }[];
        },
    );
    expect(truth.entities.map(({ hand }) => hand?.cards.length)).toEqual([
      1, 1,
    ]);
    expect(known.entities[0].hand).toBeUndefined();
    expect(known.entities[1].hand).toEqual(truth.entities[1].hand);
    expect(truth.facts.deck.cards).toHaveLength(2);
    // Never told, so it still stands where the declaration starts it.
    expect(known.facts.deck.cards).toHaveLength(4);
  });

  it("carries a crowd whose first snapshot is larger than any message before", () => {
    const match = pretendMatch(ballArena, {
      bots: Array.from({ length: 30 }, () => still),
      network: networkProfiles.good,
      seed: 2,
    });
    match.play(0.4);
    expect(match.clients.get(30)!.world.each(Fighter)).toHaveLength(30);
  });

  it("puts a person at the screen of an online match, on a line that changes as they play", () => {
    const { session, match, covers } = practiceOnline(ballArena, {
      bots: [ballChaser()],
      network: networkProfiles.local,
      seed: 6,
    });
    const frames = (count: number) => {
      for (let frame = 0; frame < count; frame += 1) {
        now += 1000 / 60;
        session.control({ move: { x: 1, y: 0 } });
        session.frame(now);
      }
    };
    let now = 5000;
    frames(60);
    expect(session.status.phase).toBe("playing");
    expect(session.world.each(Fighter)).toHaveLength(2);
    const { report } = match.clients.get(1)!;
    expect(report.roundTripMs).toBeLessThan(20);
    match.network = networkProfiles.far;
    covers.others = 1;
    frames(120);
    expect(report.roundTripMs).toBeGreaterThan(140);
  });

  it("brings a player back to where they were after a lost line and a restarted server", async () => {
    const match = pretendMatch(ballArena, {
      bots: [ballChaser(), ballChaser()],
      network: networkProfiles.far,
      seed: 8,
    });
    const [ana, bor] = [match.clients.get(1)!, match.clients.get(2)!];
    const mine = (client: typeof ana) =>
      client.world
        .each(Body, Fighter)
        .find(({ owner }) => owner === client.me)!;
    match.play(3);
    const { id } = mine(ana);

    match.disconnect(1);
    match.play(1.5);
    expect(ana.status.phase).toBe("reconnecting");
    expect(bor.world.player(1)?.connected).toBe(false);
    // A new line proves nothing until the match is heard on it.
    match.reconnect(1);
    match.play(0.05);
    expect(ana.status.phase).toBe("reconnecting");
    match.disconnect(1);
    match.reconnect(1);
    expect(ana.status.phase).toBe("reconnecting");
    match.play(1);
    expect(ana.status.phase).toBe("playing");
    expect(mine(ana).id).toBe(id);

    // A crash loses what came after the last save, so steps are counted again.
    const saved = match.authority.save();
    const { tick } = match.authority.match.world;
    match.play(1);
    match.restart(saved);
    expect(match.authority.match.world.tick).toBe(tick);
    match.play(2);
    const { missed } = match.authority.controlsReport(1)!;
    expect(missed).toBeLessThan(10);
    expect([ana.status.phase, bor.status.phase]).toEqual([
      "playing",
      "playing",
    ]);
    expect(mine(ana).id).toBe(id);
    expect(ana.report.aheadSteps).toBeLessThan(30);
    const decided = match.authority.match;
    expect(replay(ballArena, decided.recording()).world.hash()).toBe(
      decided.world.hash(),
    );
  });

  it("gives whoever's machine decides no head start in a fair match", () => {
    const match = pretendMatch(race, {
      bots: [quickHand(), quickHand()],
      network: networkProfiles.far,
      seed: 6,
      decides: { player: 1, fair: true },
    });
    // The delay is taken on calmly, so it takes some seconds to be there.
    match.play(8);
    const { first, second } = match.authority.match.world.facts(Light);
    match.play(24);
    const light = match.authority.match.world.facts(Light);
    const [one, other] = [light.first - first, light.second - second];
    expect(one + other).toBeGreaterThan(25);
    // Without it the other is never first.
    expect(other / (one + other)).toBeGreaterThan(0.3);
    expect(other / (one + other)).toBeLessThan(0.7);
  });

  it("knows a full line on a page that hitches or draws slowly", () => {
    const match = pretendMatch(ballArena, {
      bots: [ballChaser(), still],
      network: networkProfiles.good,
      seed: 6,
    });
    const { report } = match.clients.get(1)!;
    match.play(2);
    match.upload = networkProfiles.crowded;
    match.play(4);
    expect(report.poor).toBe(true);
    for (const hitch of [0.18, 0.6]) {
      match.freeze(1, hitch);
      match.play(hitch + 0.1);
      expect(report.poor).toBe(true);
    }
    const drawSlowly = (seconds: number) => {
      for (let picture = 0; picture < seconds * 8; picture += 1) {
        match.freeze(1, 0.125);
        match.play(0.125);
      }
    };
    match.upload = networkProfiles.good;
    drawSlowly(6);
    expect(report.poor).toBe(false);
    match.upload = networkProfiles.crowded;
    drawSlowly(4);
    expect(report.poor).toBe(true);
  });

  describe("whose line is slow", () => {
    const start = (framesPerSecond = 60) => {
      const match = pretendMatch(ballArena, {
        bots: [ballChaser(), ballChaser()],
        network: networkProfiles.good,
        seed: 6,
        framesPerSecond,
      });
      /** Who was called slow on each screen while some seconds were played. */
      const blamed = (seconds: number) => {
        const seen = [new Set<PlayerId>(), new Set<PlayerId>()];
        match.play(seconds, ({ player, client }) => {
          for (const { id, slow } of client.world.players)
            if (slow) seen[player - 1].add(id);
        });
        return seen.map((ids) => [...ids].sort());
      };
      return { match, blamed };
    };

    it("is told on every screen, and taken back", () => {
      const { match, blamed } = start();
      match.upload = networkProfiles.crowded;
      match.play(4);
      expect(blamed(0.5)).toEqual([
        [1, 2],
        [1, 2],
      ]);
      match.upload = null;
      match.play(9);
      expect(blamed(0.5)).toEqual([[], []]);
    });

    it("is nobody's for a page that stands still, is hidden or hardly draws", () => {
      const { match, blamed } = start();
      expect(blamed(1)).toEqual([[], []]);
      match.freeze(1, 3);
      expect(blamed(5)).toEqual([[], []]);
      match.clients.get(1)!.turnAway(true, match.now);
      match.freeze(1, 3);
      expect(blamed(3)).toEqual([[], []]);
      match.clients.get(1)!.turnAway(false, match.now);
      expect(blamed(2)).toEqual([[], []]);
      for (const picturesPerSecond of [8, 2])
        expect(start(picturesPerSecond).blamed(5)).toEqual([[], []]);
    });

    it("is known first on the page whose line is cut, which alone can tell", () => {
      const { match, blamed } = start();
      match.play(2);
      // Nothing gets through for three seconds, and then all of it at once.
      const cut = { everyMs: 1e9, lastMs: match.now + 3000 };
      match.upload = { ...networkProfiles.good, pauses: cut };
      const [own, friends] = blamed(2.8);
      expect(own).toContain(1);
      expect(friends).not.toContain(1);
      match.play(8);
      expect(blamed(0.5)).toEqual([[], []]);
    });

    it("lies between a player and whoever's machine decides, which both know", () => {
      const match = pretendMatch(ballArena, {
        bots: [still, still],
        network: { ...networkProfiles.good, delayMs: 300 },
        seed: 6,
        decides: { player: 1, fair: true },
      });
      match.play(8);
      for (const client of match.clients.values()) {
        expect(client.decidedBy).toBe(1);
        expect(client.world.players.map(({ slow }) => slow)).toEqual([
          false,
          true,
        ]);
      }
      expect(start().match.clients.get(1)!.decidedBy).toBe(null);
    });

    it("is not said of a game that steps seldom, unless its line is slow", () => {
      const slowIn = (stepsPerSecond: number, delayMs: number) => {
        const match = pretendMatch(
          defineGame({
            name: "slowly",
            input: {},
            world: [],
            systems: [],
            stepsPerSecond,
          }),
          {
            bots: [still, still],
            network: { ...networkProfiles.good, delayMs },
            seed: 1,
          },
        );
        let slow = 0;
        match.play(4);
        match.play(6, ({ client }) => {
          if (client.report.slow) slow += 1 / (2 * 6 * 60);
        });
        return slow;
      };
      for (const stepsPerSecond of [2, 20]) {
        expect(slowIn(stepsPerSecond, 20)).toBe(0);
        expect(slowIn(stepsPerSecond, 400)).toBeGreaterThan(0.95);
      }
    });
  });

  it("stands still for good once the keys are let go on a line that fills up, and answers the next ones", () => {
    let held: ReturnType<Bot> = {};
    const match = pretendMatch(ballArena, {
      bots: [() => held, still],
      network: networkProfiles.good,
      seed: 4,
    });
    const { world: drawn } = match.clients.get(1)!;
    /** Where the player's fighter stands: in the match, and on their own screen. */
    const places = () =>
      [match.authority.match.world, drawn].map((world) => {
        const { body } = world
          .each(Body, Fighter)
          .find(({ owner }) => owner === 1)!;
        return { x: body.position.x, y: body.position.y };
      });
    match.play(1);
    const start = places();

    for (let waitMs = 0; waitMs < 1400; waitMs += 50) {
      const x = Math.floor(waitMs / 350) % 2 ? 1 : -1;
      held = { move: { x, y: 0 }, aim: { x, y: 0 }, dash: waitMs > 700 };
      match.upload = {
        ...networkProfiles.good,
        busy: { waitMs, bytesPerSecond: 60_000 },
      };
      match.play(0.1);
      if (waitMs === 300)
        places().forEach(({ x }, side) =>
          expect(start[side].x - x).toBeGreaterThan(2),
        );
    }
    held = {};
    match.play(1);
    match.upload = null;
    match.play(1);
    const rest = places();
    for (let passed = 0; passed < 4000; passed += 50) {
      match.play(0.05);
      places().forEach(({ x, y }, side) =>
        expect(Math.hypot(x - rest[side].x, y - rest[side].y)).toBeLessThan(
          0.1,
        ),
      );
    }

    const way = rest[0].x > 0 ? -1 : 1;
    held = { move: { x: way, y: 0 } };
    match.play(0.5);
    places().forEach(({ x }, side) =>
      expect((x - rest[side].x) * way).toBeGreaterThan(2),
    );
  });

  it("does not take its own page standing still for a slow line", () => {
    const match = pretendMatch(ballArena, {
      bots: [ballChaser(), ballChaser()],
      network: networkProfiles.good,
      seed: 6,
    });
    const { report } = match.clients.get(1)!;
    match.play(1);
    for (let stutter = 0; stutter < 6; stutter += 1) {
      match.freeze(1, 0.4);
      match.play(0.5);
    }
    match.play(2);
    expect(report.behindMs).toBeLessThan(60);
    // Nor when it draws hardly a picture a second.
    for (let picture = 0; picture < 8; picture += 1) {
      match.freeze(1, 0.8);
      match.play(0.8);
      expect(report.poor).toBe(false);
    }
    match.play(2);
    expect(report.aheadSteps).toBeLessThan(14);
  });

  it.each([
    ["the way up", false],
    ["both ways", true],
  ])(
    "does not make a full line worse, nor walk on for a player it does not hear: %s",
    (_name, bothWays) => {
      const walker: Bot = ({ now }) =>
        now < 8000
          ? { move: { x: Math.floor(now / 800) % 2 ? 1 : -1, y: 0 } }
          : {};
      const match = pretendMatch(ballArena, {
        bots: [walker, still],
        network: networkProfiles.good,
        seed: 4,
      });
      const { report } = match.clients.get(1)!;
      const sent = () => (match.traffic(1).up * match.now) / 1000;
      const speed = () => {
        const mine = match.authority.match.world
          .each(Body, Fighter)
          .find(({ owner }) => owner === 1)!;
        return Math.hypot(mine.body.velocity.x, mine.body.velocity.y);
      };
      match.play(5);
      const usual = sent() / 5;

      match.upload = networkProfiles.crowded;
      if (bothWays) match.network = networkProfiles.crowded;
      const before = sent();
      match.play(2);
      expect(report.poor).toBe(true);
      // Heard no more, so standing still although the keys are held.
      expect(speed()).toBeLessThan(0.5);
      match.play(6);
      expect((sent() - before) / 8).toBeLessThan(usual);
      expect(report.roundTripMs).toBeLessThan(4500);

      match.upload = null;
      match.network = networkProfiles.good;
      let walked = 0;
      match.play(2, () => (walked = Math.max(walked, speed())));
      expect(walked).toBeLessThan(0.5);
      expect(report.poor).toBe(false);
      expect(report.roundTripMs).toBeLessThan(80);
    },
  );
});
