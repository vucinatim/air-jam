import { defineGame } from "@air-jam/engine";
import { SEATS } from "./garden";
import { act, lean, strike } from "./ringer";
import { referee, seat } from "./round";
import { drift, roll } from "./things";
import { STEPS_PER_SECOND } from "./tuning";
import {
  Bell,
  BellBody,
  Body,
  Burst,
  controls,
  Dashed,
  Hurt,
  Rang,
  ready,
  Ringer,
  RingerBody,
  Round,
  Seed,
  SeedBody,
  Slipped,
  Smashed,
  Sown,
  Swung,
} from "./world";

export const suzu = defineGame({
  name: "suzu",
  players: SEATS.length,
  input: controls,
  world: [Body, Ringer, Bell, Seed, Round],
  prefabs: [RingerBody, BellBody, SeedBody],
  systems: [seat, referee, act, lean, strike, roll, drift],
  commands: [ready],
  events: [Dashed, Swung, Sown, Burst, Hurt, Slipped, Smashed, Rang],
  stepsPerSecond: STEPS_PER_SECOND,
});
