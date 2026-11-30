import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { registerLiveDevTopology } from "./live-dev-topology.mjs";
import { sourceFencePlugin } from "./source-fence.mjs";

// Resolve the game's Vite, keeping it an app dependency rather than a CLI copy.
const require = createRequire(resolve("package.json"));
const { createServer } = await import(
  pathToFileURL(require.resolve("vite")).href
);
const host = process.env.AIR_JAM_BIND_HOST?.trim();
const server = await createServer({
  plugins: [sourceFencePlugin()],
  ...(host ? { server: { host } } : {}),
});
await server.listen();
if (process.env.VITE_AIR_JAM_RUNTIME_TOPOLOGY) {
  const cleanup = registerLiveDevTopology({
    cwd: server.config.root,
    serializedTopology: process.env.VITE_AIR_JAM_RUNTIME_TOPOLOGY,
  });
  process.once("exit", cleanup);
}
server.printUrls();
server.bindCLIShortcuts({ print: true });
