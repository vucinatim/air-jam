// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { captureStagePicture } from "../src/runtime/stage-document-capture";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

class FakeWorker {
  static reply: (worker: FakeWorker) => void = () => {};
  static created: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  posted: unknown[] = [];
  terminate = vi.fn();
  constructor() {
    FakeWorker.created.push(this);
  }
  postMessage(...message: unknown[]) {
    this.posted = message;
    queueMicrotask(() => FakeWorker.reply(this));
  }
}

function fixture(reply: (worker: FakeWorker) => void) {
  const stage = document.createElement("canvas");
  stage.setAttribute("data-airjam-stage-capture", "");
  Object.assign(stage, {
    requestPaint: () => stage.dispatchEvent(new Event("paint")),
  });
  document.body.append(stage);
  const bitmap = { width: 100, height: 200, close: vi.fn() };
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(bitmap));
  FakeWorker.reply = reply;
  FakeWorker.created = [];
  vi.stubGlobal("Worker", FakeWorker);
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: () => "blob:encoder",
      revokeObjectURL: revoke,
    }),
  );
  return { bitmap, workers: FakeWorker.created, revoke };
}

it("encodes the stage bitmap as JPEG in a worker and cleans up", async () => {
  const image = new Blob(["jpeg"], { type: "image/jpeg" });
  const pageFixture = fixture((worker) => worker.onmessage?.({ data: image }));
  expect(await captureStagePicture(new AbortController().signal)).toEqual({
    image,
    width: 100,
    height: 200,
  });
  const [worker] = pageFixture.workers;
  expect(worker.posted).toEqual([
    { bitmap: pageFixture.bitmap, quality: 0.8 },
    [pageFixture.bitmap],
  ]);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(pageFixture.revoke).toHaveBeenCalledWith("blob:encoder");
  expect(pageFixture.bitmap.close).toHaveBeenCalledOnce();
});

it("preserves an unsupported surface's reason and detail", async () => {
  await expect(
    captureStagePicture(new AbortController().signal),
  ).rejects.toMatchObject({
    reason: "unsupported",
    message: expect.stringContaining("HTML-in-Canvas"),
  });
});

it.each([
  ["an encoding failure", /could not be encoded.*EncodingError/],
  ["a refused worker", /could not start.*may forbid blob workers.*worker-src/],
  ["an abort", "Cancelled"],
] as const)("rejects and cleans up on %s", async (mode, message) => {
  const controller = new AbortController();
  const pageFixture = fixture((worker) => {
    if (mode === "an encoding failure")
      worker.onmessage?.({ data: "EncodingError" });
    else if (mode === "a refused worker")
      worker.onerror?.({ message: "worker-src" });
    else controller.abort(new Error("Cancelled"));
  });
  await expect(captureStagePicture(controller.signal)).rejects.toThrow(message);
  expect(pageFixture.workers[0].terminate).toHaveBeenCalledOnce();
  expect(pageFixture.bitmap.close).toHaveBeenCalledOnce();
});
