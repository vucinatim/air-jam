import type { z } from "zod";
import type { EntityId, Fields, PlayerId, ValueOf } from "./fields";
import type { AirJamInput, AirJamInputValues } from "./input";
import type { ReadWorld, RuleWorld, SystemWorld } from "./world";

/** The player a question about knowledge is asked for. */
export interface Viewer {
  player: PlayerId;
  /** The player who owns the data, or null when nobody does. */
  owner: PlayerId | null;
  world: ReadWorld;
}

/**
 * Who may know a component: everyone, the player who owns the entity, those a
 * question answers yes for (such as a team), or only the authority. What a
 * player may not know is never sent to them.
 */
export type KnownTo =
  | "everyone"
  | "owner"
  | "authority"
  | ((viewer: Viewer) => boolean);

/** Whether systems, which also run on players' machines, may read it. */
export type Reach = "shared" | "secret";
type ReachOf<K> = K extends "authority" ? "secret" : "shared";

type Knowledge<K extends KnownTo> = { knownTo?: K };

export interface Component<
  Name extends string = string,
  F extends Fields = Fields,
  R extends Reach = Reach,
> {
  readonly type: "component";
  readonly name: Name;
  readonly fields: F;
  readonly knownTo: KnownTo;
  readonly reach: R;
}

export interface Facts<
  Name extends string = string,
  F extends Fields = Fields,
  R extends Reach = Reach,
> {
  readonly type: "facts";
  readonly name: Name;
  readonly fields: F;
  readonly knownTo: KnownTo;
  readonly reach: R;
}

const knowledge = <K extends KnownTo>(options?: Knowledge<K>) => {
  const knownTo: KnownTo = options?.knownTo ?? "everyone";
  return {
    knownTo,
    reach: (knownTo === "authority" ? "secret" : "shared") as ReachOf<K>,
  };
};

const NAME = /^[a-z][A-Za-z0-9]*$/;

/** Names become properties of what a game reads, so they must be plain ones and free. */
const requireNames = (what: string, names: readonly string[]) => {
  for (const name of names)
    if (!NAME.test(name) || name in Object.prototype || name === "toJSON")
      throw new Error(
        `${what} cannot be named ${name}. Names start with a small letter and hold only letters and digits.`,
      );
};

/** Data an entity can carry. Every field starts at its declared value. */
export const component = <
  const Name extends string,
  F extends Fields,
  const K extends KnownTo = "everyone",
>(
  name: Name,
  fields: F,
  options?: Knowledge<K>,
): Component<Name, F, ReachOf<K>> => {
  requireNames("A component", [name]);
  requireNames(`A field of ${name}`, Object.keys(fields));
  return { type: "component", name, fields, ...knowledge(options) };
};

/** Data the world has exactly one of, such as the match's phase and score. */
export const facts = <
  const Name extends string,
  F extends Fields,
  const K extends Exclude<KnownTo, "owner"> = "everyone",
>(
  name: Name,
  fields: F,
  options?: Knowledge<K>,
): Facts<Name, F, ReachOf<K>> => {
  requireNames("Facts", [name]);
  requireNames(`A field of ${name}`, Object.keys(fields));
  return { type: "facts", name, fields, ...knowledge(options) };
};

export type Row<F extends Fields> = { -readonly [K in keyof F]: ValueOf<F[K]> };

type DeepReadonlyRow<T> = {
  readonly [K in keyof T]: T[K] extends object
    ? { readonly [Part in keyof T[K]]: T[K][Part] }
    : T[K];
};
export type ReadonlyRow<F extends Fields> = DeepReadonlyRow<Row<F>>;

export interface Entity {
  readonly id: EntityId;
  /** The player who controls it, or null. */
  readonly owner: PlayerId | null;
  /** The name of the prefab it was made from. */
  readonly prefab: string;
}

/** An entity known to carry the components asked for, each under its name. */
export type With<C extends Component> = Entity & {
  readonly [One in C as One["name"]]: Row<One["fields"]>;
};
export type ReadonlyWith<C extends Component> = Entity & {
  readonly [One in C as One["name"]]: ReadonlyRow<One["fields"]>;
};

export type Initial<C extends Component> = {
  readonly [One in C as One["name"]]?: Partial<ReadonlyRow<One["fields"]>>;
};

export interface Prefab<C extends Component = Component> {
  readonly type: "prefab";
  readonly name: string;
  readonly components: readonly Component[];
  readonly initial: Initial<C>;
}

/** A named set of components to spawn together, with the values they start at. */
export const prefab = <const C extends readonly Component[]>(
  name: string,
  components: C,
  initial: Initial<C[number]> = {},
): Prefab<C[number]> => ({ type: "prefab", name, components, initial });

export interface GameEvent<F extends Fields = Fields> {
  readonly type: "event";
  readonly name: string;
  readonly fields: F;
  /** Heard as soon as it is known, not when the others' picture comes to it. */
  readonly atOnce: boolean;
}

