import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { isReady, servesGame, type LiveGame } from "../src/live-dev.js";

it("calls an answer that never ends ready, and never this project's game", async () => {
  const id = randomUUID();
  const server = createServer((_request, response) => {
    response.write(id);
    const timer = setInterval(() => response.write("."), 10);
    response.on("close", () => clearInterval(timer));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    expect(await isReady(url)).toBe(true);
    expect(await servesGame({ id } as LiveGame, url)).toBe(false);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
