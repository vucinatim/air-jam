import { existsSync, readFileSync, readlinkSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { parseEnv } from "node:util";
import { runCommandResult } from "./commands.js";
import { processTable } from "./process-scope.js";
import type { AirJamPortHolder } from "./types.js";

export type { AirJamPortHolder } from "./types.js";

/** What a project's live records prove: processes, and the ports they were recorded with. */
export type OwnProcesses = { pids: number[]; ports: number[] };
const NOTHING_OWN: OwnProcesses = { pids: [], ports: [] };

const PORT_DEFAULTS = { VITE_PORT: 5173, AIR_JAM_SERVER_PORT: 4000 } as const;
type PortVariable = keyof typeof PORT_DEFAULTS;
const PORT_VARIABLES = Object.keys(PORT_DEFAULTS) as PortVariable[];
const ORIGIN_VARIABLES = [
  "VITE_AIR_JAM_PUBLIC_HOST",
  "VITE_AIR_JAM_SERVER_URL",
] as const;

/** The environment `airjam dev` would run with in this folder. */
const readProjectEnvironment = (
  folder: string,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => {
  const settings: NodeJS.ProcessEnv = {};
  for (const name of [".env", ".env.local"]) {
    const file = path.join(folder, name);
    if (existsSync(file))
      Object.assign(settings, parseEnv(readFileSync(file, "utf8")));
  }
  for (const [key, value] of Object.entries(env))
    if (value) settings[key] = value;
  return settings;
};

const readPort = (settings: NodeJS.ProcessEnv, name: PortVariable) => {
  const port = Number.parseInt(settings[name] ?? "", 10);
  return port > 0 && port < 65_536 ? port : PORT_DEFAULTS[name];
};

/** The ports this folder is set to use: shell, then `.env.local`, then `.env`. */
export const readProjectPorts = (
  folder: string,
  env: NodeJS.ProcessEnv = process.env,
): { game: number; server: number } => {
  const settings = readProjectEnvironment(folder, env);
  return {
    game: readPort(settings, "VITE_PORT"),
    server: readPort(settings, "AIR_JAM_SERVER_PORT"),
  };
};

const canListen = (port: number, host: string) =>
  new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.once("error", (error: NodeJS.ErrnoException) =>
      // A computer without IPv6 has nothing there that could be taken.
      resolve(["EADDRNOTAVAIL", "EAFNOSUPPORT"].includes(error.code ?? "")),
    );
    server.listen({ port, host, ipv6Only: host === "::" }, () =>
      server.close(() => resolve(true)),
    );
  });

const isPortFree = async (port: number): Promise<boolean> => {
  for (const host of ["127.0.0.1", "0.0.0.0", "::1", "::"])
    if (!(await canListen(port, host))) return false;
  return true;
};

const answers = (port: number, host: string) =>
  new Promise<boolean>((resolve) => {
    const socket = net.createConnection({ port, host });
    const finish = (answered: boolean) => {
      socket.destroy();
      resolve(answered);
    };
    socket.setTimeout(400, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });

const readLsof = (args: string[]): string[] => {
  const { stdout } = runCommandResult({
    command: "lsof",
    args: ["-nP", ...args],
    cwd: process.cwd(),
  });
  return stdout.split(/\r?\n/);
};

const listListeners = (ports: number[]): Map<number, Set<number>> => {
  const listeners = new Map<number, Set<number>>();
  if (ports.length === 0) return listeners;
  let pid = 0;
  for (const line of readLsof([
    ...ports.map((port) => `-iTCP:${port}`),
    "-sTCP:LISTEN",
    "-Fpn",
  ])) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    const port = Number(/^n.*:(\d+)$/.exec(line)?.[1]);
    if (pid > 0 && ports.includes(port))
      listeners.set(pid, (listeners.get(pid) ?? new Set()).add(port));
  }
  return listeners;
};

const readFolders = (pids: number[]): Map<number, string> => {
  const folders = new Map<number, string>();
  if (pids.length === 0) return folders;
  let pid = 0;
  for (const line of readLsof(["-a", "-p", pids.join(","), "-dcwd", "-Fn"])) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    if (line.startsWith("n/")) folders.set(pid, line.slice(1));
  }
  return folders;
};

/** The program's name alone: a command line may carry a password or a token. */
const readProgram = (pid: number): string | null => {
  if (process.platform === "win32") return null;
  if (process.platform === "linux")
    try {
      return path.basename(
        readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, ""),
      );
    } catch {
      // Another user's process hides its file; ps still gives its short name.
    }
  const { stdout } = runCommandResult({
    command: "ps",
    args: ["-p", String(pid), "-o", "comm="],
    cwd: process.cwd(),
  });
  return path.basename(stdout.trim()) || null;
};

/** Whole command lines of what listens on a port. Never for showing: they may hold secrets. */
export const readListenerCommands = (port: number): string[] => {
  const pids = listListeners([port]);
  return pids.size === 0
    ? []
    : processTable()
        .filter((row) => pids.has(row.processId))
        .map((row) => row.command);
};

