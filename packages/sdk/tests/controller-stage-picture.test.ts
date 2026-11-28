// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { captureControllerStagePicture } from "../src/runtime/controller-capture";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  const stage = document.createElement("canvas");
  stage.setAttribute("data-airjam-stage-capture", "");
  Object.assign(stage, {
    requestPaint: () => stage.dispatchEvent(new Event("paint")),
  });
  document.body.append(stage);
  const bitmap = { width: 100, height: 200, close: vi.fn() };
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(bitmap));
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  return { bitmap, drawImage };
}

it("encodes the controller's bitmap as JPEG in its document and closes it", async () => {
  const pageFixture = fixture();
  const image = new Blob(["jpeg"], { type: "image/jpeg" });
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, "toBlob")
    .mockImplementation((callback) => callback(image));
  expect(
    await captureControllerStagePicture(new AbortController().signal),
  ).toEqual({ image, width: 100, height: 200 });
  expect(pageFixture.drawImage).toHaveBeenCalledWith(pageFixture.bitmap, 0, 0);
  expect(encode).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", 0.8);
  expect(pageFixture.bitmap.close).toHaveBeenCalledOnce();
});

it("preserves an unsupported surface's reason and detail", async () => {
  await expect(
    captureControllerStagePicture(new AbortController().signal),
  ).rejects.toMatchObject({
    reason: "unsupported",
    message: expect.stringContaining("HTML-in-Canvas"),
  });
});

it.each(["failure", "abort"])(
  "closes the bitmap on encoding %s",
  async (mode) => {
    const pageFixture = fixture();
    const controller = new AbortController();
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
      (callback) => {
        if (mode === "abort") controller.abort(new Error("Cancelled"));
        callback(
          mode === "abort" ? new Blob([], { type: "image/jpeg" }) : null,
        );
      },
    );
    await expect(
      captureControllerStagePicture(controller.signal),
    ).rejects.toThrow(mode === "abort" ? "Cancelled" : "could not be encoded");
    expect(pageFixture.bitmap.close).toHaveBeenCalledOnce();
  },
);
