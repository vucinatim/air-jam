import { decideInWorker } from "@air-jam/engine/worker";
import { suzu } from "./game/game";

/** Decides the match when the player who invited plays directly. */
decideInWorker(suzu);