/** Names these processes: number, program and folder, as far as the system tells. */
export const describeProcesses = (
  processes: Map<number, Iterable<number>>,
  ownPids: number[],
): AirJamPortHolder[] => {
  const pids = [...processes.keys()];
  if (pids.length === 0) return [];
  const folders = readFolders(pids);
  return pids.map((pid) => ({
    pid,
    ports: [...processes.get(pid)!].sort((left, right) => left - right),
    program: readProgram(pid),
    folder: folders.get(pid) ?? null,
    ours: ownPids.includes(pid),
  }));
};

const readHolders = async (
  ports: number[],
  own: OwnProcesses,
  isHeld: (port: number) => boolean | Promise<boolean>,
): Promise<AirJamPortHolder[]> => {
  const listeners = listListeners(ports);
  const holders = describeProcesses(listeners, own.pids);
  const named = new Set(holders.flatMap((holder) => holder.ports));
  for (const port of ports)
    if (!named.has(port) && (await isHeld(port)))
      holders.push({
        pid: null,
        ports: [port],
        program: null,
        folder: null,
        ours: own.ports.includes(port),
      });
  return holders;
};

/** Who listens on these ports now. Looks only, so a server that is starting is not disturbed. */
export const readPortHolders = (
  ports: number[],
  own: OwnProcesses = NOTHING_OWN,
): Promise<AirJamPortHolder[]> =>
  readHolders(
    ports,
    own,
    async (port) =>
      (await answers(port, "127.0.0.1")) || (await answers(port, "::1")),
  );

const findFreePort = async (from: number, except = 0): Promise<number> => {
  for (let port = from; port < 65_536; port += 1)
    if (port !== except && (await isPortFree(port))) return port;
  return findFreePort(1_024, except);
};

const describeHolder = ({ pid, ports, program, folder }: AirJamPortHolder) => {
  const port = `Port ${ports.join(" and ")} is taken`;
  if (pid === null)
    return `${port} by a process this system does not name to us`;
  return `${port} by process ${pid}${program ? ` (${program})` : ""}${folder ? `, running in ${folder}` : ""}`;
};

const namesPort = (origin: string | undefined, ports: number[]) => {
  try {
    return Boolean(origin) && ports.includes(Number(new URL(origin!).port));
  } catch {
    return false;
  }
};

/** Names who holds the ports and gives two lines for `.env.local` that work right now. */
export const explainPortHolders = async ({
  folder,
  holders,
  env = process.env,
}: {
  folder: string;
  holders: AirJamPortHolder[];
  env?: NodeJS.ProcessEnv;
}): Promise<string> => {
  const settings = readProjectEnvironment(folder, env);
  const taken = holders.flatMap(({ ports }) => ports);
  const configured = PORT_VARIABLES.map((name) => readPort(settings, name));
  const game = await findFreePort(configured[0]);
  const server = await findFreePort(configured[1], game);
  const shell = PORT_VARIABLES.filter((name) => env[name]);
  const origins = ORIGIN_VARIABLES.filter((name) =>
    namesPort(settings[name], taken),
  );
  const elsewhere = taken.filter((port) => !configured.includes(port));
  return [
    ...holders.map((holder) =>
      holder.ours
        ? `${describeHolder(holder)}. It belongs to this project; airjam.reset_local over MCP, or \`pnpm exec airjam reset local\`, ends it.`
        : `${describeHolder(holder)}. Air Jam cannot show that it belongs to this project, so it leaves it running. Stop it yourself if you no longer need it.`,
    ),
    `To run this project beside it, put these two lines in ${path.join(folder, ".env.local")}, in place of any VITE_PORT and AIR_JAM_SERVER_PORT there, and start it again (airjam.start_dev over MCP, or \`pnpm run dev\`). Both ports are free now:`,
    "",
    `VITE_PORT=${game}`,
    `AIR_JAM_SERVER_PORT=${server}`,
    ...(shell.length > 0 || origins.length > 0 || elsewhere.length > 0
      ? [""]
      : []),
    ...(shell.length > 0
      ? [
          `The environment this command runs in sets ${shell.join(" and ")} too and wins over the file; change it there.`,
        ]
      : []),
    ...origins.map(
      (name) =>
        `${name} names the taken port too (${settings[name]}); change it as well.`,
    ),
    ...(elsewhere.length > 0
      ? [
          `Port ${elsewhere.join(" and ")} is chosen by this project's own commands, not by these two lines.`,
        ]
      : []),
  ].join("\n");
};

/** Fails, naming the holders, unless every port is free. */
export const assertPortsFree = async ({
  folder,
  ports,
  own = NOTHING_OWN,
  env,
}: {
  folder: string;
  ports: number[];
  own?: OwnProcesses;
  env?: NodeJS.ProcessEnv;
}): Promise<void> => {
  const taken: number[] = [];
  for (const port of ports) if (!(await isPortFree(port))) taken.push(port);
  if (taken.length === 0) return;
  const holders = await readHolders(taken, own, () => true);
  throw new Error(
    `Nothing was started.\n${await explainPortHolders({ folder, holders, env })}`,
  );
};
