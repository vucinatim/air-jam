import type {
  AirJamGaze,
  AirJamInput,
  AirJamVector,
  StepControls,
} from "../input";
import type { ByteReader, ByteWriter } from "./bytes";

const UNIT = 0x7fff;
const round = (value: number): number =>
  Math.round(Math.max(-1, Math.min(1, value)) * UNIT) / UNIT;

const TURN = Math.PI * 2;
/** Yaw as parts of a whole turn, so it can go round for ever. */
const YAW_PARTS = 0x10000;
const yawParts = (yaw: number): number =>
  ((Math.round((yaw / TURN) * YAW_PARTS) % YAW_PARTS) + YAW_PARTS) % YAW_PARTS;
const QUARTER = Math.PI / 2;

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
      if (kind === "gaze") {
        const { yaw, pitch } = value as AirJamGaze;
        return [
          name,
          {
            yaw: (yawParts(yaw) / YAW_PARTS) * TURN,
            pitch: round(pitch / QUARTER) * QUARTER,
          },
        ];
      }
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
    else if (kind === "gaze") {
      const { yaw, pitch } = value as AirJamGaze;
      writer.u16(yawParts(yaw));
      writer.i16(Math.round((pitch / QUARTER) * UNIT));
    } else {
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
          : kind === "gaze"
            ? {
                yaw: (reader.u16() / YAW_PARTS) * TURN,
                pitch: unit(reader) * QUARTER,
              }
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

/** Whether something was pressed in just this step. */
export const pressesAny = (
  input: AirJamInput,
  controls: StepControls,
): boolean =>
  Object.values(input).some(
    (control) =>
      control.kind === "button" &&
      control.mode === "pressed" &&
      controls[control.name] === true,
  );
