import {
  parseRuntimeTopology,
  runtimeTopologyToQueryParams,
} from "@air-jam/sdk/runtime-topology";
import crossSpawn from "cross-spawn";
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { z } from "zod";
import { runCommandResult } from "./commands.js";
import { detectProjectContext } from "./context.js";
import { listDirectories, pathExists } from "./fs-utils.js";
import { inspectGame, listGames } from "./games.js";
import {
  resolveDevtoolsHelperArgs,
  resolveDevtoolsHelperScript,
} from "./helper-scripts.js";
import {
  devtoolsPath,
  ownsRoomServer,
  readDevRecord,
  readFolderProcesses,
  readLiveDevTopology,
  readOwnProcesses,
  writeDevRecord,
} from "./live-dev.js";
import { resolvePnpmExecutable } from "./package-manager.js";
import {
  assertPortsFree,
  describeListeners,
  explainPortHolders,
  readPortHolders,
  readPortListeners,
  readProjectPorts,
  type OwnProcesses,
  type PortListener,
} from "./project-ports.js";
import {
  processFamilies,
  recordedProcessSchema,
  recordProcess,
  runningProcesses,
  stopProcesses,
} from "./recorded-processes.js";
import type {
  AirJamDevMode,
  AirJamDevStatus,
  AirJamManagedDevProcess,
  AirJamPortHolder,
  AirJamProjectContext,
  AirJamRuntimeTopology,
  AirJamSurfaceUrlSummary,
  GetDevStatusOptions,
  GetTopologyOptions,
  JsonObject,
  ResetLocalDevOptions,
  ResetLocalDevResult,
  StartDevOptions,
  StartDevResult,
  StopDevOptions,
  StopDevResult,
} from "./types.js";
import {
  assertSupportedDevMode,
  readWorkspaceContract,
} from "./workspace-contract.js";

export type {
  AirJamDevMode,
  AirJamDevStatus,
  AirJamManagedDevProcess,
  AirJamPortHolder,
  AirJamRuntimeTopology,
  AirJamSurfaceUrlSummary,
  GetDevStatusOptions,
  GetTopologyOptions,
  ResetLocalDevOptions,
  ResetLocalDevResult,
  StartDevOptions,
  StartDevResult,
  StopDevOptions,
  StopDevResult,
} from "./types.js";

const registrySchema = z.object({
  schemaVersion: z.literal(1),
  processes: z.array(z.unknown()),
});
const recordedEntrySchema = z.looseObject({
  ports: z.array(z.number().int().positive()),
  recorded: z.array(recordedProcessSchema).min(1),
});

type RawTopologyCommandResult = {
  gameId?: unknown;
  mode?: unknown;
  secure?: unknown;
  surfaces?: unknown;
};

const DEVTOOLS_SCHEMA_VERSION = 1 as const;
const START_TIMEOUT_MS = 120_000;
const DEFAULT_CONTROLLER_PATH = "/controller";

const toTopologyMode = (
  mode: AirJamDevMode,
): "standalone-dev" | "arcade-live" | "arcade-built" => {
  if (mode === "arcade-dev") {
    return "arcade-live";
  }
  if (mode === "arcade-test") {
    return "arcade-built";
  }
  return "standalone-dev";
};

const isKnownProjectMode = (
  mode: AirJamProjectContext["mode"],
): mode is "monorepo" | "standalone-game" =>
  mode === "monorepo" || mode === "standalone-game";

const getManagedRegistryPath = (rootDir: string): string =>
  devtoolsPath(rootDir, "managed-processes.json");

const getManagedProcessLogPath = (rootDir: string, processId: string): string =>
  devtoolsPath(rootDir, path.join("processes", `${processId}.log`));

const readRegistry = (rootDir: string): AirJamManagedDevProcess[] =>
  (
    readDevRecord(getManagedRegistryPath(rootDir), registrySchema)?.processes ??
    []
  ).filter(
    (entry): entry is AirJamManagedDevProcess =>
      recordedEntrySchema.safeParse(entry).success,
  );

const writeRegistry = (
  rootDir: string,
  processes: AirJamManagedDevProcess[],
): void => {
  writeDevRecord(getManagedRegistryPath(rootDir), {
    schemaVersion: DEVTOOLS_SCHEMA_VERSION,
    processes,
  });
};

