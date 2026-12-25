import {
  type PlayerProfile,
  useAirJamHost,
  useAirJamStore,
  useHostMatchPhase,
} from "@air-jam/sdk";
import { useHostJoinControls } from "@air-jam/sdk/ui";
import { useEffect, useMemo, useState } from "react";
import { TEAM_CONFIG, type TeamId } from "../../game/domain/team";
import { prototypeMatchStore } from "../../game/stores/match/match-store";

/** What the host screen shows; the match itself runs in the simulation. */
export function useAirCaptureHostRuntime() {
  const host = useAirJamHost();
  const players = useAirJamHost((state) => state.players);
  const roomId = useAirJamHost((state) => state.roomId);
  const connectionStatus = useAirJamHost((state) => state.connectionStatus);
  const runtimeState = useAirJamHost((state) => state.runtimeState);
  const lastError = useAirJamHost((state) => state.lastError);

  const matchPhase = useAirJamStore(
    prototypeMatchStore,
    (state) => state.matchPhase,
  );
  useHostMatchPhase(matchPhase);
  const pointsToWin = useAirJamStore(
    prototypeMatchStore,
    (state) => state.pointsToWin,
  );
  const botCounts = useAirJamStore(
    prototypeMatchStore,
    (state) => state.botCounts,
  );
  const teamAssignments = useAirJamStore(
    prototypeMatchStore,
    (state) => state.teamAssignments,
  );
  const matchSummary = useAirJamStore(
    prototypeMatchStore,
    (state) => state.matchSummary,
  );
  const countdownRemainingSeconds = useAirJamStore(
    prototypeMatchStore,
    (state) => state.countdownSeconds ?? 0,
  );
  const matchActions = prototypeMatchStore.actions;
  const teamPlayers = useMemo(() => {
    const grouped: Record<TeamId, PlayerProfile[]> = {
      solaris: [],
      nebulon: [],
    };

    players.forEach((player) => {
      const teamId = teamAssignments[player.id]?.teamId;
      if (!teamId) {
        return;
      }

      grouped[teamId].push(player);
    });

    return grouped;
  }, [players, teamAssignments]);

  // Each player wears their team's colour on every device: the screen's
  // player bar, their phone and the game.
  useEffect(() => {
    for (const player of players) {
      const teamId = teamAssignments[player.id]?.teamId;
      if (!teamId) continue;
      const color = TEAM_CONFIG[teamId].color;
      if (player.color !== color) host.setPlayerColor(player.id, color);
    }
  }, [host, players, teamAssignments]);

  const joinControls = useHostJoinControls({
    joinUrl: host.joinUrl,
    onStartMatch: () => matchActions.startMatch(),
  });

  // The SDK says it when a match waits for its people to come back.
  const showPausedOverlay =
    (matchPhase === "countdown" || matchPhase === "playing") &&
    runtimeState !== "playing" &&
    !host.awaitsPeople;
  const sceneMode: "match" | "spectator" =
    matchPhase === "countdown" || matchPhase === "playing"
      ? "match"
      : "spectator";
  const showBackdrop = matchPhase === "lobby" || matchPhase === "ended";
  const activeScenePhase =
    matchPhase === "countdown" || matchPhase === "playing";
  const [sceneHasMounted, setSceneHasMounted] = useState(activeScenePhase);
  // Latches during render: once the scene has been active it stays mounted.
  if (activeScenePhase && !sceneHasMounted) setSceneHasMounted(true);

  return {
    host,
    players,
    roomId,
    connectionStatus,
    runtimeState,
    lastError,
    matchPhase,
    pointsToWin,
    botCounts,
    matchSummary,
    matchActions,
    countdownRemainingSeconds,
    teamPlayers,
    joinControls,
    showPausedOverlay,
    sceneMode,
    showBackdrop,
    shouldRenderGameplayStage: activeScenePhase || sceneHasMounted,
  };
}
