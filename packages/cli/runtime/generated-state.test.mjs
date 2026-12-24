import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertPublicFolderIsApart } from "./generated-state.mjs";

test("a public folder that overlaps Air Jam's state is refused, since Vite serves it whole", () => {
  const games = mkdtempSync(join(tmpdir(), "airjam-public-"));
  try {
    const root = join(games, "pong");
    const state = join(root, ".airjam");
    mkdirSync(join(state, "artifacts"), { recursive: true });
    symlinkSync(join(state, "artifacts"), join(root, "linked"), "junction");
    for (const publicDir of [
      games,
      root,
      state,
      join(state, "artifacts"),
      join(root, "linked"),
    ])
      assert.throws(
        () => assertPublicFolderIsApart(publicDir, root),
        /could download its test copies/,
      );
    for (const publicDir of ["", join(root, "public"), join(games, "shared")])
      assertPublicFolderIsApart(publicDir, root);
  } finally {
    rmSync(games, { recursive: true, force: true });
  }
});
