import { spawnSync } from "node:child_process";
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

/** The recorded processes that still run; a number that changed hands is not one of them. */
export const runningProcesses = (
  records: RecordedProcess[],
  { startedByUs = false }: { startedByUs?: boolean } = {},
): RecordedProcess[] => {
  const boot = currentBoot();
  return records.filter((record) => {
    if (record.boot !== boot || !numberInUse(record.processId)) return false;
    const started = processIdentity(record.processId)?.started ?? null;
    if (record.started !== null && started !== null)
      return record.started === started;
    // Where Windows tells no start time, only what we started ourselves counts as ours.
    return process.platform === "win32" && startedByUs;
  });
};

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
  let running = runningProcesses(records, { startedByUs: true });
  while (running.length > 0 && Date.now() < deadline) {
    await delay(100);
    running = runningProcesses(running, { startedByUs: true });
  }
  return running;
};

/** Ends recorded processes. A leader we started detached takes its whole group with it. */
export const stopProcesses = async (
  records: RecordedProcess[],
  leader?: RecordedProcess,
): Promise<void> => {
  const running = [
    ...runningProcesses(records),
    ...(leader ? runningProcesses([leader], { startedByUs: true }) : []),
  ];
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
};