const isManagedRunning = ({ recorded }: AirJamManagedDevProcess): boolean =>
  runningProcesses([recorded[0]], { startedByUs: true }).length > 0;

/** What we started and that still runs, even when only its orphans are left. */
const listManagedProcesses = (rootDir: string): AirJamManagedDevProcess[] =>
  readRegistry(rootDir)
    .filter(
      (entry) =>
        isManagedRunning(entry) || runningProcesses(entry.recorded).length > 0,
    )
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt));

const listManagedPids = (managed: AirJamManagedDevProcess[]): number[] =>
  processFamilies(managed.filter(isManagedRunning).map(({ pid }) => pid));

/** Every process this project's own records prove to be running for it. */
const listOwnProcesses = (
  folders: string[],
  managed: AirJamManagedDevProcess[],
  managedPids = listManagedPids(managed),
): OwnProcesses => {
  const recorded = folders.map(readOwnProcesses);
  const running = managed.filter(isManagedRunning);
  return {
    pids: [
      ...recorded.flatMap(({ pids }) => pids),
      ...managed.flatMap((entry) =>
        runningProcesses(entry.recorded).map(({ processId }) => processId),
      ),
      ...managedPids,
    ],
    ports: [...recorded, ...running].flatMap(({ ports }) => ports),
  };
};

/** The folders whose dev records belong to this project. */
const listProjectFolders = async (
  context: AirJamProjectContext,
): Promise<string[]> => [
  context.rootDir,
  ...(context.mode === "monorepo"
    ? await listDirectories(path.join(context.rootDir, "games"))
    : []),
];

const listProjectPorts = (
  folders: string[],
  managed: AirJamManagedDevProcess[],
): number[] => {
  const ports = folders.flatMap((folder) => {
    const { game, server } = readProjectPorts(folder);
    return [game, server, ...readOwnProcesses(folder).ports];
  });
  return [
    ...new Set([...ports, ...managed.flatMap((entry) => entry.ports)]),
  ].sort((left, right) => left - right);
};

const adviseOn = async (
  folder: string,
  holders: AirJamPortHolder[],
): Promise<string | null> => {
  const strangers = holders.filter((holder) => !holder.ours);
  return strangers.length > 0
    ? explainPortHolders({ folder, holders: strangers })
    : null;
};

const appendArg = (args: string[], flag: string, value?: string | boolean) => {
  if (value === undefined || value === false || value === "") {
    return;
  }

  if (value === true) {
    args.push(flag);
    return;
  }

  args.push(`${flag}=${value}`);
};

const resolveWorkspaceCliPath = (context: AirJamProjectContext): string => {
  const workspace = readWorkspaceContract(context.packageJson);
  if (!workspace)
    throw new Error(
      "Air Jam workspace must declare airjam.workspace in package.json.",
    );
  return path.resolve(context.rootDir, workspace.cli);
};

const resolveStartCommand = async ({
  context,
  cwd,
  gameId,
  mode,
  secure,
}: {
  context: AirJamProjectContext;
  cwd: string;
  gameId: string | null;
  mode: AirJamDevMode;
  secure: boolean;
}): Promise<{
  command: string;
  args: string[];
  topologyMode: "standalone-dev" | "arcade-live" | "arcade-built";
  expectedLogPath: string | null;
}> => {
  if (context.mode === "monorepo") {
    if (!gameId) {
      throw new Error("Monorepo dev start requires a game id.");
    }

    const script =
      mode === "arcade-dev"
        ? "arcade:dev"
        : mode === "arcade-test"
          ? "arcade:test"
          : "standalone:dev";

    const args = [
      resolveWorkspaceCliPath(context),
      "workspace",
      script,
      `--game=${gameId}`,
    ];
    appendArg(args, "--secure", secure);

    return {
      command: process.execPath,
      args,
      topologyMode: toTopologyMode(mode),
      expectedLogPath: path.join(cwd, ".airjam", "logs", "dev-latest.ndjson"),
    };
  }

  if (context.mode !== "standalone-game") {
    throw new Error(
      "Air Jam dev start is only available in known project modes.",
    );
  }

  const args =
    context.packageJson?.scripts?.dev !== undefined
      ? ["run", "dev"]
      : ["exec", "airjam", "dev"];
  if (secure) {
    args.push("--", "--secure");
  }

  return {
    command: resolvePnpmExecutable(),
    args,
    topologyMode: "standalone-dev",
    expectedLogPath: path.join(cwd, ".airjam", "logs", "dev-latest.ndjson"),
  };
};

