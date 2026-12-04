import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildStandaloneGameTopology } from "./runtime-topology.mjs";

test("the Vite launcher honors bind host overrides and records topology in the game directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "airjam-vite-launcher-"));
  try {
    await writeFile(join(root, "package.json"), '{"private":true}');
    const vite = join(root, "node_modules/vite");
    await mkdir(vite, { recursive: true });
    await writeFile(
      join(vite, "package.json"),
      '{"type":"module","main":"index.js"}',
    );
    await writeFile(
      join(vite, "index.js"),
      `
      import fs from "node:fs";
      import path from "node:path";
      export async function createServer(config) {
        const root = path.join(process.cwd(), "web");
        return {
          config: { root },
          async listen() {},
          printUrls() {
            const record = JSON.parse(fs.readFileSync(".airjam/devtools/dev-topology.json", "utf8"));
            console.log(JSON.stringify({
              server: config.server ?? null,
              topology: record.topology,
              viteRootRecord: fs.existsSync(path.join(root, ".airjam/devtools/dev-topology.json")),
            }));
          },
          bindCLIShortcuts() {},
        };
      }
    `,
    );
    const topology = buildStandaloneGameTopology({
      surfaceRole: "host",
      publicHost: "http://10.0.0.2:53417",
      backendOrigin: "http://127.0.0.1:43400",
    });
    for (const [input, expected] of [
      ["", null],
      [" 127.0.0.1 ", { host: "127.0.0.1" }],
    ]) {
      const output = execFileSync(
        process.execPath,
        [fileURLToPath(new URL("./vite-dev.mjs", import.meta.url))],
        {
          cwd: root,
          env: {
            ...process.env,
            AIR_JAM_BIND_HOST: input,
            VITE_AIR_JAM_RUNTIME_TOPOLOGY: JSON.stringify(topology),
          },
          encoding: "utf8",
        },
      );
      assert.deepEqual(JSON.parse(output), {
        server: expected,
        topology,
        viteRootRecord: false,
      });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
