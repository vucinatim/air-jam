import { z } from "zod";

/** A held button is true while down; a pressed button is true for one step per press. */
export type AirJamButtonMode = "held" | "pressed";

// A type alias, so values stay assignable to JSON records.
export type AirJamVector = {
  x: number;
  y: number;
};

/** Where a player looks, in radians: yaw turns left from straight ahead (-z), pitch is up. */
export type AirJamGaze = {
  yaw: number;
  pitch: number;
};

export interface AirJamButtonControl<TName extends string = string> {
  readonly kind: "button";
  readonly name: TName;
  readonly mode: AirJamButtonMode;
}
export interface AirJamAxisControl<TName extends string = string> {
  readonly kind: "axis";
  readonly name: TName;
}
export interface AirJamStickControl<TName extends string = string> {
  readonly kind: "stick";
  readonly name: TName;
  /** Keeps the last direction while the stick is centred, as in snake. */
  readonly keepDirection: boolean;
}
export interface AirJamGazeControl<TName extends string = string> {
  readonly kind: "gaze";
  readonly name: TName;
}
export type AirJamControl<TName extends string = string> =
  | AirJamButtonControl<TName>
  | AirJamAxisControl<TName>
  | AirJamStickControl<TName>
  | AirJamGazeControl<TName>;

type ControlSpec = Omit<AirJamControl, "name">;
type Named<TSpecs extends Record<string, ControlSpec>> = {
  readonly [K in keyof TSpecs & string]: TSpecs[K] & { readonly name: K };
};

/** A game's declared controls by name, such as `shipInput.fire`. */
export type AirJamInput = Readonly<Record<string, AirJamControl>>;

type ControlValue<TControl> = TControl extends AirJamButtonControl
  ? boolean
  : TControl extends AirJamAxisControl
    ? number
    : TControl extends AirJamGazeControl
      ? AirJamGaze
      : AirJamVector;

/** What a simulation step reads for one player. */
export type AirJamInputValues<TInput extends AirJamInput> = {
  readonly [K in keyof TInput]: ControlValue<TInput[K]>;
};

/**
 * A button: `"held"` reads true while it is down, `"pressed"` reads true for
 * exactly one simulation step per press. Presses travel as a counter, so a
 * tap between two packets or two steps is never lost or doubled.
 */
export const button = (mode: AirJamButtonMode) =>
  ({ kind: "button", mode }) as const;

/** One number from -1 to 1, such as a paddle's direction. */
export const axis = () => ({ kind: "axis" }) as const;

/** Two numbers from -1 to 1. */
export const stick = (options: { keepDirection?: boolean } = {}) =>
  ({ kind: "stick", keepDirection: options.keepDirection ?? false }) as const;

/**
 * Where a player looks, for a game seen through their eyes. It travels finer
 * than a mouse can move, and yaw may go round as often as it likes.
 */
export const gaze = () => ({ kind: "gaze" }) as const;

/**
 * Declares what a game reads from each player. Phone controls, agents and
 * replays fill these controls; the host applies each kind's meaning once per
 * simulation step.
 */
export const defineAirJamInput = <
  const TSpecs extends Record<string, ControlSpec>,
>(
  controls: TSpecs,
): Named<TSpecs> =>
  Object.freeze(
    Object.fromEntries(
      Object.entries(controls).map(([name, spec]) => [
        name,
        Object.freeze({ ...spec, name }),
      ]),
    ),
  ) as Named<TSpecs>;

/** A button's state as sources send it: whether it is down and how often it was pressed. */
export interface AirJamButtonState {
  down: boolean;
  presses: number;
}

/** One player's controls as a source reports them; what travels and is recorded. */
export type AirJamInputState = Record<
  string,
  AirJamButtonState | number | AirJamVector | AirJamGaze
>;

const unit = z.number().min(-1).max(1);
const vectorSchema = z.object({ x: unit, y: unit }).strict();
const gazeSchema = z
  .object({
    yaw: z.number(),
    pitch: z
      .number()
      .min(-Math.PI / 2)
      .max(Math.PI / 2),
  })
  .strict();
const buttonStateSchema = z
  .object({ down: z.boolean(), presses: z.number().int().nonnegative() })
  .strict();

const describeControl = (control: AirJamControl): string => {
  if (control.kind === "button")
    return control.mode === "held"
      ? "Button: true while held down."
      : "Button: set true to press; set false and true again to press again.";
  if (control.kind === "axis") return "Axis from -1 to 1.";
  if (control.kind === "gaze")
    return "Where to look, in radians: yaw turns left from -z, pitch is up.";
  return "Stick with x and y from -1 to 1; y is down, like screen space.";
};

/** Validates what sources send. Controls left out read as released or centred. */
export const createInputStateSchema = (input: AirJamInput) =>
  z
    .object(
      Object.fromEntries(
        Object.values(input).map((control) => [
          control.name,
          (control.kind === "button"
            ? buttonStateSchema
            : control.kind === "axis"
              ? unit
              : control.kind === "gaze"
                ? gazeSchema
                : vectorSchema
          ).optional(),
        ]),
      ),
    )
    .strict();

/**
 * Validates what agents send: a button is a boolean, an axis a number and a
 * stick an `{ x, y }`. Controls left out read as released or centred.
 */
