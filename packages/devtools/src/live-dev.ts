import { parseRuntimeTopology } from "@air-jam/sdk/runtime-topology";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { z } from "zod";
import { readPortListeners, type OwnProcesses } from "./project-ports.js";
import {
  processTree,
  recordedProcessSchema,
  recordProcess,
  runningProcesses,
} from "./recorded-processes.js";

export { assertPortsFree, readListenerCommands } from "./project-ports.js";

const portSchema = z.number().int().positive();
const gameSchema = z.object({
  process: recordedProcessSchema,
  port: portSchema.nullable(),
  topology: z
    .unknown()
    .transform((value) => parseRuntimeTopology(JSON.stringify(value))),
});
const roomServerSchema = z.object({
  port: portSchema,
  processes: z.array(recordedProcessSchema),
});

export const devtoolsPath = (folder: string, name: string): string =>
  path.join(folder, ".airjam", "devtools", name);
const gamePath = (folder: string) => devtoolsPath(folder, "dev-topology.json");
const roomServerPath = (folder: string) =>
  devtoolsPath(folder, "room-server.json");

/** A record that is missing, half written or from another version proves nothing. */
export const readDevRecord = <T>(file: string, schema: z.ZodType<T>) => {
  try {
    return schema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    if (missing || error instanceof SyntaxError || error instanceof z.ZodError)
      return null;
    throw error;
  }
};

export const writeDevRecord = (file: string, record: unknown): string => {
  const contents = `${JSON.stringify(record, null, 2)}\n`;
  const temporaryFile = `${file}.${process.pid}.tmp`;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(temporaryFile, contents);
  renameSync(temporaryFile, file);
  return contents;
};

/** The game this process serves; returns the call that removes the record. */
export const registerLiveDevTopology = ({
  cwd,
  port,
  serializedTopology,
}: {
  cwd: string;
  port: number | null;
  serializedTopology: string;
}): (() => void) => {
  const file = gamePath(cwd);
  const contents = writeDevRecord(
    file,
    gameSchema.parse({
      process: recordProcess(process.pid),
      port,
      topology: JSON.parse(serializedTopology),
    }),
  );
  return () => {
    try {
      if (readFileSync(file, "utf8") === contents) rmSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  };
};

/** The game running from this folder, if there is one. */
export const readLiveDevTopology = (folder: string) => {
  const record = readDevRecord(gamePath(folder), gameSchema);
  return record && runningProcesses([record.process]).length > 0
    ? record
    : null;
};

/** Remembers the room server this folder started, wrapper processes included. */
export const recordRoomServer = ({
  cwd,
  port,
  launcherPid,
}: {
  cwd: string;
  port: number;
  launcherPid: number;
}): void => {
  writeDevRecord(roomServerPath(cwd), {
    port,
    processes: processTree(launcherPid).map(recordProcess),
  });
};

export const readRoomServer = (folder: string) => {
  const record = readDevRecord(roomServerPath(folder), roomServerSchema);
  const processes = record ? runningProcesses(record.processes) : [];
  return record && processes.length > 0
    ? { port: record.port, processes }
    : null;
};

/** The processes this folder's own dev records name and that still run. */
export const readFolderProcesses = (folder: string) => {
  const game = readLiveDevTopology(folder);
  const server = readRoomServer(folder);
  return {
    processes: [
      ...(game ? [game.process] : []),
      ...(server ? server.processes : []),
    ],
    ports: [game?.port, server?.port].filter(
      (port) => typeof port === "number",
    ),
  };
};

export const readOwnProcesses = (folder: string): OwnProcesses => {
  const { processes, ports } = readFolderProcesses(folder);
  return { pids: processes.map(({ processId }) => processId), ports };
};

/** True when the room server on this port is the one this folder started. */
export const ownsRoomServer = async (
  folder: string,
  port: number,
): Promise<boolean> => {
  const server = readRoomServer(folder);
  if (server?.port !== port) return false;
  const listeners = await readPortListeners([port], {
    pids: server.processes.map(({ processId }) => processId),
    ports: [port],
  });
  return listeners.length > 0 && listeners.every(({ ours }) => ours);
};
