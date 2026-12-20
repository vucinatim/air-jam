import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { releaseIdleBundler } from "./idle-bundler.mjs";

test("Vite's esbuild survives preparation and releases each idle service", async (testContext) => {
  const requireGame = createRequire(
    new URL("../../../games/air-capture/package.json", import.meta.url),
  );
  const vitePath = requireGame.resolve("vite");
  const esbuildPath = createRequire(vitePath).resolve("esbuild");
  const children = [];
  const spawn = childProcess.spawn;
  testContext.mock.method(childProcess, "spawn", (...arguments_) => {
    const child = spawn(...arguments_);
    children.push(child);
    return child;
  });
  const writeFile = fs.writeFile;
  let resumeWrite;
  testContext.mock.method(fs, "writeFile", (...arguments_) => {
    resumeWrite = () => writeFile(...arguments_);
  });
  testContext.mock.timers.enable({ apis: ["setTimeout"] });
  releaseIdleBundler(vitePath);
  const { default: bundler, transform } = await import(
    pathToFileURL(esbuildPath).href
  );
  testContext.after(() => bundler.stop());

  const first = transform(`/*${" ".repeat(1024 * 1024)}*/ let first = 1`, {
    minify: true,
  });
  const firstExit = once(children[0], "exit");
  assert.ok(resumeWrite);
  testContext.mock.timers.tick(6000);
  assert.equal(children[0].killed, false);
  resumeWrite();
  assert.equal((await first).code, "let first=1;\n");
  children[0].ref();
  testContext.mock.timers.tick(3000);
  assert.equal(children[0].killed, true);
  await firstExit;

  assert.equal(
    (await transform("let second = 2", { minify: true })).code,
    "let second=2;\n",
  );
  const secondExit = once(children[1], "exit");
  children[1].ref();
  testContext.mock.timers.tick(3000);
  assert.equal(children[1].killed, true);
  await secondExit;

  const buildContext = await bundler.context({
    stdin: { contents: "let third = 3" },
    write: false,
  });
  const thirdExit = once(children[2], "exit");
  testContext.mock.timers.tick(6000);
  assert.equal(children[2].killed, false);
  await buildContext.rebuild();
  await buildContext.dispose();
  children[2].ref();
  testContext.mock.timers.tick(3000);
  assert.equal(children[2].killed, true);
  await thirdExit;
});

test("a Vite without esbuild beside it is left alone", async (testContext) => {
  const root = await mkdtemp(join(tmpdir(), "airjam-idle-bundler-"));
  testContext.after(() => rm(root, { recursive: true, force: true }));
  assert.doesNotThrow(() => releaseIdleBundler(join(root, "vite.mjs")));
});
