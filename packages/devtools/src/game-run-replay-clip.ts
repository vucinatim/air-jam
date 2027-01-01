import { clipArtifactSchema } from "@air-jam/sdk/runtime-control";
import { z } from "zod";
import {
  resolveDevtoolsHelperArgs,
  resolveDevtoolsHelperScript,
} from "./helper-scripts.js";
import {
  closeScopedProcess,
  spawnScopedProcess,
} from "./managed-process-scope.js";

const replayClipMessageSchema = z.union([
  z.object({ artifact: clipArtifactSchema }).strict(),
  z.object({ error: z.string() }).strict(),
  z.object({ capturedTick: z.number().int().nonnegative() }).strict(),
]);
const initialReplayBudgetMs = 60_000;
const maximumReplayBudgetMs = 120_000;
const replayProgressGraceMs = 10_000;

export async function renderGameRunReplayClip(input: {
  projectDir: string;
  manifestPath: string;
  directory: string;
  clipId: string;
  startedAt: string;
  firstTick: number;
  lastTick: number;
  inputLogHash: string;
  observationHash: string;
}) {
  const { projectDir, ...request } = input;
  const helper = resolveDevtoolsHelperScript("render-replay-clip.ts");
  const deadline = new AbortController();
  const startedAt = performance.now();
  const latestExpiration = startedAt + maximumReplayBudgetMs;
  let expiresAt = startedAt + initialReplayBudgetMs;
  let lastCapturedTick: number | undefined;
  const expire = () => {
    const message =
      lastCapturedTick === undefined
        ? "The replay ran out of time before producing its first picture."
        : expiresAt === latestExpiration
          ? "The replay reached its time limit before saving the clip."
          : `The replay stopped producing pictures after simulation tick ${lastCapturedTick}.`;
    deadline.abort(new Error(message));
  };
  let timer = setTimeout(expire, initialReplayBudgetMs);
  let scopedChild: Awaited<ReturnType<typeof spawnScopedProcess>> | undefined;
  try {
    const child = await spawnScopedProcess(
      [...resolveDevtoolsHelperArgs(helper), JSON.stringify(request)],
      { cwd: projectDir, startupSignal: deadline.signal },
    );
    scopedChild = child;
    child.stdout?.resume();
    child.stderr?.resume();
    return await new Promise<z.infer<typeof clipArtifactSchema>>(
      (resolve, reject) => {
        const cancel = () => reject(deadline.signal.reason);
        deadline.signal.addEventListener("abort", cancel, { once: true });
        if (deadline.signal.aborted) cancel();
        child.once("exit", () =>
          reject(
            new Error("The replay browser exited before delivering a clip."),
          ),
        );
        child.once("error", reject);
        child.on("message", (value: unknown) => {
          const message = replayClipMessageSchema.safeParse(value);
          if (!message.success || deadline.signal.aborted) return;
          const now = performance.now();
          if (now >= expiresAt) return expire();
          if ("error" in message.data)
            return reject(new Error(message.data.error));
          if ("artifact" in message.data) return resolve(message.data.artifact);
          const { capturedTick } = message.data;
          if (
            capturedTick < request.firstTick ||
            capturedTick > request.lastTick ||
            (lastCapturedTick !== undefined && capturedTick <= lastCapturedTick)
          )
            return;
          lastCapturedTick = capturedTick;
          const extendedExpiration = Math.min(
            latestExpiration,
            now + replayProgressGraceMs,
          );
          if (extendedExpiration <= expiresAt) return;
          expiresAt = extendedExpiration;
          clearTimeout(timer);
          timer = setTimeout(expire, expiresAt - now);
        });
      },
    );
  } finally {
    clearTimeout(timer);
    if (scopedChild) await closeScopedProcess(scopedChild);
  }
}
