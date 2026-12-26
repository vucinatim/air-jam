import {
  assertPortsFree,
  ownsRoomServer,
  readListenerCommands,
  readLiveDevTopology,
  readOwnPids,
  recordRoomServer,
  servesGame,
} from "@air-jam/devtools/live-dev";
import { resolvePnpmExecutable } from "@air-jam/devtools/package-manager";
import crossSpawn from "cross-spawn";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createProcessGroup,
  detectLocalIpv4,
  hasFlag,
  loadEnvFile,
  waitForPort,
} from "./dev-utils.mjs";
import { resolveLocalBackendOrigin } from "./local-network.mjs";
import { loadCreateAirJamRuntimeEnv } from "./runtime-env.mjs";
import {
  buildStandaloneGameTopology,
  serializeResolvedTopology,
} from "./runtime-topology.mjs";
import {
  buildSecureGameEnv,
  DEFAULT_GAME_PORT,
  loadSecureDevState,
  parseGameDevArgs,
  SECURE_MODE_TUNNEL,
} from "./secure-dev.mjs";

const START_TIMEOUT_MS = 20_000;
const viteLauncher = fileURLToPath(
  new URL("../runtime/vite-dev.mjs", import.meta.url),
);
const PREVIEW_MANAGED_SERVER_LOG_RELATIVE_PATH = path.join(
  ".airjam",
  "preview-managed-server.log",
);

const holdProcessOpen = async () => {
  await new Promise(() => {
    setInterval(() => {}, 1 << 30);
  });
};

const usage = () => {
  console.log(
    "Usage: airjam dev [--secure] [--secure-mode=local|tunnel] [--preview-managed] [--web-only] [--server-only] [--allow-existing-game]",
  );
  console.log("");
  console.log("Modes:");
  console.log(
    "  default               Start local server + game (recommended)",
  );
  console.log("  --secure              Start secure local game dev");
  console.log(
    "  --secure-mode=tunnel  Use Cloudflare tunnel fallback instead of local-only secure host",
  );
  console.log(
    "  --preview-managed     Start background server + foreground Vite for preview/browser launch tools",
  );
  console.log("  --web-only            Start only the game app");
  console.log("  --server-only         Start only the local Air Jam server");
  console.log(
    "  --allow-existing-game Keep using this project's own game when it already runs",
  );
  console.log("");
  console.log("Network isolation:");
  console.log("  VITE_PORT                    Game app port (default: 5173)");
  console.log(
    "  AIR_JAM_SERVER_PORT          Local server port (default: 4000)",
  );
  console.log(
    "  AIR_JAM_BIND_HOST            Bind address (default: all interfaces)",
  );
  console.log("  VITE_AIR_JAM_PUBLIC_HOST     Explicit host/controller origin");
};

const getDefaultPublicHost = (env, gamePort) => {
  const explicitPublicHost = env.VITE_AIR_JAM_PUBLIC_HOST;
  if (explicitPublicHost) {
    return explicitPublicHost;
  }

  const detectedIp = detectLocalIpv4();
  if (!detectedIp) {
    console.warn(
      "[dev] Could not detect LAN IP. Falling back to localhost in QR links.",
    );
    console.warn(
      "[dev] Set VITE_AIR_JAM_PUBLIC_HOST manually for phone testing.",
    );
    return `http://localhost:${gamePort}`;
  }

  return `http://${detectedIp}:${gamePort}`;
};

const startServer = async (processGroup, { cwd, serverPort, env }) => {
  const child = processGroup.run(
    "server",
    resolvePnpmExecutable(),
    ["exec", "air-jam-server"],
    {
      env: {
        ...process.env,
        ...env,
        PORT: String(serverPort),
      },
    },
  );
  await waitForPort(serverPort, START_TIMEOUT_MS);
  recordRoomServer({ cwd, port: serverPort, launcherPid: child.pid });
};

const startGame = async (processGroup, { gamePort, env }) => {
  processGroup.run("game", process.execPath, [viteLauncher], {
    env: {
      ...process.env,
      ...env,
    },
  });
  await waitForPort(gamePort, START_TIMEOUT_MS);
};

