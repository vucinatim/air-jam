import type { Session } from "@air-jam/engine/play";
import type { Dust } from "./dust";
import type { Sand } from "./sand";
import type { Sound } from "./sound";
import type { Stage } from "./stage";

/** What looks reach besides their own thing. */
export interface Scenery {
  readonly session: Session;
  readonly stage: Stage;
  readonly sand: Sand;
  readonly dust: Dust;
  readonly sound: Sound;
}
