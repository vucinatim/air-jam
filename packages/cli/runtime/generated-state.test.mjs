import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";
import { assertPublicFolderIsApart } from "./generated-state.mjs";

test("a public folder that holds Air Jam's state is refused, since Vite serves it whole", () => {
  const root = resolve("/games/pong");
  for (const publicDir of [root, resolve("/games"), join(root, ".airjam")])
    assert.throws(
      () => assertPublicFolderIsApart(publicDir, root),
      /could download its test copies/,
    );
  for (const publicDir of ["", join(root, "public"), resolve("/games/shared")])
    assertPublicFolderIsApart(publicDir, root);
});
