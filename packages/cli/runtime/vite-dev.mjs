import {
  GAME_ID_PATH,
  registerLiveDevTopology,
} from "@air-jam/devtools/live-dev";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertPublicFolderIsApart,
  denyGeneratedState,
} from "./generated-state.mjs";
import { releaseIdleBundler } from "./idle-bundler.mjs";
import { remoteRoomErrorsPlugin } from "./remote-room-errors.mjs";
import { sourceFencePlugin } from "./source-fence.mjs";

// Resolve the game's Vite, keeping it an app dependency rather than a CLI copy.
const require = createRequire(resolve("package.json"));
const vitePath = require.resolve("vite");
releaseIdleBundler(vitePath);
const { createServer, resolveConfig } = await import(
  pathToFileURL(vitePath).href
);
const id = randomUUID();
const gameIdPlugin = {
  name: "airjam-game-id",
  configureServer: ({ middlewares }) => {
    middlewares.use(GAME_ID_PATH, (_request, response) => response.end(id));
  },
};
const host = process.env.AIR_JAM_BIND_HOST?.trim();
const server = await createServer({
  plugins: [gameIdPlugin, sourceFencePlugin(), remoteRoomErrorsPlugin()],
  server: {
    fs: { deny: await denyGeneratedState(resolveConfig) },
    ...(host ? { host } : {}),
  },
});
assertPublicFolderIsApart(server.config.publicDir);
await server.listen();
if (process.env.VITE_AIR_JAM_RUNTIME_TOPOLOGY) {
  const cleanup = registerLiveDevTopology({
    id,
    cwd: process.cwd(),
    port: server.httpServer?.address()?.port ?? null,
    serializedTopology: process.env.VITE_AIR_JAM_RUNTIME_TOPOLOGY,
  });
  process.once("exit", cleanup);
}
server.printUrls();
server.bindCLIShortcuts({ print: true });