/**
 * Something that happened and is over at once: a hit, a sound, a vibration.
 * `atOnce` is for an answer somebody waits for, such as a kill: what others
 * do is shown a little late, and otherwise their events wait for that.
 */
export const event = <F extends Fields>(
  name: string,
  fields: F,
  { atOnce = false }: { atOnce?: boolean } = {},
): GameEvent<F> => {
  requireNames(`A field of ${name}`, Object.keys(fields));
  return { type: "event", name, fields, atOnce };
};

/** Reports an event to everyone, or only to the players named. */
export type Emit = <F extends Fields>(
  event: GameEvent<F>,
  values: Partial<ReadonlyRow<F>>,
  to?: PlayerId | readonly PlayerId[],
) => void;

export interface Moment {
  /** The step being taken, starting at 1. */
  readonly tick: number;
  /** Seconds one step lasts. */
  readonly dt: number;
  /** Seconds of game time since the match began. */
  readonly time: number;
}

export interface SystemContext<C extends Component = Component> extends Moment {
  /** The entity acting. */
  readonly self: With<C>;
  readonly world: SystemWorld;
  /**
   * The world as this entity's player saw it when they acted: rivals and what
   * nobody owns where their screen drew them, their own as it is. Judge aim and hits by
   * it, and whether the target dodged by `world`.
   */
  readonly seen: ReadWorld;
  /** The controls of the player who owns the entity; at rest when nobody does. */
  readonly input: <I extends AirJamInput>(controls: I) => AirJamInputValues<I>;
  /** From 0 to 1. Every machine draws the same, so a player could work it out: chance to be kept from players belongs in a rule. */
  readonly random: () => number;
  readonly emit: Emit;
}

/** What only the authority's code gets to work with. */
export interface DecidingContext extends Moment {
  readonly world: RuleWorld;
  /** From 0 to 1, drawn from chance no player can foresee. */
  readonly random: () => number;
  readonly emit: Emit;
}

export interface RuleContext extends DecidingContext {
  /**
   * What the systems and rules before this one reported in this step, in order.
   * A system reports a hit, seen at once on its player's screen, and a rule
   * decides what comes of it.
   */
  readonly reported: <F extends Fields>(
    event: GameEvent<F>,
  ) => readonly ReadonlyRow<F>[];
}

/**
 * What a step's code returns: nothing, at once. Code that waits would go on
 * changing the world after its step was over.
 */
export type Done = void | undefined;

export interface System {
  readonly type: "system";
  readonly name: string;
  readonly components: readonly Component[];
  readonly run: (context: SystemContext) => Done;
}
export interface Rule {
  readonly type: "rule";
  readonly name: string;
  readonly run: (context: RuleContext) => Done;
}

/**
 * What one kind of entity does in a step, run for each entity carrying the
 * components. It runs where the match is decided and, for a player's own
 * entities, at once on their machine, so controls feel instant. Changing
 * another entity here is a guess on the player's machine and real where the
 * match is decided.
 */
export const system = <
  const C extends readonly Component<string, Fields, "shared">[],
>(
  name: string,
  components: C,
  run: (context: SystemContext<C[number]>) => Done,
): System => ({
  type: "system",
  name,
  components,
  run: run as (context: SystemContext) => void,
});

/**
 * What only the game decides: phases, scores, spawning, dealing cards. It runs
 * once a step, only where the match is decided, and sees every secret.
 */
export const rule = (
  name: string,
  run: (context: RuleContext) => Done,
): Rule => ({ type: "rule", name, run });

export interface Refusal {
  readonly refused: string;
}
/** Turns a command down with a reason for the player. The world stays untouched. */
export const refuse = (reason: string): Refusal => ({ refused: reason });

export interface CommandContext<Payload> extends DecidingContext {
  /** The player who sent it, as the room knows them. */
  readonly from: PlayerId;
  readonly payload: Payload;
}

/** Any seated player, the player who leads the room, or those a question answers yes for. */
export type Sender =
  | "anyone"
  | "leader"
  | ((sender: { player: PlayerId; world: ReadWorld }) => boolean);

/** `Sent` is what a player's page hands over, before `accepts` has read it. */
export interface Command<Sent = unknown> {
  readonly type: "command";
  readonly name: string;
  readonly accepts: z.ZodType<unknown, Sent>;
  readonly from: Sender;
  readonly run: (context: CommandContext<never>) => Refusal | Done;
}

/**
 * Something a player asks for, such as joining a team. Only what `accepts`
 * describes, sent by whom `from` allows, ever reaches `run`.
 */
export const command = <Schema extends z.ZodType>(
  name: string,
  {
    accepts,
    from,
    run,
  }: {
    accepts: Schema;
    from: Sender;
    run: (context: CommandContext<z.output<Schema>>) => Refusal | Done;
  },
): Command<z.input<Schema>> => ({
  type: "command",
  name,
  accepts: accepts as z.ZodType<unknown, z.input<Schema>>,
  from,
  run,
});
