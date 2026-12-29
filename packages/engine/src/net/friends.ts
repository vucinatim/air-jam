import type { PlayerId } from "../fields";
import { KEPT_SNAPSHOTS, type FriendSeen, type PastWorlds } from "../view";
import type { World } from "../world";
import { GentleClock, RecentSamples } from "./clock";

/** The newest step of their own that each player had taken in a world, where it was not the world's. */
export type OwnSteps = ReadonlyMap<PlayerId, number>;

const REMEMBER_MS = 8_000;
/** The share of a friend's late steps that is waited for. */
const COVERS = 0.95;
/** Steps a friend is shown behind the others at the most. */
const MOST_BEHIND = 30;

class Friend {
  readonly late = new RecentSamples(REMEMBER_MS);
  /** Runs while they are shown in another moment than everything else. */
  clock: GentleClock | null = null;
  /** The newest step of theirs that is known; there is nothing to show after it. */
  newest = Number.POSITIVE_INFINITY;
}

/**
 * The friends of an awaited match, each in a time of their own. When a line
 * stalls, their steps come late and are taken all at once. Shown at the
 * match's moment they would stand and then leap; along their own steps they
 * walk on evenly, as much later as their line needs just now.
 */
export class FriendTimes {
  private readonly friends = new Map<PlayerId, Friend>();
  /** By the revision of the snapshot they came with, for as long as that is kept. */
  private readonly steps = new Map<number, OwnSteps>();

  constructor(private readonly stepMs: number) {}

  /** A snapshot came, with how far everybody's own steps are in it. */
  heard(world: World, steps: OwnSteps, now: number): void {
    this.steps.set(world.revision, steps);
    if (this.steps.size > 2 * KEPT_SNAPSHOTS)
      this.steps.delete(this.steps.keys().next().value!);
    for (const { id, connected } of world.players) {
      const friend = this.friends.get(id) ?? new Friend();
      this.friends.set(id, friend);
      // Who is not there takes no steps, and nobody waits for them.
      const late = connected ? world.tick - this.stepOf(world, id) : 0;
      friend.late.add(Math.min(MOST_BEHIND, late), now);
      friend.newest = late > 0 ? world.tick - late : Number.POSITIVE_INFINITY;
    }
  }

  /**
   * News may say that somebody is not as far as they were shown. Told before
   * the picture is compared with the one before the news, so it bends back.
   */
  settle(view: number, now: number): void {
    for (const friend of this.friends.values()) {
      const { newest } = friend;
      if ((friend.clock?.steps ?? view) <= newest) continue;
      friend.clock ??= this.newClock();
      friend.clock.rest(now, newest);
    }
  }

  /** Moves everybody's time on by a picture; `view` is the moment the rest is shown at. */
  follow(view: number, now: number): void {
    for (const friend of this.friends.values()) {
      const late = friend.late.within(COVERS) ?? 0;
      if (!friend.clock) {
        if (late === 0 && view <= friend.newest) continue;
        friend.clock = this.newClock();
        friend.clock.rest(now, Math.min(view, friend.newest));
        continue;
      }
      const at = friend.clock.follow(view - late, now);
      if (at > friend.newest) friend.clock.rest(now, friend.newest);
      else if (late === 0 && at >= view) friend.clock = null;
    }
  }

  private newClock(): GentleClock {
    return new GentleClock(
      this.stepMs,
      { faster: 0.35, slower: 0.15 },
      { on: 2 * MOST_BEHIND, back: 2 * MOST_BEHIND },
    );
  }

  /**
   * Everybody who is not shown in the same moment as everything else, and
   * between which snapshots; `back` so many steps before the picture.
   */
  shown(past: PastWorlds, me: PlayerId, back = 0): readonly FriendSeen[] {
    return [...this.friends.keys()].flatMap((player) => {
      const seen = player === me ? null : this.around(player, back, past);
      return seen ? [seen] : [];
    });
  }

  private around(
    player: PlayerId,
    back: number,
    past: PastWorlds,
  ): FriendSeen | null {
    const friend = this.friends.get(player);
    const at = friend?.clock?.steps;
    if (!friend || at === undefined || at === null) return null;
    const time = at - back;
    const { moments } = past;
    const final = moments.length - 1;
    let last = final;
    // Of several worlds with the same step of theirs the newest knows best what else befell them.
    while (last > 0 && this.stepOf(moments[last], player) > time) last -= 1;
    // Past the newest news they go on as everything else does, unless it is they who are late.
    const goesOn = last === final && friend.newest === Number.POSITIVE_INFINITY;
    if (goesOn && last > 0) last -= 1;
    const next = moments[last + 1] ?? moments[last];
    const from = this.stepOf(moments[last], player);
    const span = this.stepOf(next, player) - from;
    const share = span > 0 ? Math.max(0, (time - from) / span) : 1;
    return [
      player,
      moments[last].tick,
      next.tick,
      goesOn ? share : Math.min(1, share),
    ];
  }

  private stepOf(
    { tick, revision }: Pick<World, "tick" | "revision">,
    player: PlayerId,
  ): number {
    return this.steps.get(revision)?.get(player) ?? tick;
  }
}
