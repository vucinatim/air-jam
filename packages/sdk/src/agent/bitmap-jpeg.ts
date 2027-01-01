// Chromium can defer a busy document's canvas JPEG callback while a worker can encode immediately.
const jpegEncoderSource = `onmessage = async ({ data: { bitmap, quality } }) => {
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close();
    postMessage(await canvas.convertToBlob({ type: "image/jpeg", quality }));
  } catch (error) {
    postMessage(String(error));
  }
};`;

export class BitmapJpegWorkerUnavailable extends Error {}

const workerUnavailableMessage =
  "The JPEG worker could not start (the page policy may forbid blob workers).";

/** Encodes a snapshot without waiting for the game document to become idle. */
export async function encodeBitmapJpeg(
  bitmap: ImageBitmap,
  quality: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const source = URL.createObjectURL(
    new Blob([jpegEncoderSource], { type: "text/javascript" }),
  );
  try {
    let worker: Worker;
    try {
      worker = new Worker(source);
    } catch (error) {
      throw new BitmapJpegWorkerUnavailable(workerUnavailableMessage, {
        cause: error,
      });
    }
    let aborted: (() => void) | undefined;
    try {
      return await new Promise<Blob>((resolve, reject) => {
        aborted = () => reject(signal?.reason);
        signal?.addEventListener("abort", aborted, { once: true });
        worker.onmessage = ({ data }: MessageEvent<Blob | string>) => {
          if (data instanceof Blob) resolve(data);
          else
            reject(
              new Error(`The picture could not be encoded as JPEG (${data}).`),
            );
        };
        worker.onerror = (event) =>
          reject(
            new BitmapJpegWorkerUnavailable(
              `${workerUnavailableMessage} ${event.message}`,
            ),
          );
        worker.postMessage({ bitmap, quality }, [bitmap]);
      });
    } finally {
      worker.terminate();
      if (aborted) signal?.removeEventListener("abort", aborted);
    }
  } finally {
    URL.revokeObjectURL(source);
  }
}