const parseJsonFromCommandOutput = <T>(output: string): T => {
  const startIndex = output.indexOf("{");
  const endIndex = output.lastIndexOf("}");
  if (startIndex === -1 || endIndex === -1 || endIndex < startIndex) {
    throw new Error(`Expected JSON output but received:\n${output}`);
  }

  return JSON.parse(output.slice(startIndex, endIndex + 1)) as T;
};

const runsAirJamCli = (script: string | undefined, command: string): boolean =>
  !script || new RegExp(`\\bairjam\\s+${command}\\b`).test(script);

const resolveTopologyCommand = async ({
  context,
  gameId,
  mode,
  secure,
}: {
  context: AirJamProjectContext;
  gameId: string | null;
  mode: AirJamDevMode;
  secure: boolean;
}): Promise<{
  command: string;
  args: string[];
  topologyMode: "standalone-dev" | "arcade-live" | "arcade-built";
}> => {
  const topologyMode = toTopologyMode(mode);

  if (context.mode === "monorepo") {
    if (!gameId) {
      throw new Error("Monorepo topology inspection requires a game id.");
    }

    const args = [
      resolveWorkspaceCliPath(context),
      "workspace",
      "topology",
      `--game=${gameId}`,
      `--mode=${topologyMode}`,
    ];
    appendArg(args, "--secure", secure);

    return {
      command: process.execPath,
      args,
      topologyMode,
    };
  }

  if (context.mode !== "standalone-game") {
    throw new Error(
      "Air Jam topology is only available in known project modes.",
    );
  }

  const topologyScript = context.packageJson?.scripts?.topology?.trim();
  const args = runsAirJamCli(topologyScript, "topology")
    ? ["exec", "airjam", "topology", "--mode=standalone-dev"]
    : ["run", "topology", "--", "--mode=standalone-dev"];
  appendArg(args, "--secure", secure);

  return {
    command: resolvePnpmExecutable(),
    args,
    topologyMode,
  };
};

const toObject = (value: unknown): JsonObject =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : {};

const toStringOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

const joinUrl = (origin: string | null, pathname: string): string | null => {
  if (!origin) {
    return null;
  }

  return new URL(pathname, origin).toString();
};

const topologySurfaceUrl = (
  origin: string,
  pathname: string,
  surface: JsonObject,
): string => {
  const url = new URL(pathname, origin);
  const topology = parseRuntimeTopology(JSON.stringify(surface));
  for (const [key, value] of Object.entries(
    runtimeTopologyToQueryParams(topology),
  ))
    url.searchParams.set(key, value);
  return url.toString();
};

