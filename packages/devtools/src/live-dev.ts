import { parseRuntimeTopology } from "@air-jam/sdk/runtime-topology";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { z } from "zod";
import { readPortListeners } from "./project-ports.js";
import {
  processTree,
  recordedProcessSchema,
  recordProcess,
  runningProcesses,
} from "./recorded-processes.js";

export { assertPortsFree, readListenerCommands } from "./project-ports.js";

const portSchema = z.number().int().positive();
const gameSchema = z.object({
  id: z.uuid(),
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

/** Where our dev server answers with the id of its own record. */
export const GAME_ID_PATH = "/__airjam/game-id";

/** The game this process serves, which must answer at `GAME_ID_PATH` with this id; returns the call that removes the record. */
export const registerLiveDevTopology = ({
  id,
  cwd,
  port,
  serializedTopology,
}: {
  id: string;
  cwd: string;
  port: number | null;
  serializedTopology: string;
}): (() => void) => {
  const file = gamePath(cwd);
  const contents = writeDevRecord(
    file,
    gameSchema.parse({
      id,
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

/** The game process recorded in this folder while it runs. Whether it still answers is `servesGame`'s question. */
export const readLiveDevTopology = (folder: string) => {
  const record = readDevRecord(gamePath(folder), gameSchema);
  return record && runningProcesses([record.process]).length > 0
    ? record
    : null;
};

export type LiveGame = NonNullable<ReturnType<typeof readLiveDevTopology>>;

const ANSWER_LIMIT = 1_000;

/** What answers at an address: its status and the start of its text, or null. */
export const readAnswer = (
  url: string | URL,
): Promise<{ status: number; text: string } | null> =>
  new Promise((resolve) => {
    const address = new URL(url);
    const client = address.protocol === "https:" ? https : http;
    const request = client.get(
      address,
      // A local certificate is self-signed; what the address answers is what counts.
      { rejectUnauthorized: false, timeout: 2_500 },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          if (text.length < ANSWER_LIMIT) text += chunk;
        });
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 500, text }),
        );
        response.on("error", () => resolve(null));
      },
    );
    request.on("timeout", () => request.destroy());
    request.on("error", () => resolve(null));
  });

/** Whether this very game answers at this address, through any proxy or tunnel. */
export const servesGame = async (
  game: LiveGame,
  url: string,
): Promise<boolean> =>
  (await readAnswer(new URL(GAME_ID_PATH, url)))?.text === game.id;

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

export const readOwnPids = (folder: string): number[] =>
  readFolderProcesses(folder).processes.map(({ processId }) => processId);

/** True when the room server on this port is the one this folder started. */
export const ownsRoomServer = async (
  folder: string,
  port: number,
): Promise<boolean> => {
  const server = readRoomServer(folder);
  if (server?.port !== port) return false;
  const listeners = await readPortListeners(
    [port],
    server.processes.map(({ processId }) => processId),
  );
  return listeners.length > 0 && listeners.every(({ ours }) => ours);
};
