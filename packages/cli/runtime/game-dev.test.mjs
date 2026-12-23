import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { requireAirJamServer, validateGameDevMode } from "./game-dev.mjs";
import { receiveRemoteRoomErrors } from "./remote-room-errors.mjs";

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

test("a page's own Air Jam errors reach the terminal as short plain lines, and nothing larger is read", async () => {
  const printed = [];
  const server = createServer((request, response) =>
    receiveRemoteRoomErrors(request, response, (line) => printed.push(line)),
  ).listen(0, "127.0.0.1");
  await once(server, "listening");
  const post = async (body) =>
    (
      await fetch(`http://127.0.0.1:${server.address().port}`, {
        method: "POST",
        body,
      })
    ).status;
  const refused = "[AirJam][AJ_HOST_BOOTSTRAP_FAILED] No room opened.";
  try {
    const entries = [
      { level: "error", message: `${refused}\u001b[2J\r\nroot# ` },
      { level: "error", message: "the game's own error" },
      { level: "warn", message: "[AirJam][AJ_INPUT_INVALID] careful" },
      { level: "error", message: refused + "x".repeat(5_000) },
    ];
    assert.equal(await post(JSON.stringify({ entries })), 200);
    assert.equal(printed[0], `${refused} root# `);
    assert.deepEqual(
      printed.map(({ length }) => length <= 1_000),
      [true, true],
    );
    assert.equal(await post("not json"), 400);
    assert.equal(await post(" ".repeat(600 * 1024)), 413);
    assert.equal(printed.length, 2);
  } finally {
    server.close();
  }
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