const buildUrlSummary = ({
  mode,
  gameId,
  surfaces,
  controllerPath,
}: {
  mode: AirJamDevMode;
  gameId: string | null;
  surfaces: Record<string, JsonObject>;
  controllerPath: string;
}): AirJamSurfaceUrlSummary => {
  if (mode === "standalone-dev") {
    const hostSurface = toObject(surfaces.host);
    const controllerSurface = toObject(surfaces.controller);
    const hostOrigin = toStringOrNull(hostSurface.appOrigin);
    const controllerOrigin =
      toStringOrNull(controllerSurface.appOrigin) ?? hostOrigin;
    const publicHost =
      toStringOrNull(hostSurface.publicHost) ??
      toStringOrNull(controllerSurface.publicHost) ??
      hostOrigin;

    return {
      appOrigin: hostOrigin,
      hostUrl: hostOrigin
        ? topologySurfaceUrl(hostOrigin, "/", hostSurface)
        : null,
      controllerBaseUrl: controllerOrigin
        ? topologySurfaceUrl(
            controllerOrigin,
            controllerPath,
            controllerSurface,
          )
        : null,
      publicHost,
      localBuildUrl: null,
      browserBuildUrl: null,
    };
  }

  const platformHost = toObject(surfaces.platformHost);
  const platformController = toObject(surfaces.platformController);
  const embeddedHost = toObject(surfaces.embeddedHost);
  const appOrigin = toStringOrNull(platformHost.appOrigin);
  const controllerOrigin =
    toStringOrNull(platformController.appOrigin) ??
    toStringOrNull(platformHost.publicHost) ??
    appOrigin;
  const publicHost =
    toStringOrNull(platformHost.publicHost) ??
    toStringOrNull(platformController.publicHost) ??
    controllerOrigin;
  const assetBasePath = toStringOrNull(embeddedHost.assetBasePath);

  return {
    appOrigin,
    hostUrl:
      appOrigin && gameId
        ? new URL(`/arcade/local-${gameId}`, appOrigin).toString()
        : null,
    controllerBaseUrl: joinUrl(controllerOrigin, DEFAULT_CONTROLLER_PATH),
    publicHost,
    localBuildUrl:
      mode === "arcade-test" && publicHost && assetBasePath
        ? new URL(assetBasePath, publicHost).toString()
        : null,
    browserBuildUrl:
      mode === "arcade-test" && appOrigin && assetBasePath
        ? new URL(assetBasePath, appOrigin).toString()
        : null,
  };
};

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const checkUrlReady = (targetUrl: string, secure: boolean): Promise<boolean> =>
  new Promise((resolve) => {
    const parsed = new URL(targetUrl);
    const client = parsed.protocol === "https:" ? https : http;
    const request = client.request(
      parsed,
      {
        method: "GET",
        rejectUnauthorized: secure ? false : undefined,
      },
      (response) => {
        response.resume();
        resolve(Boolean(response.statusCode && response.statusCode < 500));
      },
    );

    request.setTimeout(2_500, () => {
      request.destroy();
      resolve(false);
    });
    request.on("error", () => resolve(false));
    request.end();
  });

/** The port of an address on this computer, or null for one elsewhere. */
const localPort = (address: string | null): number | null => {
  if (!address) return null;
  const { hostname, port, protocol } = new URL(address);
  const host = hostname.replace(/^\[|\]$/g, "");
  const local =
    host === "localhost" ||
    host.startsWith("127.") ||
    Object.values(networkInterfaces())
      .flatMap((entries) => entries ?? [])
      .some((entry) => entry.address === host);
  if (!local) return null;
  return Number(port) || (protocol === "https:" ? 443 : 80);
};

const localPorts = (addresses: Array<string | null>): number[] => [
  ...new Set(addresses.map(localPort).filter((port) => port !== null)),
];

/** The ports a start will need, before anything listens on them. */
const resolveStartPorts = (
  context: AirJamProjectContext,
  topology: AirJamRuntimeTopology,
): number[] => {
  const scripts = context.packageJson?.scripts;
  if (
    context.mode === "standalone-game" &&
    runsAirJamCli(scripts?.dev, "dev") &&
    runsAirJamCli(scripts?.topology, "topology")
  ) {
    const { game, server } = readProjectPorts(context.rootDir);
    return /--web-only\b/.test(scripts?.dev ?? "") ? [game] : [game, server];
  }
  return localPorts(
    Object.values(topology.surfaces).flatMap((surface) => [
      toStringOrNull(surface.appOrigin),
      toStringOrNull(surface.backendOrigin),
    ]),
  );
};

const gamePorts = ({ urls }: AirJamRuntimeTopology): number[] =>
  localPorts([urls.hostUrl, urls.controllerBaseUrl]);

/** Who listens on these ports, marking what this managed process started. */
const readManagedListeners = (
  managed: AirJamManagedDevProcess,
  ports: number[],
): Promise<PortListener[]> =>
  readPortListeners(ports, { pids: processFamilies([managed.pid]), ports });

/** Whether this folder's own record says its game is running. */
const isRecordedGame = (
  topology: AirJamRuntimeTopology,
  folder: string,
): boolean =>
  topology.mode === "standalone-dev" && readLiveDevTopology(folder) !== null;

/** Whether only our processes listen where the game is expected. */
const isServedByUs = (
  topology: AirJamRuntimeTopology,
  listeners: PortListener[],
): boolean => {
  const ports = gamePorts(topology);
  const serving = listeners.filter((listener) =>
    listener.ports.some((port) => ports.includes(port)),
  );
  return (
    (ports.length === 0 || serving.length > 0) &&
    serving.every(({ ours }) => ours)
  );
};

