import type { PlayerId, ReadWorld } from "@air-jam/engine";
import { Color } from "three/webgpu";
import { Ringer } from "../game/world";

/** One for each place in the garden. */
export const PLACE_COLORS = [
  { name: "Vermilion", main: "#d8402b", deep: "#8f2219", light: "#ff8a5c" },
  { name: "Indigo", main: "#1f62ad", deep: "#143a70", light: "#66b7ff" },
  { name: "Moss", main: "#5d8a35", deep: "#365420", light: "#b6e071" },
  { name: "Plum", main: "#8a3f86", deep: "#542252", light: "#e592dc" },
] as const;

export type PlaceColors = (typeof PLACE_COLORS)[number];

/** A player's colours, from the place of their ringer. */
export const colorsOf = (
  world: ReadWorld,
  player: PlayerId | null,
): PlaceColors =>
  PLACE_COLORS[
    world.each(Ringer).find(({ owner }) => owner === player)?.ringer.place ?? 0
  ];

export const COLORS = {
  sand: new Color("#e6d6ba"),
  sandDeep: new Color("#a58a70"),
  sandLight: new Color("#f7ecd9"),
  moss: new Color("#66753a"),
  mossDeep: new Color("#2f4022"),
  stone: new Color("#7d7a76"),
  wood: new Color("#7a4a2c"),
  woodDark: new Color("#3a241a"),
  skin: new Color("#f6d3b0"),
  ink: new Color("#241a1c"),
  bronze: new Color("#b8793a"),
  straw: new Color("#e9c983"),
  sun: new Color("#ffe2bb"),
  sky: new Color("#9db4f0"),
};
