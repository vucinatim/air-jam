import { airJamInputLogSchema } from "@air-jam/sdk/core";
import {
  AIR_JAM_REPLAY_QUERY,
  CLIP_FRAME_INTERVAL_MS,
  CLIP_MAX_BYTES,
  CLIP_MAX_DURATION_MS,
  CLIP_RECORDING_LIFETIME_MS,
  clipArtifactSchema,
  clipFrameSchema,
  clipImageBytes,
  hostObservationSchema,
  replayMessageSchema,
  replayRequestMessageSchema,
} from "@air-jam/sdk/runtime-control";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { startBuiltGameRuntime } from "../built-game-runtime.js";
import {
  installHarnessRuntimeTopology,
  launchScopedHarnessBrowser,
} from "../harness/visual/browser.js";
import { DEFAULT_HOST_VIEWPORT } from "../harness/visual/session.js";

const input = z
  .object({
    manifestPath: z.string(),
    directory: z.string(),
    clipId: z.uuid(),
    startedAt: z.iso.datetime(),
    firstTick: z.number().int().nonnegative(),
    lastTick: z.number().int().nonnegative(),
    inputLogHash: z.hash("sha256"),
    observationHash: z.hash("sha256"),
  })
  .parse(JSON.parse(process.argv[2] ?? "null"));