/** Returns who listens on the game's ports once it answers and is this project's. */
const waitForOwnGame = async (
  topology: AirJamRuntimeTopology,
  folder: string,
  managed: AirJamManagedDevProcess,
): Promise<PortListener[]> => {
  const ports = [...new Set([...gamePorts(topology), ...managed.ports])];
  const urls = [topology.urls.hostUrl, topology.urls.controllerBaseUrl].filter(
    (value) => value !== null,
  );
  const startedAt = Date.now();
  while (Date.now() - startedAt < START_TIMEOUT_MS) {
    const statuses = await Promise.all(
      urls.map((targetUrl) => checkUrlReady(targetUrl, topology.secure)),
    );
    if (statuses.every(Boolean)) {
      const listeners = await readManagedListeners(managed, ports);
      if (isRecordedGame(topology, folder) || isServedByUs(topology, listeners))
        return listeners;
    }
    await wait(500);
    if (!isManagedRunning(managed))
      throw new Error("Managed dev supervisor ended before it was ready.");
  }

  throw new Error(
    `Timed out waiting for Air Jam dev endpoints: ${urls.join(", ")}`,
  );
};

const readManagedProcessLogTail = async (
  logPath: string,
  maxLines = 60,
): Promise<string> => {
  if (!(await pathExists(logPath))) {
    return "";
  }

  const contents = await readFile(logPath, "utf8");
  return contents.split(/\r?\n/).filter(Boolean).slice(-maxLines).join("\n");
};

export const getDevStatus = async ({
  cwd = process.cwd(),
}: GetDevStatusOptions = {}): Promise<AirJamDevStatus> => {
  const context = await detectProjectContext({ cwd });
  const folders = await listProjectFolders(context);
  const managed = listManagedProcesses(context.rootDir);
  const processes = managed.filter(isManagedRunning);
  const managedPids = listManagedPids(managed);
  const knownPorts = listProjectPorts(folders, managed);
  const listeners = await readPortListeners(
    knownPorts,
    listOwnProcesses(folders, managed, managedPids),
  );
  const unmanagedProcesses = describeListeners(
    listeners.filter(({ pid }) => pid === null || !managedPids.includes(pid)),
  );
  const { getGameSessionBrokerStatus } =
    await import("./game-session-broker.js");
  return {
    gameSessionBroker: await getGameSessionBrokerStatus(context.rootDir),
    processes,
    unmanagedProcesses,
    knownPorts,
    advice: await adviseOn(context.rootDir, unmanagedProcesses),
  };
};

const resolveTopology = async ({
  cwd = process.cwd(),
  gameId,
  mode = "standalone-dev",
  secure = false,
}: GetTopologyOptions = {}): Promise<{
  context: AirJamProjectContext;
  /** Where the game keeps its own dev records. */
  folder: string;
  topology: AirJamRuntimeTopology;
}> => {
  const context = await detectProjectContext({ cwd });
  assertSupportedDevMode(context.packageJson, mode);
  if (!isKnownProjectMode(context.mode)) {
    throw new Error(
      "Air Jam topology is only available in recognized Air Jam projects.",
    );
  }

  const game =
    context.mode === "standalone-game" || gameId
      ? await inspectGame({ cwd, gameId })
      : ((await listGames({ cwd }))[0] ?? null);
  const resolvedGameId = game?.id ?? null;
  const controllerPath =
    game?.declaration.controllerPath ?? DEFAULT_CONTROLLER_PATH;
  const topologyCommand = await resolveTopologyCommand({
    context,
    gameId: resolvedGameId,
    mode,
    secure,
  });
  const topologyResult = runCommandResult({
    command: topologyCommand.command,
    args: topologyCommand.args,
    cwd: context.rootDir,
  });

  if (!topologyResult.ok) {
    throw new Error(
      `Failed to inspect Air Jam topology.\n\n${topologyResult.stderr || topologyResult.stdout}`,
    );
  }

  const parsed = parseJsonFromCommandOutput<RawTopologyCommandResult>(
    topologyResult.stdout,
  );
  const surfaces = toObject(parsed.surfaces) as Record<string, JsonObject>;
  const matchingProcess =
    listManagedProcesses(context.rootDir).find(
      (processInfo) =>
        isManagedRunning(processInfo) &&
        processInfo.mode === mode &&
        processInfo.secure === secure &&
        processInfo.gameId === resolvedGameId,
    ) ?? null;

  const topology: AirJamRuntimeTopology = {
    projectMode: context.mode,
    mode,
    topologyMode: topologyCommand.topologyMode,
    gameId: resolvedGameId,
    secure,
    surfaces,
    urls: buildUrlSummary({
      mode,
      gameId: resolvedGameId,
      surfaces,
      controllerPath,
    }),
    process: matchingProcess,
  };
  return { context, folder: game?.rootDir ?? context.rootDir, topology };
};

