import { z } from "zod";

/** The first message on a connection: who is there, and the key to the seat they had. */
export const helloSchema = z
  .object({
    /** A secret of this page's own; whoever has it has the seat. */
    seat: z.string().min(22).max(100),
    /** The key this browser's last page here had: its seat is theirs again if nobody sits there now. */
    before: z.string().min(22).max(100).optional(),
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