const startPreviewManagedServer = async ({ cwd, serverPort, env }) => {
  const logFile = path.join(cwd, PREVIEW_MANAGED_SERVER_LOG_RELATIVE_PATH);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const logFd = fs.openSync(logFile, "a");
  const child = crossSpawn(
    resolvePnpmExecutable(),
    ["exec", "air-jam-server"],
    {
      cwd,
      env: {
        ...process.env,
        ...env,
        PORT: String(serverPort),
      },
      detached: true,
      stdio: ["ignore", logFd, logFd],
    },
  );

  child.unref();
  fs.closeSync(logFd);
  await waitForPort(serverPort, START_TIMEOUT_MS);
  recordRoomServer({ cwd, port: serverPort, launcherPid: child.pid });

  console.log(
    `[dev] Started preview-managed background server on :${serverPort}`,
  );
  console.log(`[dev] Background server log: ${logFile}`);
};

const runForegroundGame = ({ cwd, env }) =>
  new Promise((resolve, reject) => {
    const child = crossSpawn(process.execPath, [viteLauncher], {
      cwd,
      stdio: "inherit",
      env: {
        ...process.env,
        ...env,
      },
    });

    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (signal) {
        process.kill(process.pid, signal);
        return;
      }

      resolve(code ?? 0);
    });

    process.on("SIGINT", () => child.kill("SIGINT"));
    process.on("SIGTERM", () => child.kill("SIGTERM"));
  });

/** The port a browser preview's proxy on the public port forwards to, if one is there. */
const readPreviewProxyTargetPort = (publicPort) => {
  for (const command of readListenerCommands(publicPort)) {
    const proxy = command.match(/preview-proxy\.mjs\s+(\d+)\s+(\d+)\b/);
    if (Number(proxy?.[1]) === publicPort) return Number(proxy[2]);
  }
  return null;
};

export const validateGameDevMode = ({ args }) => {
  if (args.webOnly && args.serverOnly) {
    throw new Error("Cannot combine --web-only and --server-only.");
  }
  if (args.previewManaged && args.webOnly) {
    throw new Error("Cannot combine --preview-managed and --web-only.");
  }
  if (args.previewManaged && args.serverOnly) {
    throw new Error("Cannot combine --preview-managed and --server-only.");
  }
  if (args.previewManaged && args.allowExistingGame) {
    throw new Error(
      "Cannot combine --preview-managed and --allow-existing-game.",
    );
  }
  if (args.previewManaged && args.secure) {
    throw new Error(
      "Preview-managed mode does not support --secure. Use the normal `pnpm run dev` flow instead.",
    );
  }
};