export const createAgentInputSchema = (input: AirJamInput) =>
  z
    .object(
      Object.fromEntries(
        Object.values(input).map((control) => [
          control.name,
          (control.kind === "button"
            ? z.boolean()
            : control.kind === "axis"
              ? unit
              : control.kind === "gaze"
                ? gazeSchema
                : vectorSchema
          )
            .describe(describeControl(control))
            .optional(),
        ]),
      ),
    )
    .strict();

const neutralState = (control: AirJamControl) =>
  control.kind === "button"
    ? { down: false, presses: 0 }
    : control.kind === "axis"
      ? 0
      : control.kind === "gaze"
        ? { yaw: 0, pitch: 0 }
        : { x: 0, y: 0 };

/** Every control present, with left-out controls released or centred. */
export const completeInputState = (
  input: AirJamInput,
  state: Partial<AirJamInputState>,
): AirJamInputState =>
  Object.fromEntries(
    Object.values(input).map((control) => [
      control.name,
      state[control.name] ?? neutralState(control),
    ]),
  );

/**
 * Turns an agent's values into source state: a button going from up to down
 * counts one press.
 */
export const agentValuesToInputState = (
  previous: AirJamInputState | null,
  values: Record<string, unknown>,
): AirJamInputState =>
  Object.fromEntries(
    Object.entries(values).map(([name, value]) => {
      if (typeof value !== "boolean") return [name, value];
      const before = previous?.[name] as AirJamButtonState | undefined;
      const presses = before?.presses ?? 0;
      return [
        name,
        {
          down: value,
          presses: value && !before?.down ? presses + 1 : presses,
        },
      ];
    }),
  ) as AirJamInputState;

export const neutralInputValues = (
  input: AirJamInput,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.values(input).map((control) => [
      control.name,
      control.kind === "button"
        ? false
        : control.kind === "axis"
          ? 0
          : control.kind === "gaze"
            ? { yaw: 0, pitch: 0 }
            : { x: 0, y: 0 },
    ]),
  );

export const airJamInputDescriptionSchema = z.record(
  z.string(),
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("button"),
        name: z.string(),
        mode: z.enum(["held", "pressed"]),
      })
      .strict(),
    z.object({ kind: z.literal("axis"), name: z.string() }).strict(),
    z.object({ kind: z.literal("gaze"), name: z.string() }).strict(),
    z
      .object({
        kind: z.literal("stick"),
        name: z.string(),
        keepDirection: z.boolean(),
      })
      .strict(),
  ]),
);

/** What a player's controls mean in one step, by control name. */
export type StepControls = Readonly<
  Record<string, boolean | number | AirJamVector | AirJamGaze>
>;

/**
 * Turns the controls sources report at any time into what single steps read:
 * a press becomes true for one step and is neither lost nor doubled, and a
 * stick that keeps its direction remembers it while centred.
 */
export class ControlSampler {
  /** Presses each button has already turned into a step. */
  private readonly consumed = new Map<string, number>();
  private readonly kept = new Map<string, AirJamVector>();

  constructor(private readonly input: AirJamInput) {}

  /** Lets go of every press made so far: nobody took it, and later is too late. */
  forget(state: AirJamInputState): void {
    for (const control of Object.values(this.input))
      if (control.kind === "button")
        this.consumed.set(
          control.name,
          (state[control.name] as AirJamButtonState).presses,
        );
  }

  sample(state: AirJamInputState): StepControls {
    const values: Record<string, boolean | number | AirJamVector | AirJamGaze> =
      {};
    for (const control of Object.values(this.input)) {
      const value = state[control.name];
      if (control.kind === "button") {
        const { down, presses } = value as AirJamButtonState;
        const consumed = this.consumed.get(control.name) ?? 0;
        const pressed = presses > consumed;
        this.consumed.set(control.name, pressed ? consumed + 1 : consumed);
        values[control.name] =
          control.mode === "pressed" ? pressed : down || pressed;
      } else if (control.kind === "stick" && control.keepDirection) {
        const vector = value as AirJamVector;
        if (vector.x !== 0 || vector.y !== 0)
          this.kept.set(control.name, vector);
        values[control.name] = this.kept.get(control.name) ?? vector;
      } else values[control.name] = value as number | AirJamVector | AirJamGaze;
    }
    return values;
  }
}

/** Controls as a game hands them over: a button may simply be held or not. */
export type HeldControls = Readonly<
  Record<
    string,
    boolean | AirJamButtonState | number | AirJamVector | AirJamGaze | undefined
  >
>;

/**
 * Every control as it is held from now on, with those left out released or
 * centred. A button given as true counts one press when it was not held.
 */
export const holdControls = (
  input: AirJamInput,
  before: AirJamInputState,
  held: HeldControls,
): AirJamInputState => {
  for (const name of Object.keys(held))
    if (!input[name]) throw new Error(`The game has no control ${name}.`);
  const released = Object.fromEntries(
    Object.values(input).map((control) => [
      control.name,
      control.kind === "button"
        ? { ...(before[control.name] as AirJamButtonState), down: false }
        : neutralState(control),
    ]),
  );
  const given = Object.fromEntries(
    Object.entries(held)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => [
        name,
        typeof value === "object" ? { ...value } : value,
      ]),
  );
  return { ...released, ...agentValuesToInputState(before, given) };
};
