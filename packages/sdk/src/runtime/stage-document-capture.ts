import type { ControllerFrameCapture } from "./contracts/controller-agent";
import { StagePictureUnavailableError } from "./stage-picture-bridge";

import {
  stageCaptureCanvasSelector,
  type StageCaptureCanvas,
} from "./stage-capture";

/** Native capture of this document's HTML-in-Canvas stage, for embedded pictures and agent press results. */
export async function captureStageDocument(
  signal: AbortSignal,
): Promise<ControllerFrameCapture> {
  const canvas = document.querySelector<StageCaptureCanvas>(
    stageCaptureCanvasSelector,
  );
  if (!canvas)
    return {
      status: "unavailable",
      reason: "unsupported",
      detail:
        "No stage to picture: this browser lacks HTML-in-Canvas or the page did not opt in.",
    };
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      canvas.removeEventListener("paint", painted);
      signal.removeEventListener("abort", aborted);
    };
    const painted = () => {
      cleanup();
      resolve();
    };
    const aborted = () => {
      cleanup();
      reject(signal.reason);
    };
    signal.throwIfAborted();
    canvas.addEventListener("paint", painted, { once: true });
    signal.addEventListener("abort", aborted, { once: true });
    canvas.requestPaint();
  });
  const scale = Math.min(1, 1280 / Math.max(canvas.width, canvas.height));
  const bitmap = await createImageBitmap(canvas, {
    resizeWidth: Math.max(1, Math.round(canvas.width * scale)),
    resizeHeight: Math.max(1, Math.round(canvas.height * scale)),
  });
  if (signal.aborted) {
    bitmap.close();
    signal.throwIfAborted();
  }
  return { status: "captured", bitmap };
}

// A game that keeps its main thread busy makes the document defer canvas encoding by about a second;
// a worker encodes in tens of milliseconds regardless.
const jpegEncoderSource = `onmessage = async ({ data: bitmap }) => {
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close();
    postMessage(await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 }));
  } catch (error) {
    postMessage(String(error));
  }
};`;

function encodeJpeg(bitmap: ImageBitmap, signal: AbortSignal) {
  const source = URL.createObjectURL(
    new Blob([jpegEncoderSource], { type: "text/javascript" }),
  );
  const worker = new Worker(source);
  return new Promise<Blob>((resolve, reject) => {
    const finish = () => {
      worker.terminate();
      URL.revokeObjectURL(source);
      signal.removeEventListener("abort", aborted);
    };
    const aborted = () => {
      finish();
      reject(signal.reason);
    };
    worker.onmessage = ({ data }: MessageEvent<Blob | string>) => {
      finish();
      if (data instanceof Blob) resolve(data);
      else reject(new Error(`The stage picture could not be encoded: ${data}`));
    };
    worker.onerror = (event) => {
      finish();
      reject(
        new Error(
          `The stage picture encoder could not start (a page policy may forbid blob workers): ${event.message}`,
        ),
      );
    };
    signal.addEventListener("abort", aborted, { once: true });
    worker.postMessage(bitmap, [bitmap]);
  });
}

/** Picture-only requests encode beside this document; press still transfers its bitmap. */
export async function captureStagePicture(signal: AbortSignal) {
  const capture = await captureStageDocument(signal);
  if (capture.status === "unavailable")
    throw new StagePictureUnavailableError(capture.reason, capture.detail);
  const { bitmap } = capture;
  const { width, height } = bitmap;
  try {
    signal.throwIfAborted();
    const image = await encodeJpeg(bitmap, signal);
    signal.throwIfAborted();
    return { image, width, height };
  } finally {
    bitmap.close();
  }
}
