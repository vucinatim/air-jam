import crossSpawn from "cross-spawn";
import { createInterface } from "node:readline";
import { z } from "zod";
import { dependencyInstallObservationSchema } from "./dependency-install-contract.js";
import { resolvePnpmExecutable } from "./package-manager.js";

const eventSchema = z.object({
  name: z.string().optional(),
  packageId: z.string().optional(),
  status: z.string().optional(),
  stage: z.string().optional(),
  method: z.string().optional(),
  added: z.number().int().optional(),
  level: z.string().optional(),
  script: z.string().optional(),
});

/**
 * Runs inside pnpm and reports the bytes it receives: pnpm itself says nothing
 * while an ordinary package downloads, which on a slow line takes minutes.
 */
const RECEIVED_BYTES_REPORTER = `--import=data:text/javascript,${encodeURIComponent(`
import channel from "node:diagnostics_channel";
import { isMainThread } from "node:worker_threads";
if (isMainThread) {
  // Install scripts inherit pnpm's environment, not this reporter.
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.split(" ").filter((option) => !option.startsWith("--import=data:text/javascript,")).join(" ");
  const sockets = new Set();
  channel.subscribe("net.client.socket", ({ socket }) => sockets.add(socket));
  let reported = 0;
  setInterval(() => {
    let received = 0;
    for (const socket of sockets) received += socket.bytesRead;
    if (received === reported) return;
    reported = received;
    process.stdout.write(JSON.stringify({ name: "airjam:received" }) + "\\n");
  }, 1000).unref();
}
`)}`;

/** Reports of work getting done; pnpm's retries and warnings are not movement. */
const movingEvents = new Set([
  "airjam:received",
  "pnpm:progress",
  "pnpm:fetching-progress",
  "pnpm:stage",
  "pnpm:stats",
  "pnpm:lifecycle",
]);

const STANDSTILL_LIMIT_MS = 120_000;

export interface DependencyInstallProgress {
  /** Packages the project needs, once pnpm has resolved them. */
  packages: number;
  /** Packages downloaded or already on this computer. */
  ready: number;
}

export class DependencyInstallObservation {
  private packages = new Map<string, Set<string>>();
  private started = performance.now();
  private stages: z.infer<typeof dependencyInstallObservationSchema>["stages"] =
    [];
  private added = 0;
  private importMethods = new Set<string>();
  private lifecycleScripts = 0;
  private errors = "";
  /** Records one line of pnpm's output; true when it shows the install moving forward. */
  accept(line: string): boolean {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      this.errors = (this.errors + "\n" + line).slice(-16_384);
      return false;
    }
    const parsed = eventSchema.safeParse(value);
    if (!parsed.success) return false;
    const event = parsed.data;
    if (
      event.method &&
      (event.name === "pnpm:package-import-method" ||
        (event.name === "pnpm:progress" && event.status === "imported"))
    )
      this.importMethods.add(event.method);
    // PNPM reports each script once as it starts, naming it, and again as it exits.
    if (event.name === "pnpm:lifecycle" && event.script)
      this.lifecycleScripts++;
    if (event.name === "pnpm:progress" && event.packageId && event.status) {
      const states = this.packages.get(event.packageId) ?? new Set<string>();
      states.add(event.status);
      this.packages.set(event.packageId, states);
    }
    if (
      event.name === "pnpm:stage" &&
      event.stage &&
      ["importing_started", "importing_done"].includes(event.stage)
    )
      this.stages.push({
        stage: event.stage,
        offsetMs: performance.now() - this.started,
      });
    if (
      event.name === "pnpm:stats" &&
      event.added !== undefined &&
      Number.isSafeInteger(event.added)
    )
      this.added = event.added;
    if (event.level === "error")
      this.errors = (this.errors + "\n" + line).slice(-16_384);
    return movingEvents.has(event.name ?? "");
  }
  progress(): DependencyInstallProgress {
    return {
      packages: this.packages.size,
      ready: this.count("found_in_store") + this.count("fetched"),
    };
  }
  private count(status: string) {
    return [...this.packages.values()].filter((states) => states.has(status))
      .length;
  }
  failure(exitCode: number | null, signal: NodeJS.Signals | null = null) {
    return new Error(
      `Dependency installation failed (exit=${exitCode}, signal=${signal}): ${JSON.stringify(this.finish())}${this.errors}`,
    );
  }
  finish() {
    return dependencyInstallObservationSchema.parse({
      durationMs: performance.now() - this.started,
      packageCount: this.packages.size,
      reused: this.count("found_in_store"),
      downloaded: this.count("fetched"),
      added: this.added,
      stages: this.stages,
      importMethods: [...this.importMethods].sort(),
      lifecycleScripts: this.lifecycleScripts,
    });
  }
  assertIndependentImports() {
    if (this.added > 0 && this.importMethods.size === 0)
      throw new Error(
        "Dependency installation did not report its import method.",
      );
    if (
      [...this.importMethods].some(
        (method) => method !== "copy" && method !== "clone",
      )
    )
      throw new Error(
        `Dependency installation requires independent copies; pnpm reported ${[...this.importMethods].join(", ")}.`,
      );
  }
}

