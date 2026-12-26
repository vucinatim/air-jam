import path from "node:path";
import {
  loadEnvFile,
  waitForPort,
} from "../../../packages/cli/runtime/dev-utils.mjs";
import { loadCreateAirJamRuntimeEnv } from "../../../packages/cli/runtime/runtime-env.mjs";
import { SECURE_MODE_LOCAL } from "../../../packages/cli/runtime/secure-dev.mjs";
import { defaultWorkspaceGameId, findRepoGame } from "../lib/repo-games.mjs";
import { createWorkspaceProcessGroup } from "../lib/workspace-stack.mjs";

export const startSharedWorkspaceProcesses = async ({
  processGroup,
  activeGame,
  gameArgs,
  gameEnv,
  serverPort,
}) => {
  await processGroup.run("sdk", "pnpm", ["--filter", "@air-jam/sdk", "dev"], {
    readyMarker: "AIR_JAM_SDK_BUILD_READY",
  });
  processGroup.run("server", "pnpm", ["--filter", "@air-jam/server", "dev"], {
    suppressStructuredServerLogs: true,
    env: { PORT: String(serverPort) },
  });
  processGroup.run(
    activeGame.id,
    "pnpm",
    ["--dir", activeGame.dir, "dev", "--", ...gameArgs],
    { env: gameEnv },
  );
};

const SERVER_START_TIMEOUT_MS = 60_000;

export const runWorkspaceStandaloneDevCommand = async ({
  rootDir = process.cwd(),
  gameId = defaultWorkspaceGameId,
  secure = false,
  secureMode = SECURE_MODE_LOCAL,
} = {}) => {
  const activeGame = await findRepoGame({ rootDir, gameId });
  if (!activeGame) {
    throw new Error(`Unknown game "${gameId}".`);
  }
  const shellEnv = { ...process.env };
  loadEnvFile(path.join(rootDir, ".env.local"));
  loadEnvFile(path.join(rootDir, ".env"));
  const runtimeEnv = loadCreateAirJamRuntimeEnv({
    env: process.env,
    boundary: "repo.standalone-dev",
  });
  const { AIR_JAM_SERVER_PORT: serverPort, VITE_PORT: gamePort } = runtimeEnv;
  const { assertPortsFree, readOwnProcesses, recordRoomServer } =
    await import("@air-jam/devtools/live-dev");
  const own = [rootDir, activeGame.dir].map(readOwnProcesses);
  await assertPortsFree({
    folder: rootDir,
    ports: [gamePort, serverPort],
    own: {
      pids: own.flatMap(({ pids }) => pids),
      ports: own.flatMap(({ ports }) => ports),
    },
    env: shellEnv,
  });
  const processGroup = createWorkspaceProcessGroup({ rootDir });
  const gameArgs = ["--web-only"];
  if (secure) {
    gameArgs.push("--secure");
    if (secureMode !== SECURE_MODE_LOCAL) {
      gameArgs.push("--secure-mode", secureMode);
    }
  }
  console.log(`[standalone:dev] Starting ${activeGame.id}.`);
  await startSharedWorkspaceProcesses({
    processGroup,
    activeGame,
    gameArgs,
    serverPort,
    gameEnv: secure ? { AIR_JAM_SECURE_ROOT: rootDir } : undefined,
  });
  try {
    await waitForPort(serverPort, SERVER_START_TIMEOUT_MS);
    recordRoomServer({
      cwd: rootDir,
      port: serverPort,
      launcherPid: processGroup.pidOf("server"),
    });
  } catch (error) {
    console.error(`[standalone:dev] ${error.message}`);
    await processGroup.shutdown(1);
  }
};
