import { type ConnectedPlayer } from "./types";

export const buildPlayerLabelMap = (
  players: ConnectedPlayer[],
): Record<string, string> => {
  return players.reduce<Record<string, string>>((labelById, player) => {
    labelById[player.id] = player.label;
    return labelById;
  }, {});
};
