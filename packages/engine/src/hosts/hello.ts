import { z } from "zod";

const key = z.string().min(22).max(100);

/** The first message on a connection: who is there, and the keys to the seat they had. */
export const helloSchema = z
  .object({
    /** A secret of this tab's own, by which one of its connections is known from another tab's. */
    seat: key,
    /** A secret its browser keeps for this room for good; whoever has it has the seat. */
    browser: key.optional(),
    /** This very page sat here before, so it is no second player of that browser. */
    again: z.literal(true).optional(),
    name: z.string().trim().min(1).max(40),
  })
  .strict();

export type Hello = z.infer<typeof helloSchema>;

export const closeCodes = {
  full: 4001,
  misbehaved: 4002,
  silent: 4003,
  /** Another page came to the same seat. */
  moved: 4004,
  /** Another page decides the match here. */
  taken: 4005,
} as const;