/**
 * Workspace preparation, explicit upgrades and pinned tests share one installer.
 * It ends an install that stands still; callers wait for it instead of adding a limit of their own.
 * What a failed install leaves behind is the caller's: pnpm goes on from it, and only the caller
 * knows whether a tree that worked was there before.
 */
export async function installDependencies(
  directory: string,
  options: {
    signal?: AbortSignal;
    network?: "online" | "prefer-offline" | "offline";
    lockfile?: "frozen" | "update";
    scripts?: "run" | "ignore";
    packageImportMethod?: "copy" | "clone-or-copy";
    onProgress?: (progress: DependencyInstallProgress) => void;
  } = {},
) {
  options.signal?.throwIfAborted();
  const observation = new DependencyInstallObservation();
  const standstill = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, standstill.signal])
    : standstill.signal;
  const child = crossSpawn(
    resolvePnpmExecutable(),
    [
      "install",
      options.lockfile === "update"
        ? "--no-frozen-lockfile"
        : "--frozen-lockfile",
      "--reporter=ndjson",
      `--package-import-method=${options.packageImportMethod ?? "copy"}`,
      ...(options.scripts === "ignore" ? ["--ignore-scripts"] : []),
      ...(options.network && options.network !== "online"
        ? [`--${options.network}`]
        : []),
    ],
    {
      cwd: directory,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        NODE_OPTIONS: [process.env.NODE_OPTIONS, RECEIVED_BYTES_REPORTER]
          .filter(Boolean)
          .join(" "),
      },
      signal,
      killSignal: "SIGKILL",
    },
  );
  if (!child.stderr || !child.stdout)
    throw new Error("The dependency installer requires piped output.");
  const standstillTimer = setTimeout(
    () =>
      standstill.abort(
        new Error(
          `The install stood still for ${STANDSTILL_LIMIT_MS / 1000} seconds.`,
        ),
      ),
    STANDSTILL_LIMIT_MS,
  );
  const output = [child.stdout, child.stderr].map((input) =>
    createInterface({ input }),
  );
  const reading = Promise.all(
    output.map(async (reader) => {
      for await (const line of reader) {
        if (!observation.accept(line)) continue;
        standstillTimer.refresh();
        options.onProgress?.(observation.progress());
      }
    }),
  );
  const finished = new Promise<{
    exitCode: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (exitCode, signal) => resolve({ exitCode, signal }));
  });
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );
  try {
    const [{ exitCode, signal }] = await Promise.all([finished, reading]);
    if (exitCode !== 0) throw observation.failure(exitCode, signal);
    observation.assertIndependentImports();
    return observation.finish();
  } catch (error) {
    child.kill("SIGKILL");
    await closed;
    const failure = signal.aborted
      ? new Error(
          [
            standstill.signal.reason?.message,
            observation.failure(child.exitCode, child.signalCode).message,
          ]
            .filter(Boolean)
            .join(" "),
          { cause: error },
        )
      : error;
    throw failure;
  } finally {
    clearTimeout(standstillTimer);
    for (const reader of output) reader.close();
  }
}
