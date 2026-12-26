import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { denyGeneratedState } from "./generated-state.mjs";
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
      export async function resolveConfig() {
        return { server: { fs: { deny: [".env"] } } };
      }
      export async function createServer(config) {
        const root = path.join(process.cwd(), "web");
        const routes = new Map();
        const middlewares = { use: (route, handler) => routes.set(route, handler) };
        config.plugins
          .find(({ name }) => name === "airjam-game-id")
          .configureServer({ middlewares });
        return {
          config: { root },
          async listen() {},
          printUrls() {
            const record = JSON.parse(fs.readFileSync(".airjam/devtools/dev-topology.json", "utf8"));
            let gameId;
            routes.get("/__airjam/game-id")({}, { end: (text) => (gameId = text) });
            console.log(JSON.stringify({
              answersWithItsRecord: gameId === record.id,
              server: config.server,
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
    const fs = { deny: [".env", "**/.airjam/**"] };
    for (const [input, expected] of [
      ["", { fs }],
      [" 127.0.0.1 ", { fs, host: "127.0.0.1" }],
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
        answersWithItsRecord: true,
        server: expected,
        topology,
        viteRootRecord: false,
      });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the dev server refuses keys and test copies, even for a game that lives under .airjam", async () => {
  const folder = await mkdtemp(join(tmpdir(), "airjam-vite-deny-"));
  const { createServer, resolveConfig } = await import(
    pathToFileURL(
      createRequire(
        new URL("../../../games/pong/package.json", import.meta.url),
      ).resolve("vite"),
    ).href
  );
  try {
    for (const root of [join(folder, "game"), join(folder, ".airjam/a (b)")]) {
      const zip = ".airjam/artifacts/runs/id/source.zip";
      await mkdir(join(root, ".airjam/artifacts/runs/id"), { recursive: true });
      await writeFile(join(root, zip), "planted");
      await writeFile(join(root, ".env.local"), "KEY=planted");
      await writeFile(join(root, "game.js"), "export const score = 7;");
      const server = await createServer({
        configFile: false,
        root,
        logLevel: "silent",
        server: {
          host: "127.0.0.1",
          port: 0,
          fs: { deny: await denyGeneratedState(resolveConfig, root) },
        },
      });
      try {
        await server.listen();
        const status = async (path) =>
          (
            await fetch(
              `http://127.0.0.1:${server.httpServer.address().port}${path}`,
            )
          ).status;
        assert.equal(await status("/game.js"), 200);
        for (const path of [
          "/.env.local",
          `/${zip}`,
          `/${zip}?raw`,
          encodeURI(`/@fs${root}/${zip}`),
        ])
          assert.equal(await status(path), 403, path);
      } finally {
        await server.close();
      }
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
