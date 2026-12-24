import {
  AIRJAM_DEV_BROWSER_LOGS_LIMIT_BYTES,
  AIRJAM_DEV_BROWSER_LOGS_PATH,
} from "@air-jam/sdk/protocol";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { getAirJamDevBackendUrl } from "./vite-https.mjs";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DIAGNOSTIC = /^\[AirJam\]\[AJ_\w+\]/;
const LINE_LIMIT = 1_000;
const LINES_PER_BATCH = 5;

const batchSchema = z.object({
  entries: z.array(z.object({ level: z.string(), message: z.string() })),
});

const readBounded = async (request) => {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.byteLength;
    if (length > AIRJAM_DEV_BROWSER_LOGS_LIMIT_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
};

const parseBatch = (body) => {
  try {
    return batchSchema.safeParse(JSON.parse(body)).data ?? null;
  } catch {
    return null;
  }
};

/** Whoever reaches the port writes these lines: one plain, short line each. */
const toTerminalLine = (message) =>
  stripVTControlCharacters(message)
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .slice(0, LINE_LIMIT);

/** Takes a page's log batch and prints Air Jam's own errors from it. */
export const receiveRemoteRoomErrors = async (request, response, print) => {
  const answer = (status) => {
    response.statusCode = status;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ok: status === 200 }));
  };
  const body = await readBounded(request);
  if (body === null) return answer(413);
  const batch = parseBatch(body);
  if (!batch) return answer(400);
  batch.entries
    .filter(
      ({ level, message }) => level === "error" && DIAGNOSTIC.test(message),
    )
    .slice(0, LINES_PER_BATCH)
    .forEach(({ message }) => print(toTerminalLine(message)));
  answer(200);
};

/**
 * A local Air Jam server keeps the page's log. With rooms somewhere else
 * nobody does, so the dev server keeps those batches at home and prints Air
 * Jam's own errors, such as a refused room, in the terminal.
 */
export function remoteRoomErrorsPlugin(env = process.env) {
  return {
    name: "airjam-remote-room-errors",
    apply: "serve",
    configureServer(server) {
      if (LOOPBACK.has(new URL(getAirJamDevBackendUrl(env)).hostname)) return;
      server.middlewares.use(
        AIRJAM_DEV_BROWSER_LOGS_PATH,
        (request, response, next) => {
          if (request.method !== "POST") return next();
          receiveRemoteRoomErrors(request, response, (line) =>
            server.config.logger.error(line, { timestamp: true }),
          ).catch(next);
        },
      );
    },
  };
}
