import type { ControllerFrameCapture } from "./contracts/controller-agent";
import { StagePictureUnavailableError } from "./stage-picture-bridge";

import {
  stageCaptureCanvasSelector,
  type StageCaptureCanvas,
} from "./stage-capture";

/** Shared native capture for embedded pictures and agent press results. */
export async function captureControllerDocument(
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
        "Controller picture unavailable. Enable stage capture in a browser that supports HTML-in-Canvas.",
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

/** Picture-only requests encode in this document; press still transfers its bitmap. */
export async function captureControllerStagePicture(signal: AbortSignal) {
  const capture = await captureControllerDocument(signal);
  if (capture.status === "unavailable")
    throw new StagePictureUnavailableError(capture.reason, capture.detail);
  const { bitmap } = capture;
  try {
    signal.throwIfAborted();
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context)
      throw new Error("The controller picture could not be encoded.");
    context.drawImage(bitmap, 0, 0);
    const image = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else
            reject(new Error("The controller picture could not be encoded."));
        },
        "image/jpeg",
        0.8,
      );
    });
    signal.throwIfAborted();
    return { image, width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}
