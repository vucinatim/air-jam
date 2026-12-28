import type {
  Command,
  Component,
  Entity,
  Facts,
  GameEvent,
  Prefab,
  Rule,
  System,
} from "./declarations";
import type { PlayerId } from "./fields";
import type { AirJamInput } from "./input";
import type { ReadWorld } from "./world";

export interface GameDeclaration {
  name: string;
  /** What each player controls, declared with `defineAirJamInput`. */
  input: AirJamInput;
  /** Every component and all facts the game uses. */
  world: readonly (Component | Facts)[];
  prefabs?: readonly Prefab[];
  /** What happens each step, in this order. */
  systems: readonly (System | Rule)[];
  commands?: readonly Command[];
  events?: readonly GameEvent[];
  stepsPerSecond?: number;
  /** How many it is for at most; whoever comes after them is turned away. */
  players?: number;
  /**
   * For a game whose players are not each other's rivals. A step whose controls
   * come late is not guessed at: the match goes on without that player and takes
   * their steps when they come, just as they lived them, so a bad line never
   * moves their own view. Up to a second late; between rivals that would be a
   * way to cheat.
   */
  awaitsPlayers?: boolean;
  /**
   * Whether the match stands still once everybody connected has paused. No time
   * passes then and nothing moves, but commands are still carried out.
   */
  pauses?: boolean;
  /**
   * For a game in which time can slow for some of what is in it: how many steps
   * that slower clock has lost up to a moment, worked out from the world's
   * facts alone. A `stopwatch({ slows: true })` runs on it. What is lost only
   * grows, by at most a step in each.
   */
  slowed?: (world: Pick<ReadWorld, "facts">, moment: number) => number;
  /**
   * Which entities a player is told about, such as those near them. Everything
   * when left out. A player always knows their own.
   */
  sight?: (viewer: {
    player: PlayerId;
    entity: Entity;
    world: ReadWorld;
  }) => boolean;
}

export interface Game extends Required<
  Omit<GameDeclaration, "sight" | "slowed">
> {
  readonly slowed: GameDeclaration["slowed"];
  readonly sight: GameDeclaration["sight"];
  readonly components: readonly Component[];
  readonly facts: readonly Facts[];
}

const requireUnique = (kind: string, names: readonly string[]) => {
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice) throw new Error(`Two ${kind} are named ${twice}.`);
};

/** A player's number travels as one byte, and 0 is nobody. */
export const MAX_PLAYERS = 255;

const RESERVED_NAMES = new Set(["id", "owner", "prefab"]);

/** Checks that so many can play a game at once. */
export const requireSeats = (
  { name, players }: Pick<Game, "name" | "players">,
  count: number,
): void => {
  if (!Number.isInteger(players) || players < 1 || players > MAX_PLAYERS)
    throw new Error(`${name} is for 1 to ${MAX_PLAYERS} players.`);
  if (count > players)
    throw new Error(`${name} is for ${players} players, not ${count}.`);
};

/** Puts a game together and checks that its parts know each other. */
export const defineGame = (declaration: GameDeclaration): Game => {
  const game: Game = {
    prefabs: [],
    commands: [],
    events: [],
    stepsPerSecond: 60,
    players: 30,
    awaitsPlayers: false,
    pauses: false,
    sight: undefined,
    slowed: undefined,
    ...declaration,
    components: declaration.world.filter((one) => one.type === "component"),
    facts: declaration.world.filter((one) => one.type === "facts"),
  };
  requireSeats(game, 1);
  const nameOf = ({ name }: { name: string }) => name;
  requireUnique("components or facts", game.world.map(nameOf));
  requireUnique("prefabs", game.prefabs.map(nameOf));
  requireUnique("systems or rules", game.systems.map(nameOf));
  requireUnique("commands", game.commands.map(nameOf));
  requireUnique("events", game.events.map(nameOf));
  const reserved = game.components.find(({ name }) => RESERVED_NAMES.has(name));
  if (reserved)
    throw new Error(`A component cannot be named ${reserved.name}.`);
  if (game.prefabs.length > 255)
    throw new Error("A game has at most 255 prefabs.");
  for (const user of [...game.prefabs, ...game.systems]) {
    if (user.type === "rule") continue;
    const missing = user.components.find(
      (component) => !game.components.includes(component),
    );
    if (missing)
      throw new Error(
        `The ${user.type} ${user.name} uses ${missing.name}, which the game's world does not list.`,
      );
  }
  for (const { name, components } of game.prefabs) {
    const places = components.flatMap(({ fields }) =>
      Object.values(fields).filter(
        ({ spec }) => spec.kind === "vector" && spec.place,
      ),
    );
    if (places.length > 1)
      throw new Error(`The prefab ${name} says twice where it is.`);
  }
  return Object.freeze(game);
};