async function render() {
  const readEvidence = async (name: string, hash: string) => {
    const source = await readFile(path.join(input.directory, name), "utf8");
    if (createHash("sha256").update(source).digest("hex") !== hash)
      throw new Error(
        "The test evidence changed before the clip could be rendered.",
      );
    return JSON.parse(source);
  };
  const log = airJamInputLogSchema.parse(
    await readEvidence("input-log.json", input.inputLogHash),
  );
  const final = hostObservationSchema.parse(
    await readEvidence("final-observation.json", input.observationHash),
  );
  if (final.ticks.after !== log.ticks)
    throw new Error(
      "The replay log and final observation have different ending ticks.",
    );
  const firstTick = Math.max(input.firstTick, log.start?.tick ?? 0);
  const lastTick = Math.min(input.lastTick, log.ticks);
  if (lastTick < firstTick)
    throw new Error("The replay log does not cover play.");
  const runtime = await startBuiltGameRuntime(input.manifestPath);
  try {
    const browser = await launchScopedHarnessBrowser();
    try {
      const context = await browser.browser.newContext({
        viewport: DEFAULT_HOST_VIEWPORT,
      });
      const origin = runtime.urls.appOrigin;
      await installHarnessRuntimeTopology(context, {
        ...runtime.topology,
        embedded: true,
        embedParentOrigin: origin,
      });
      const parent = `${origin}/.airjam/replay-clip`;
      await context.route(parent, (route) =>
        route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
      );
      const page = await context.newPage();
      await page.goto(parent);
      const url = new URL(runtime.urls.hostUrl);
      url.searchParams.set(AIR_JAM_REPLAY_QUERY, "1");
      await page.evaluate(
        (source) =>
          new Promise<void>((resolve) => {
            const frame = document.createElement("iframe");
            frame.style.cssText =
              "border:0;width:100vw;height:100vh;display:block";
            document.body.style.margin = "0";
            const listener = new AbortController();
            window.addEventListener(
              "message",
              (event) => {
                if (
                  event.source !== frame.contentWindow ||
                  event.origin !== location.origin ||
                  event.data?.type !== "AIRJAM_REPLAY_READY"
                )
                  return;
                listener.abort();
                resolve();
              },
              { signal: listener.signal },
            );
            frame.src = source;
            document.body.append(frame);
          }),
        url.href,
      );
      type Request = z.input<typeof replayRequestMessageSchema>["request"];
      const request = async (payload: Request) => {
        const message = replayRequestMessageSchema.parse({
          type: "AIRJAM_REPLAY",
          requestId: randomUUID(),
          request: payload,
        });
        const value = await page.evaluate(
          (data) =>
            new Promise<unknown>((resolve) => {
              const child = document.querySelector("iframe")?.contentWindow;
              if (!child) throw new Error("The replay frame did not mount.");
              const listener = new AbortController();
              window.addEventListener(
                "message",
                (event) => {
                  if (
                    event.source !== child ||
                    event.origin !== location.origin ||
                    event.data?.requestId !== data.requestId
                  )
                    return;
                  listener.abort();
                  resolve(event.data);
                },
                { signal: listener.signal },
              );
              child.postMessage(data, location.origin);
            }),
          message,
        );
        const parsed = replayMessageSchema.parse(value);
        if (parsed.type !== "AIRJAM_REPLAY_RESULT")
          throw new Error("Unexpected replay response.");
        if (!parsed.result.ok) throw new Error(parsed.result.error);
        return parsed.result.response;
      };
      await request({
        operation: "open",
        log,
        observe: { scope: final.scope, controllerId: final.controllerId },
      });
      const durationMs = Math.min(
        CLIP_RECORDING_LIFETIME_MS,
        (lastTick - firstTick) * log.stepMs,
      );
      const base = lastTick - durationMs / log.stepMs;
      const retainedIntervals =
        Math.ceil(CLIP_MAX_DURATION_MS / CLIP_FRAME_INTERVAL_MS) - 1;
      const sampleTicks = new Set<number>();
      for (let interval = retainedIntervals; interval >= 0; interval--) {
        const tick =
          lastTick -
          Math.round((interval * CLIP_FRAME_INTERVAL_MS) / log.stepMs);
        if (tick >= firstTick) sampleTicks.add(tick);
      }
      const frames: z.infer<typeof clipFrameSchema>[] = [];
      let bytes = 0;
      let index = 0;
      let droppedFrames = 0;
      let skippedFrames = 0;
      const firstSample = sampleTicks.values().next().value;
      for (const tick of sampleTicks) {
        await request({ operation: "advance", by: { toTick: tick } });
        if (tick === firstSample || tick === lastTick)
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                ),
              ),
          );
        const { observation } = await request({
          operation: "read",
          includeImage: true,
        });
        const visual = observation.visual;
        const frame =
          visual.status === "captured" &&
          clipFrameSchema.safeParse({
            index,
            atMs:
              tick === lastTick
                ? durationMs
                : Math.max(0, (tick - base) * log.stepMs),
            width: visual.image.width,
            height: visual.image.height,
            mimeType: visual.image.mimeType,
            data: visual.image.data,
          });
        if (!frame || !frame.success) {
          skippedFrames++;
          continue;
        }
        frames.push(frame.data);
        index++;
        bytes += clipImageBytes(frame.data.data);
        while (bytes > CLIP_MAX_BYTES) {
          const oldest = frames.shift();
          if (!oldest)
            throw new Error("Replay frame accounting lost a captured picture.");
          bytes -= clipImageBytes(oldest.data);
          droppedFrames++;
        }
        process.send?.({ capturedTick: tick });
      }
      const replayed = await request({
        operation: "advance",
        by: { toTick: log.ticks },
      });
      if (
        replayed.tick !== final.ticks.after ||
        !isDeepStrictEqual(replayed.observation.snapshot, final.snapshot) ||
        !isDeepStrictEqual(replayed.observation.runtime, final.runtime)
      )
        throw new Error("The replay did not reproduce the test's final state.");
      if (!frames.length)
        throw new Error("The replay did not produce any pictures.");
      return clipArtifactSchema.parse({
        version: 1,
        identity: final.identity,
        clipId: input.clipId,
        startedAt: input.startedAt,
        frameIntervalMs: CLIP_FRAME_INTERVAL_MS,
        durationMs,
        droppedFrames,
        skippedFrames,
        frames,
      });
    } finally {
      await browser.close();
    }
  } finally {
    await runtime.close();
  }
}

try {
  process.send?.({ artifact: await render() });
} catch (error) {
  process.send?.({
    error: error instanceof Error ? error.message : String(error),
  });
}
