import type { AirJamInput, AirJamVector, StepControls } from "../input";
import type { ByteReader, ByteWriter } from "./bytes";

const UNIT = 0x7fff;
const round = (value: number): number =>
  Math.round(Math.max(-1, Math.min(1, value)) * UNIT) / UNIT;

/** The controls exactly as they will arrive, so both sides step with the same. */
export const roundControls = (
  input: AirJamInput,
  controls: StepControls,
): StepControls =>
  Object.fromEntries(
    Object.values(input).map(({ kind, name }) => {
      const value = controls[name];
      if (kind === "button") return [name, value];
      if (kind === "axis") return [name, round(value as number)];
      const { x, y } = value as AirJamVector;
      return [name, { x: round(x), y: round(y) }];
    }),
  );

export const writeControls = (
  writer: ByteWriter,
  input: AirJamInput,
  controls: StepControls,
): void => {
  for (const { kind, name } of Object.values(input)) {
    const value = controls[name];
    if (kind === "button") writer.u8(value ? 1 : 0);
    else if (kind === "axis") writer.i16(Math.round((value as number) * UNIT));
    else {
      const { x, y } = value as AirJamVector;
      writer.i16(Math.round(x * UNIT));
      writer.i16(Math.round(y * UNIT));
    }
  }
};

const unit = (reader: ByteReader): number => Math.max(-1, reader.i16() / UNIT);

export const readControls = (
  reader: ByteReader,
  input: AirJamInput,
): StepControls =>
  Object.fromEntries(
    Object.values(input).map(({ kind, name }) => [
      name,
      kind === "button"
        ? reader.u8() === 1
        : kind === "axis"
          ? unit(reader)
          : { x: unit(reader), y: unit(reader) },
    ]),
  );

/** The same controls held on for a step nobody heard about: nothing is pressed anew. */
export const heldControls = (
  input: AirJamInput,
  controls: StepControls,
): StepControls =>
  Object.fromEntries(
    Object.values(input).map((control) => [
      control.name,
      control.kind === "button" && control.mode === "pressed"
        ? false
        : controls[control.name],
    ]),
  );

/** Adds to a step the presses of a step that arrived after its time. */
export const withLatePresses = (
  input: AirJamInput,
  controls: StepControls,
  late: StepControls,
): StepControls =>
  Object.fromEntries(
    Object.values(input).map((control) => [
      control.name,
      control.kind === "button" && control.mode === "pressed"
        ? controls[control.name] || late[control.name]
        : controls[control.name],
    ]),
  );
