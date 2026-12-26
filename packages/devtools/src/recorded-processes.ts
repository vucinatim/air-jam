import { spawnSync, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  processIdentity,
  processIdentitySchema,
  processScopeNamespace,
  processTable,
} from "./process-scope.js";

/** A process known by its number together with its start time. */
export const recordedProcessSchema = processIdentitySchema
  .extend({
    started: z.string().min(1).nullable(),
    boot: z.string().min(1).nullable(),
  })
  .strict();
export type RecordedProcess = z.infer<typeof recordedProcessSchema>;

const STOP_TIMEOUT_MS = 10_000;
const KILL_TIMEOUT_MS = 2_000;

// Linux counts start times from boot, so a record there names its boot as well.
const currentBoot = () =>
  process.platform === "linux" ? processScopeNamespace() : null;

export const recordProcess = (processId: number): RecordedProcess => ({
  processId,
  started: processIdentity(processId)?.started ?? null,
  boot: currentBoot(),
});

const withDescendants = (
  processIds: number[],
  table: ReturnType<typeof processTable>,
): number[] => {
  const tree = new Set(processIds);
  // A Set also visits what is added while it is walked.
  for (const parent of tree)
    for (const row of table)
      if (row.parentProcessId === parent) tree.add(row.processId);
  return [...tree];
};

/** The numbers of a process and everything it has started; Windows tells only the first. */
export const processTree = (rootId: number): number[] =>
  process.platform === "win32"
    ? [rootId]
    : withDescendants([rootId], processTable());

/** Processes we started detached, with their groups and everything below their leaders. */
export const processFamilies = (leaderIds: number[]): number[] => {
  if (process.platform === "win32" || leaderIds.length === 0) return leaderIds;
  const table = processTable();
  const groups = table
    .filter((row) => leaderIds.includes(row.groupId))
    .map((row) => row.processId);
  return [...new Set([...groups, ...withDescendants(leaderIds, table)])];
};

/** Whether any process holds this number, no matter whose. */
export const numberInUse = (processId: number) => {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** What became of a recorded process; "unknown" where Windows did not tell a start time. */
const lookUp = (record: RecordedProcess): "running" | "ended" | "unknown" => {
  if (record.boot !== currentBoot() || !numberInUse(record.processId))
    return "ended";
  const started = processIdentity(record.processId)?.started ?? null;
  if (record.started !== null && started !== null)
    return record.started === started ? "running" : "ended";
  return process.platform === "win32" ? "unknown" : "ended";
};

/** The recorded processes proven to still run; a number that changed hands is not one of them. */
export const runningProcesses = (
  records: RecordedProcess[],
): RecordedProcess[] =>
  records.filter((record) => lookUp(record) === "running");

/** Not proven to have ended: enough to keep its record, never enough to stop it. */
export const mayStillRun = (record: RecordedProcess): boolean =>
  lookUp(record) !== "ended";

const signal = (processId: number, kind: NodeJS.Signals) => {
  try {
    process.kill(processId, kind);
  } catch {
    // Whether it ended is checked afterwards.
  }
};

const waitForEnd = async (
  records: RecordedProcess[],
  timeoutMs: number,
): Promise<RecordedProcess[]> => {
  const deadline = Date.now() + timeoutMs;
  let running = records.filter(mayStillRun);
  while (running.length > 0 && Date.now() < deadline) {
    await delay(100);
    running = running.filter(mayStillRun);
  }
  return running;
};

/** While we hold a child that has not exited, its number cannot belong to anybody else. */
const isHeld = (child: ChildProcess | undefined) =>
  child !== undefined && child.exitCode === null && child.signalCode === null;

/**
 * Ends recorded processes and fails, naming them, when one cannot be proven ours or does not end.
 * A leader we started detached takes its whole group with it.
 */
export const stopProcesses = async (
  records: RecordedProcess[],
  leader?: RecordedProcess,
  leaderChild?: ChildProcess,
): Promise<void> => {
  const all = [...records, ...(leader ? [leader] : [])];
  const running = all.filter(
    (record) =>
      lookUp(record) === "running" ||
      (record === leader && isHeld(leaderChild)),
  );
  const unproven = all.filter(
    (record) => !running.includes(record) && lookUp(record) === "unknown",
  );
  const leads = running.some((record) => record === leader);
  let remaining: RecordedProcess[];
  if (process.platform === "win32") {
    for (const { processId } of running)
      spawnSync("taskkill", ["/PID", String(processId), "/T", "/F"], {
        windowsHide: true,
      });
    remaining = await waitForEnd(running, STOP_TIMEOUT_MS);
  } else {
    const members =
      leader && leads
        ? processTable()
            .filter((row) => row.groupId === leader.processId)
            .map((row) => recordProcess(row.processId))
        : [];
    if (leader && leads) signal(-leader.processId, "SIGTERM");
    else for (const { processId } of running) signal(processId, "SIGTERM");
    remaining = await waitForEnd([...running, ...members], STOP_TIMEOUT_MS);
    for (const { processId } of remaining) signal(processId, "SIGKILL");
    remaining = await waitForEnd(remaining, KILL_TIMEOUT_MS);
  }
  if (remaining.length > 0)
    throw new Error(
      `Air Jam dev process ${remaining.map(({ processId }) => processId).join(", ")} did not end.`,
    );
  if (unproven.length > 0)
    throw new Error(
      `Process ${unproven.map(({ processId }) => processId).join(", ")} may be this project's, but this system did not say when it started, so Air Jam left it running. Look at it, and end it yourself if it is yours.`,
    );
};
