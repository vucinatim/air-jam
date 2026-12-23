import { getAirJamDevBackendUrl } from "./vite-https.mjs";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const BROWSER_LOGS = "/__airjam/dev/browser-logs";
const DIAGNOSTIC = /^\[AirJam\]\[AJ_\w+\]/;

/** The Air Jam errors in a page's log batch, as lines for the terminal. */
export const readAirJamErrors = (body) => {
  try {
    return JSON.parse(body)
      .entries.filter(
        ({ level, message }) => level === "error" && DIAGNOSTIC.test(message),
      )
      .map(({ message }) => message);
  } catch {
    return [];
  }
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
      server.middlewares.use(BROWSER_LOGS, async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        for (const message of readAirJamErrors(Buffer.concat(chunks)))
          server.config.logger.error(message, { timestamp: true });
        response.setHeader("content-type", "application/json");
        response.end('{"ok":true}');
      });
    },
  };
}
