import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  stagePictureRequestSchema,
  stagePictureResultSchema,
} from "../src/runtime/contracts/stage-picture";
import {
  publishEmbeddedStagePicture,
  requestStagePicture,
  StagePictureUnavailableError,
} from "../src/runtime/stage-picture-bridge";

const parentOrigin = "https://arcade.example";
const gameOrigin = "https://game.example";
const topology = { embedded: true, embedParentOrigin: parentOrigin };
const picture = {
  image: new Blob(["jpeg"], { type: "image/jpeg" }),
  width: 100,
  height: 200,
};
const cleanups: (() => void)[] = [];

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanups.splice(0).forEach((close) => close());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function fixture() {
  const events = new EventTarget();
  const dispatch = (source: unknown, origin: string, data: unknown) =>
    events.dispatchEvent(
      Object.assign(new Event("message"), { source, origin, data }),
    );
  const parent = { postMessage: vi.fn() };
  const target = { postMessage: vi.fn() };
  const page = Object.assign(events, { parent });
  vi.stubGlobal("window", page);
  const add = vi.spyOn(page, "addEventListener");
  const remove = vi.spyOn(page, "removeEventListener");
  const send = (
    requestId = "picture",
    source: unknown = parent,
    origin = parentOrigin,
  ) => dispatch(source, origin, { type: "AIRJAM_STAGE_PICTURE", requestId });
  const response = (
    requestId: string,
    source: unknown = target,
    origin = gameOrigin,
    result: unknown = { status: "captured", ...picture },
  ) =>
    dispatch(source, origin, {
      type: "AIRJAM_STAGE_PICTURE_RESULT",
      requestId,
      result,
    });
  return { page, parent, target, add, remove, send, response, dispatch };
}

it("round trips a structured-cloned JPEG Blob through the configured embed parent", async () => {
  const pageFixture = fixture();
  const capture = vi.fn().mockResolvedValue(picture);
  cleanups.push(publishEmbeddedStagePicture(topology, capture));
  pageFixture.target.postMessage.mockImplementation((request, origin) => {
    expect(origin).toBe(gameOrigin);
    pageFixture.dispatch(
      pageFixture.parent,
      parentOrigin,
      structuredClone(request),
    );
  });
  pageFixture.parent.postMessage.mockImplementation((result, origin) => {
    expect(origin).toBe(parentOrigin);
    pageFixture.dispatch(
      pageFixture.target,
      gameOrigin,
      structuredClone(result),
    );
  });
  const result = await requestStagePicture(
    pageFixture.target as unknown as Window,
    gameOrigin,
  );
  expect(result).toEqual({ status: "captured", ...picture });
  if (result.status !== "captured") throw new Error("Expected a picture");
  expect(await result.image.text()).toBe("jpeg");
  expect(capture).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
  expect(pageFixture.remove).toHaveBeenCalledWith(
    "message",
    pageFixture.add.mock.calls[1][1],
  );
});

it("filters parent results by source, origin, request id and schema", async () => {
  const pageFixture = fixture();
  const result = requestStagePicture(
    pageFixture.target as unknown as Window,
    gameOrigin,
    { timeoutMs: 20 },
  );
  const { requestId } = pageFixture.target.postMessage.mock.calls[0][0];
  pageFixture.response(requestId, {});
  pageFixture.response(requestId, pageFixture.target, "https://other.example");
  pageFixture.response("other");
  pageFixture.response(requestId, pageFixture.target, gameOrigin, {
    status: "captured",
    ...picture,
    image: new Blob([], { type: "image/png" }),
  });
  await vi.advanceTimersByTimeAsync(20);
  expect(await result).toEqual({ status: "unavailable", reason: "timeout" });
  expect(pageFixture.remove).toHaveBeenCalledWith(
    "message",
    pageFixture.add.mock.calls[0][1],
  );
});

it("aborts a parent request and removes its listener and deadline", async () => {
  const pageFixture = fixture();
  const controller = new AbortController();
  const result = requestStagePicture(
    pageFixture.target as unknown as Window,
    gameOrigin,
    { signal: controller.signal },
  );
  const rejected = expect(result).rejects.toThrow("Cancelled");
  controller.abort(new Error("Cancelled"));
  await rejected;
  expect(pageFixture.remove).toHaveBeenCalledWith(
    "message",
    pageFixture.add.mock.calls[0][1],
  );
  expect(vi.getTimerCount()).toBe(0);
  await expect(
    requestStagePicture(pageFixture.target as unknown as Window, gameOrigin, {
      signal: controller.signal,
    }),
  ).rejects.toThrow("Cancelled");
  expect(pageFixture.target.postMessage).toHaveBeenCalledOnce();
});