export const runGameDevCli = async ({
  cwd = process.cwd(),
  argv = process.argv.slice(2),
  env = process.env,
} = {}) => {
  const shellEnv = { ...env };
  loadEnvFile(path.join(cwd, ".env.local"), env);
  loadEnvFile(path.join(cwd, ".env"), env);
  const runtimeEnv = loadCreateAirJamRuntimeEnv({
    env,
    boundary: "create-airjam.dev",
  });
  const serverPort = runtimeEnv.AIR_JAM_SERVER_PORT;
  const backendOrigin = resolveLocalBackendOrigin(runtimeEnv);
  const secureRootDir = runtimeEnv.AIR_JAM_SECURE_ROOT
    ? path.resolve(cwd, runtimeEnv.AIR_JAM_SECURE_ROOT)
    : cwd;

  const help = hasFlag(argv, "--help") || hasFlag(argv, "-h");
  if (help) {
    usage();
    return;
  }

  const args = parseGameDevArgs(argv, runtimeEnv);
  validateGameDevMode({ args });

  const publicGamePort = args.port || DEFAULT_GAME_PORT;
  const previewProxyTarget = args.previewManaged
    ? readPreviewProxyTargetPort(publicGamePort)
    : null;
  const viteGamePort = previewProxyTarget ?? publicGamePort;
  const borrowsServer =
    !args.webOnly && (await ownsRoomServer(cwd, serverPort));
  const runningGame = args.allowExistingGame ? readLiveDevTopology(cwd) : null;
  const keepsGame =
    runningGame?.port === viteGamePort &&
    (await servesGame(runningGame, runningGame.topology.appOrigin));
  const startsServer = !args.webOnly && !borrowsServer;
  const startsGame = !args.serverOnly && !keepsGame;
  await assertPortsFree({
    folder: cwd,
    ports: [
      ...(startsGame ? [viteGamePort] : []),
      ...(startsServer ? [serverPort] : []),
    ],
    ownPids: readOwnPids(cwd),
    env: shellEnv,
  });
  if (borrowsServer)
    console.log(
      `[dev] Using this project's room server that already runs on :${serverPort}.`,
    );

  const processGroup = createProcessGroup();
  processGroup.registerSignalHandlers();

  try {
    let secureState = null;
    if (args.secure) {
      secureState = loadSecureDevState({
        cwd: secureRootDir,
        mode: args.secureMode,
        runtimeEnv,
        gamePort: args.port,
      });
      console.log(`[dev] Secure mode: ${secureState.mode}`);
      console.log(`[dev] Public host: ${secureState.publicHost}`);
    }
    validateGameDevMode({ args });

    const gameEnv = args.secure
      ? buildSecureGameEnv({
          secureState,
          webOnly: args.webOnly,
          env: runtimeEnv,
          backendOrigin,
        })
      : {
          VITE_AIR_JAM_RUNTIME_TOPOLOGY: serializeResolvedTopology(
            buildStandaloneGameTopology({
              surfaceRole: "host",
              publicHost: getDefaultPublicHost(env, publicGamePort),
              backendOrigin,
            }),
          ),
          VITE_AIR_JAM_PUBLIC_HOST: getDefaultPublicHost(env, publicGamePort),
          VITE_AIR_JAM_SERVER_URL: backendOrigin,
          AIR_JAM_DEV_PROXY_BACKEND_URL: backendOrigin,
          VITE_PORT: String(viteGamePort),
          ...(args.webOnly && runtimeEnv.VITE_AIR_JAM_SERVER_URL
            ? {
                VITE_AIR_JAM_SERVER_URL: runtimeEnv.VITE_AIR_JAM_SERVER_URL,
              }
            : {}),
        };

    gameEnv.AIR_JAM_BIND_HOST = runtimeEnv.AIR_JAM_BIND_HOST;

    if (args.previewManaged) {
      if (startsServer)
        await startPreviewManagedServer({ cwd, serverPort, env: runtimeEnv });
      if (previewProxyTarget) {
        console.log(
          `[dev] Detected browser preview proxy on :${publicGamePort}; binding Vite to :${viteGamePort} behind it.`,
        );
      }
      console.log(
        "[dev] Preview-managed mode: foreground Vite is ready for browser/preview launch tools.",
      );
      const exitCode = await runForegroundGame({
        cwd,
        env: gameEnv,
      });
      process.exit(exitCode);
    }

    if (startsServer)
      await startServer(processGroup, { cwd, serverPort, env: runtimeEnv });
    if (args.webOnly)
      console.log(
        "[dev] Web-only mode: skipping local Air Jam server startup.",
      );

    if (startsGame)
      await startGame(processGroup, { gamePort: viteGamePort, env: gameEnv });
    else if (keepsGame)
      console.log(`[dev] This project's game already runs on :${viteGamePort}`);

    if (args.secure && secureState.mode === SECURE_MODE_TUNNEL) {
      processGroup.run("cloudflared", "cloudflared", [
        "tunnel",
        "--config",
        path.join(secureRootDir, ".cloudflared/config.yml"),
        "run",
        secureState.tunnelName,
      ]);

      console.log(`Cloudflare tunnel: ${secureState.tunnelName}`);
    }

    if (!startsServer && !startsGame) {
      await holdProcessOpen();
    }
  } catch (error) {
    processGroup.shutdown(1);
    throw error;
  }
};
