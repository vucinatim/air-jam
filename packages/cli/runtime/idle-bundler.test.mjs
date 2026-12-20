import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";
import { releaseIdleBundler } from "./idle-bundler.mjs";

async function game({ esbuild }) {
  const root = await mkdtemp(join(tmpdir(), "airjam-idle-bundler-"));
  const install = async (name, files) => {
    await mkdir(join(root, "node_modules", name), { recursive: true });
    for (const [file, text] of Object.entries(files))
      await writeFile(join(root, "node_modules", name, file), text);
  };
  await install("vite", { "package.json": '{"main":"index.js"}', "index.js": "" });
  if (esbuild)
    await install("esbuild", {
      "package.json": '{"main":"index.js"}',
      "index.js": "exports.stops = 0; exports.stop = async () => { exports.stops++; };",
    });
  return { root, vitePath: join(root, "node_modules/vite/index.js") };
}

test("the bundler stops once after three idle seconds, never while it has work open", async (context) => {
  const { root, vitePath } = await game({ esbuild: true });
  context.after(() => rm(root, { recursive: true, force: true }));
  let busy = true;
  mock.method(process, "getActiveResourcesInfo", () => (busy ? ["ProcessWrap"] : []));
  mock.timers.enable({ apis: ["setInterval"] });
  context.after(() => mock.reset());
  releaseIdleBundler(vitePath);
  const bundler = createRequire(vitePath)("esbuild");
  mock.timers.tick(10_000);
  assert.equal(bundler.stops, 0);
  busy = false;
  mock.timers.tick(2_000);
  assert.equal(bundler.stops, 0);
  mock.timers.tick(10_000);
  assert.equal(bundler.stops, 1);
  busy = true;
  mock.timers.tick(1_000);
  busy = false;
  mock.timers.tick(3_000);
  assert.equal(bundler.stops, 2);
});

test("a Vite without esbuild beside it is left alone", async (context) => {
  const { root, vitePath } = await game({ esbuild: false });
  context.after(() => rm(root, { recursive: true, force: true }));
  assert.doesNotThrow(() => releaseIdleBundler(vitePath));
});