it("accepts only the configured parent and returns busy without starting another capture", async () => {
  const pageFixture = fixture();
  let finish!: (picture: null) => void;
  const capture = vi.fn(
    () =>
      new Promise<null>((resolve) => {
        finish = resolve;
      }),
  );
  cleanups.push(publishEmbeddedStagePicture(topology, capture));
  pageFixture.send("wrong-source", {});
  pageFixture.send("wrong-origin", pageFixture.parent, "https://other.example");
  pageFixture.dispatch(pageFixture.parent, parentOrigin, {
    type: "AIRJAM_STAGE_PICTURE",
    requestId: "invalid",
    extra: true,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(capture).not.toHaveBeenCalled();
  pageFixture.send("first");
  pageFixture.send("second");
  expect(pageFixture.parent.postMessage).toHaveBeenCalledExactlyOnceWith(
    {
      type: "AIRJAM_STAGE_PICTURE_RESULT",
      requestId: "second",
      result: { status: "unavailable", reason: "busy" },
    },
    parentOrigin,
  );
  await vi.advanceTimersByTimeAsync(0);
  finish(null);
  await vi.advanceTimersByTimeAsync(0);
  expect(capture).toHaveBeenCalledOnce();
  expect(pageFixture.parent.postMessage).toHaveBeenLastCalledWith(
    {
      type: "AIRJAM_STAGE_PICTURE_RESULT",
      requestId: "first",
      result: { status: "unavailable", reason: "surface-unavailable" },
    },
    parentOrigin,
  );
});

it.each([
  {
    error: new Error("x".repeat(1100)),
    reason: "surface-unavailable",
    detail: "x".repeat(1024),
  },
  {
    error: new StagePictureUnavailableError("unsupported", "No native stage"),
    reason: "unsupported",
    detail: "No native stage",
  },
])(
  "preserves capture failures as $reason with bounded detail",
  async ({ error, reason, detail }) => {
    const pageFixture = fixture();
    cleanups.push(
      publishEmbeddedStagePicture(topology, vi.fn().mockRejectedValue(error)),
    );
    pageFixture.send();
    await vi.advanceTimersByTimeAsync(0);
    expect(pageFixture.parent.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        result: { status: "unavailable", reason, detail },
      }),
      parentOrigin,
    );
  },
);

it("aborts at the document deadline, stays busy until capture settles and never answers twice", async () => {
  const pageFixture = fixture();
  let finish!: (value: typeof picture) => void;
  let signal!: AbortSignal;
  cleanups.push(
    publishEmbeddedStagePicture(topology, (captureSignal) => {
      signal = captureSignal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    }),
  );
  pageFixture.send();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(signal.aborted).toBe(true);
  expect(pageFixture.parent.postMessage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      result: { status: "unavailable", reason: "timeout" },
    }),
    parentOrigin,
  );
  pageFixture.send("second");
  expect(pageFixture.parent.postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      result: { status: "unavailable", reason: "busy" },
    }),
    parentOrigin,
  );
  finish(picture);
  await vi.advanceTimersByTimeAsync(0);
  expect(pageFixture.parent.postMessage).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("cleans up pending document capture and does not publish after unmount", async () => {
  const pageFixture = fixture();
  let finish!: (picture: null) => void;
  let signal!: AbortSignal;
  const close = publishEmbeddedStagePicture(topology, (captureSignal) => {
    signal = captureSignal;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  pageFixture.send();
  await vi.advanceTimersByTimeAsync(0);
  close();
  expect(signal.aborted).toBe(true);
  finish(null);
  await vi.advanceTimersByTimeAsync(0);
  pageFixture.send();
  expect(pageFixture.parent.postMessage).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  expect(pageFixture.remove).toHaveBeenCalledWith(
    "message",
    pageFixture.add.mock.calls[0][1],
  );
});

it("does not listen outside an embedded document", () => {
  const pageFixture = fixture();
  publishEmbeddedStagePicture(
    { embedded: false, embedParentOrigin: parentOrigin },
    vi.fn(),
  )();
  expect(pageFixture.add).not.toHaveBeenCalled();
});

it("validates request ids and positive image dimensions", () => {
  for (const requestId of ["", "x".repeat(129)]) {
    expect(
      stagePictureRequestSchema.safeParse({
        type: "AIRJAM_STAGE_PICTURE",
        requestId,
      }).success,
    ).toBe(false);
  }
  expect(
    stagePictureResultSchema.safeParse({
      type: "AIRJAM_STAGE_PICTURE_RESULT",
      requestId: "id",
      result: { status: "captured", ...picture, width: 0 },
    }).success,
  ).toBe(false);
});
