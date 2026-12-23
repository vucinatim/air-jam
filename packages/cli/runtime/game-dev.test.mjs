import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { requireAirJamServer, validateGameDevMode } from "./game-dev.mjs";
import { readAirJamErrors } from "./remote-room-errors.mjs";

test("the dev server reuses only an Air Jam server on its port", async () => {
  let health = { ok: true };
  const server = createServer((_request, response) =>
    response.end(JSON.stringify(health)),
  ).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  try {
    await assert.rejects(
      requireAirJamServer(port, { pid: 7, command: "other", ageSeconds: 1 }),
      /isn't an Air Jam server \(pid 7.*other\).*AIR_JAM_SERVER_PORT=/,
    );
    health = { ok: true, rooms: 0, seats: 0 };
    await requireAirJamServer(port, null);
  } finally {
    server.close();
  }
});

test("only Air Jam's own page errors reach the terminal", () => {
  const refused = "[AirJam][AJ_HOST_BOOTSTRAP_FAILED] No room opened.";
  const batch = {
    entries: [
      { level: "error", message: refused },
      { level: "error", message: "the game's own error" },
      { level: "warn", message: "[AirJam][AJ_INPUT_INVALID] careful" },
    ],
  };
  assert.deepEqual(readAirJamErrors(JSON.stringify(batch)), [refused]);
  assert.deepEqual(readAirJamErrors("not json"), []);
});

test("validateGameDevMode rejects preview-managed secure mode", () => {
  assert.throws(
    () =>
      validateGameDevMode({
        args: {
          secure: true,
          previewManaged: true,
          webOnly: false,
          serverOnly: false,
          allowExistingGame: false,
        },
      }),
    /Preview-managed mode does not support --secure/,
  );
});

test("validateGameDevMode keeps preview-managed local mode valid", () => {
  assert.doesNotThrow(() =>
    validateGameDevMode({
      args: {
        secure: false,
        previewManaged: true,
        webOnly: false,
        serverOnly: false,
        allowExistingGame: false,
      },
    }),
  );
});