export const getTopology = async (
  options: GetTopologyOptions = {},
): Promise<AirJamRuntimeTopology> => (await resolveTopology(options)).topology;

/** The addresses of this project's game while it runs; fails rather than naming someone else's. */
export const getRunningTopology = async (
  options: GetTopologyOptions = {},
): Promise<AirJamRuntimeTopology> => {
  const { context, folder, topology } = await resolveTopology(options);
  if (
    isRecordedGame(topology, folder) ||
    (topology.process &&
      isServedByUs(
        topology,
        await readManagedListeners(topology.process, gamePorts(topology)),
      ))
  )
    return topology;
  const managed = listManagedProcesses(context.rootDir);
  const holders = await readPortHolders(
    localPorts([topology.urls.hostUrl]),
    listOwnProcesses(await listProjectFolders(context), managed),
  );
  const advice = await adviseOn(context.rootDir, holders);
  throw new Error(
    [
      `This project's game is not running at ${topology.urls.hostUrl ?? "its address"}. Start it with airjam.start_dev or \`pnpm run dev\`, or pass the full controllerJoinUrl of a room that is already open.`,
      ...(advice ? [advice] : []),
    ].join("\n"),
  );
};

export const startDev = async ({
  cwd = process.cwd(),
  gameId,
  mode = "standalone-dev",
  secure = false,
}: StartDevOptions = {}): Promise<StartDevResult> => {
  const { context, folder, topology } = await resolveTopology({
    cwd,
    gameId,
    mode,
    secure,
  });
  const { projectMode } = topology;
  const resolvedGameId = topology.gameId;
  if (topology.process) {
    await waitForOwnGame(topology, folder, topology.process);
    return {
      process: topology.process,
      reusedExistingProcess: true,
      topology,
    };
  }

  const existingProcesses = listManagedProcesses(context.rootDir);
  if (existingProcesses.length > 0) {
    throw new Error(
      `Air Jam devtools already manages ${existingProcesses.length} running dev process(es) in ${context.rootDir}. Stop them first with airjam.stop_dev (\`pnpm exec airjam dev stop\`).`,
    );
  }
  if (isRecordedGame(topology, folder))
    return { process: null, reusedExistingProcess: true, topology };

  const ports = resolveStartPorts(context, topology);
  const { server } = readProjectPorts(context.rootDir);
  const borrowsServer =
    context.mode === "standalone-game" &&
    ports.includes(server) &&
    (await ownsRoomServer(folder, server));
  const own = listOwnProcesses(await listProjectFolders(context), []);
  await assertPortsFree({
    folder: context.rootDir,
    ports: borrowsServer ? ports.filter((port) => port !== server) : ports,
    own,
  });

  const startCommand = await resolveStartCommand({
    context,
    cwd: context.rootDir,
    gameId: resolvedGameId,
    mode,
    secure,
  });
  const processId = randomUUID();
  const logPath = getManagedProcessLogPath(context.rootDir, processId);
  await mkdir(path.dirname(logPath), { recursive: true });
  const logFd = openSync(logPath, "a");
  const supervisorPath = resolveDevtoolsHelperScript(
    "managed-dev-supervisor.ts",
  );
  const supervisorDescriptor = Buffer.from(
    JSON.stringify({
      command: startCommand.command,
      args: startCommand.args,
      cwd: context.rootDir,
    }),
    "utf8",
  ).toString("base64url");
  const child = crossSpawn(
    process.execPath,
    [...resolveDevtoolsHelperArgs(supervisorPath), supervisorDescriptor],
    {
      cwd: context.rootDir,
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: {
        ...process.env,
        CI: process.env.CI ?? "1",
        NO_UPDATE_NOTIFIER: "1",
      },
    },
  );
  const childExited = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.once("exit", (code, signal) => {
      resolve({ code, signal });
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
  } finally {
    closeSync(logFd);
  }
  child.unref();

  const supervisor = recordProcess(child.pid ?? 0);
  const managedProcess: AirJamManagedDevProcess = {
    id: processId,
    pid: supervisor.processId,
    cwd: context.rootDir,
    projectMode,
    mode,
    topologyMode: startCommand.topologyMode,
    secure,
    gameId: resolvedGameId,
    command: startCommand.command,
    args: startCommand.args,
    logPath,
    expectedLogPath: startCommand.expectedLogPath,
    startedAt: new Date().toISOString(),
    ports,
    recorded: [supervisor],
  };

  writeRegistry(context.rootDir, [managedProcess]);

  try {
    topology.process = managedProcess;
    const listeners = await Promise.race([
      waitForOwnGame(topology, folder, managedProcess),
      childExited.then(({ code, signal }) => {
        throw new Error(
          signal
            ? `Managed dev supervisor exited from signal ${signal}.`
            : `Managed dev supervisor exited with code ${code ?? "unknown"}.`,
        );
      }),
    ]);
    managedProcess.recorded.push(
      ...listeners.flatMap(({ pid, ours }) =>
        pid !== null && ours ? [recordProcess(pid)] : [],
      ),
    );
    writeRegistry(context.rootDir, [managedProcess]);
    return {
      process: managedProcess,
      reusedExistingProcess: false,
      topology,
    };
  } catch (error) {
    await stopProcesses(managedProcess.recorded.slice(1), supervisor);
    writeRegistry(
      context.rootDir,
      readRegistry(context.rootDir).filter(({ id }) => id !== processId),
    );
    const logTail = await readManagedProcessLogTail(logPath);
    const message = [
      error instanceof Error ? error.message : String(error ?? "Unknown error"),
      // Somebody may have taken a port between our check and the game's own start.
      await adviseOn(context.rootDir, await readPortHolders(ports, own)),
    ]
      .filter(Boolean)
      .join("\n\n");
    throw new Error(
      logTail ? `${message}\n\nManaged dev log tail:\n${logTail}` : message,
    );
  }
};

export const stopDev = async ({
  cwd = process.cwd(),
  processId,
  mode,
}: StopDevOptions = {}): Promise<StopDevResult> => {
  const context = await detectProjectContext({ cwd });
  const processes = listManagedProcesses(context.rootDir);
  const selected = processes.filter((processInfo) => {
    if (processId) {
      return processInfo.id === processId;
    }
    if (mode) {
      return processInfo.mode === mode;
    }
    return true;
  });

  for (const { recorded } of selected)
    await stopProcesses(recorded.slice(1), recorded[0]);

  writeRegistry(
    context.rootDir,
    processes.filter((processInfo) => !selected.includes(processInfo)),
  );

  return {
    stopped: selected,
  };
};

export const resetLocalDev = async ({
  cwd = process.cwd(),
}: ResetLocalDevOptions = {}): Promise<ResetLocalDevResult> => {
  const context = await detectProjectContext({ cwd });
  const { stopGameSessionBroker } = await import("./game-session-broker.js");
  const gameSessionBroker = await stopGameSessionBroker(context.rootDir);
  // The records name the ports in use, so read them before anything stops.
  const folders = await listProjectFolders(context);
  const knownPorts = listProjectPorts(
    folders,
    listManagedProcesses(context.rootDir),
  );
  const stoppedManaged = (await stopDev({ cwd: context.rootDir })).stopped;

  const own = folders.flatMap(
    (folder) => readFolderProcesses(folder).processes,
  );
  const ownPids = own.map(({ processId }) => processId);
  const listeners = await readPortListeners(knownPorts);
  const stoppedUnmanaged = describeListeners(
    ownPids.map((pid) => ({
      pid,
      ports: listeners.find((listener) => listener.pid === pid)?.ports ?? [],
      ours: true,
    })),
  );
  await stopProcesses(own);

  const remainingUnmanaged = await readPortHolders(knownPorts);
  return {
    gameSessionBroker,
    stoppedManaged,
    stoppedUnmanaged,
    remainingUnmanaged,
    knownPorts,
    advice: await adviseOn(context.rootDir, remainingUnmanaged),
  };
};
