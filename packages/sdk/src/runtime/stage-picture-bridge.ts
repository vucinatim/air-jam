import { nanoid } from "nanoid";
import type { ResolvedAirJamRuntimeTopology } from "../runtime-topology";
import {
  stagePictureRequestSchema,
  stagePictureResultSchema,
  type StagePictureResult,
} from "./contracts/stage-picture";
import { embeddedRuntimeParent } from "./embedded-parent";

const STAGE_PICTURE_TIMEOUT_MS = 10_000;
type PictureResult = StagePictureResult["result"];

/** Capture adapters preserve a known unavailable reason through the picture bridge. */
export class StagePictureUnavailableError extends Error {
  constructor(
    readonly reason: Extract<
      PictureResult,
      { status: "unavailable" }
    >["reason"],
    detail?: string,
  ) {
    super(detail);
  }
}

export function requestStagePicture(
  target: Window,
  origin: string,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<PictureResult> {
  return new Promise((resolve, reject) => {
    const { signal, timeoutMs = 12_000 } = options;
    signal?.throwIfAborted();
    const requestId = nanoid();
    const cleanup = () => {
      window.removeEventListener("message", listener);
      signal?.removeEventListener("abort", aborted);
      clearTimeout(timer);
    };
    const listener = (event: MessageEvent<unknown>) => {
      if (event.source !== target || event.origin !== origin) return;
      const parsed = stagePictureResultSchema.safeParse(event.data);
      if (!parsed.success || parsed.data.requestId !== requestId) return;
      cleanup();
      resolve(parsed.data.result);
    };
    const aborted = () => {
      cleanup();
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve({ status: "unavailable", reason: "timeout" });
    }, timeoutMs);
    window.addEventListener("message", listener);
    signal?.addEventListener("abort", aborted, { once: true });
    try {
      target.postMessage({ type: "AIRJAM_STAGE_PICTURE", requestId }, origin);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export function publishEmbeddedStagePicture(
  topology: Pick<
    ResolvedAirJamRuntimeTopology,
    "embedded" | "embedParentOrigin"
  >,
  capture: (signal: AbortSignal) => Promise<{
    image: Blob;
    width: number;
    height: number;
  } | null>,
) {
  const parent = embeddedRuntimeParent(topology);
  if (!parent) return () => {};
  let closed = false;
  let active: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = (requestId: string, result: PictureResult) => {
    if (!closed)
      parent.window.postMessage(
        stagePictureResultSchema.parse({
          type: "AIRJAM_STAGE_PICTURE_RESULT",
          requestId,
          result,
        }),
        parent.origin,
      );
  };
  const listener = (event: MessageEvent<unknown>) => {
    if (event.source !== parent.window || event.origin !== parent.origin)
      return;
    const parsed = stagePictureRequestSchema.safeParse(event.data);
    if (!parsed.success) return;
    const { requestId } = parsed.data;
    if (active) {
      answer(requestId, { status: "unavailable", reason: "busy" });
      return;
    }
    const controller = new AbortController();
    active = controller;
    const work = Promise.resolve()
      .then(() => capture(controller.signal))
      .then(
        (picture): PictureResult =>
          picture
            ? { status: "captured", ...picture }
            : { status: "unavailable", reason: "surface-unavailable" },
        (error: unknown): PictureResult => ({
          status: "unavailable",
          reason:
            error instanceof StagePictureUnavailableError
              ? error.reason
              : "surface-unavailable",
          detail: (error instanceof Error
            ? error.message
            : String(error)
          ).slice(0, 1024),
        }),
      )
      .finally(() => {
        active = undefined;
      });
    void (async () => {
      try {
        const result = await Promise.race<PictureResult>([
          work,
          new Promise((resolve) => {
            timer = setTimeout(() => {
              controller.abort();
              resolve({ status: "unavailable", reason: "timeout" });
            }, STAGE_PICTURE_TIMEOUT_MS);
          }),
        ]);
        answer(requestId, result);
      } finally {
        clearTimeout(timer);
      }
    })();
  };
  window.addEventListener("message", listener);
  return () => {
    closed = true;
    clearTimeout(timer);
    active?.abort();
    window.removeEventListener("message", listener);
  };
}
