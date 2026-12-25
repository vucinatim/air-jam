import type { Fields, FieldSpec } from "../fields";
import { ownJson } from "../owned";
import type { Column, StoredField } from "../rows";
import type { ByteReader, ByteWriter } from "./bytes";

const writeCell = (writer: ByteWriter, column: Column, slot: number): void => {
  const value = column.array[slot];
  if (column.kind === "f32") writer.f32(value);
  else if (column.kind === "i32") writer.i32(value);
  else if (column.kind === "u32") writer.count(value);
  else writer.u8(value);
};

const readCell = (reader: ByteReader, column: Column, slot: number): void => {
  column.array[slot] =
    column.kind === "f32"
      ? reader.f32()
      : column.kind === "i32"
        ? reader.i32()
        : column.kind === "u32"
          ? reader.count()
          : reader.u8();
};

export const writeField = (
  writer: ByteWriter,
  field: StoredField,
  slot: number,
): void => {
  if (field.spec.kind === "plain") writer.json(field.plain[slot]);
  else for (const column of field.columns) writeCell(writer, column, slot);
};

export const readField = (
  reader: ByteReader,
  field: StoredField,
  slot: number,
): void => {
  if (field.spec.kind === "plain")
    field.plain[slot] = ownJson(reader.json(), field.name);
  else for (const column of field.columns) readCell(reader, column, slot);
};

const writeValue = (
  writer: ByteWriter,
  spec: FieldSpec,
  value: unknown,
): void => {
  switch (spec.kind) {
    case "number":
      if (spec.whole) writer.i32(value as number);
      else writer.f32(value as number);
      return;
    case "stopwatch":
      return writer.f32(value as number);
    case "flag":
      return writer.u8(value ? 1 : 0);
    case "choice":
      return writer.u8(spec.options.indexOf(value as string));
    case "reference":
      return writer.count((value as number | null) ?? 0);
    case "vector":
      for (const axis of spec.axes)
        writer.f32((value as Record<string, number>)[axis]);
      return;
    case "plain":
      return writer.json(value);
  }
};

const readValue = (reader: ByteReader, spec: FieldSpec): unknown => {
  switch (spec.kind) {
    case "number":
      return spec.whole ? reader.i32() : reader.f32();
    case "stopwatch":
      return reader.f32();
    case "flag":
      return reader.u8() === 1;
    case "choice":
      return spec.options[reader.u8()];
    case "reference":
      return reader.count() || null;
    case "vector":
      return Object.fromEntries(spec.axes.map((axis) => [axis, reader.f32()]));
    case "plain":
      return ownJson(reader.json(), "An event's value");
  }
};

export const writeValues = (
  writer: ByteWriter,
  fields: Fields,
  values: Readonly<Record<string, unknown>>,
): void => {
  for (const [name, { spec }] of Object.entries(fields))
    writeValue(writer, spec, values[name]);
};

export const readValues = (
  reader: ByteReader,
  fields: Fields,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(fields).map(([name, { spec }]) => [
      name,
      readValue(reader, spec),
    ]),
  );
