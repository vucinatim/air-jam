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

const replayClipResultSchema = z.union([
  z.object({ artifact: clipArtifactSchema }).strict(),
  z.object({ error: z.string() }).strict(),
]);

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
  const deadline = AbortSignal.timeout(60_000);
  const helper = resolveDevtoolsHelperScript("render-replay-clip.ts");
  const child = await spawnScopedProcess(
    [...resolveDevtoolsHelperArgs(helper), JSON.stringify(request)],
    { cwd: projectDir, startupSignal: deadline },
  );
  child.stdout?.resume();
  child.stderr?.resume();
  let cancel = () => {};
  try {
    return await new Promise<z.infer<typeof clipArtifactSchema>>(
      (resolve, reject) => {
        cancel = () =>
          reject(
            new Error("The replay did not finish in time to save its clip."),
          );
        child.once("exit", () =>
          reject(
            new Error("The replay browser exited before delivering a clip."),
          ),
        );
        child.once("error", reject);
        child.on("message", (value: unknown) => {
          const result = replayClipResultSchema.safeParse(value);
          if (!result.success) return;
          if ("error" in result.data) reject(new Error(result.data.error));
          else resolve(result.data.artifact);
        });
        deadline.addEventListener("abort", cancel, { once: true });
        if (deadline.aborted) cancel();
      },
    );
  } finally {
    deadline.removeEventListener("abort", cancel);
    await closeScopedProcess(child);
  }
}
