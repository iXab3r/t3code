import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  MachineLoad,
  MachineLoadHistory,
  MachineLoadReading,
} from "@t3tools/contracts/resourceTelemetry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import type { EnvironmentPresentation } from "./connection/presentation.ts";

export type MachineLoadLevel = "low" | "medium" | "high";

/**
 * Load by machine, from every connected server that records it. Empty while none does, so clients
 * ask nothing and show nothing until someone turns recording on.
 */
export function createMachineLoadsAtom<E>(input: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly historyAtom: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: {};
  }) => Atom.Atom<AsyncResult.AsyncResult<MachineLoadHistory, E>>;
}): Atom.Atom<ReadonlyMap<EnvironmentId, MachineLoad>> {
  return Atom.make((get) => {
    const loads = new Map<EnvironmentId, MachineLoad>();
    for (const [environmentId, { connection, serverConfig }] of get(input.presentationsAtom)) {
      if (
        connection.phase !== "connected" ||
        serverConfig?.settings.machineLoadHistoryEnabled !== true
      ) {
        continue;
      }
      const history = AsyncResult.getOrElse(
        get(input.historyAtom({ environmentId, input: {} })),
        () => null,
      );
      for (const machine of history?.machines ?? []) {
        // Two servers can record the same machine; one of them may not reach it.
        if ((loads.get(machine.environmentId)?.current ?? null) === null) {
          loads.set(machine.environmentId, machine);
        }
      }
    }
    return loads;
  }).pipe(Atom.withLabel("machine-loads"));
}

const memoryUsedPercent = ({ memoryAvailableGb, memoryTotalGb }: MachineLoadReading) =>
  memoryTotalGb > 0 ? Math.round(100 * (1 - memoryAvailableGb / memoryTotalGb)) : null;

const busyLevel = (percent: number | null, medium: number, high: number): number =>
  percent === null || percent < medium ? 0 : percent < high ? 1 : 2;

// The same limits the server warns about low disk space at.
const diskLevel = (disk: MachineLoadReading["systemDisk"]): number =>
  !disk || disk.freeGb >= Math.min(20, disk.totalGb * 0.15)
    ? 0
    : disk.freeGb >= Math.min(5, disk.totalGb * 0.05)
      ? 1
      : 2;

/**
 * How busy a machine is, by its last hour: ten minutes jump with one build, five hours notice late
 * that a machine is free again. Until an hour is recorded, the newest numbers decide.
 */
export function machineLoadLevel({ current, windows }: MachineLoad): MachineLoadLevel | null {
  if (current === null) return null;
  const average = (key: "cpuUsedPercent" | "memoryUsedPercent") =>
    [60, 10]
      .map((minutes) => windows.find((window) => window.minutes === minutes)?.[key] ?? null)
      .find((value) => value !== null) ?? null;
  // Memory runs fuller than CPU on an idle machine, above all on a Mac.
  const level = Math.max(
    busyLevel(average("cpuUsedPercent") ?? current.cpuUsedPercent, 50, 80),
    busyLevel(average("memoryUsedPercent") ?? memoryUsedPercent(current), 80, 90),
    diskLevel(current.systemDisk),
    diskLevel(current.worktreesDisk),
  );
  return (["low", "medium", "high"] as const)[level]!;
}

const GB = 1e9;

/** One line for a machine list; null when the machine did not answer. */
export function machineLoadSummary(
  { current }: MachineLoad,
  formatBytes: (bytes: number) => string,
) {
  if (current === null) return null;
  const memory = formatBytes(current.memoryAvailableGb * GB);
  return current.cpuUsedPercent === null
    ? msg`${{ memory }} RAM free`
    : msg`CPU ${{ percent: current.cpuUsedPercent }}% · ${{ memory }} RAM free`;
}

/** The mobile pickers' line, where a dash alone would say nothing. */
export const machineLoadLine = (load: MachineLoad, formatBytes: (bytes: number) => string) =>
  machineLoadSummary(load, formatBytes) ?? msg("Load unavailable");

export interface MachineLoadRow {
  readonly key: "cpu" | "memory" | "disk" | "systemDisk" | "worktreesDisk";
  readonly now: string | null;
  /** One per `windows` entry; for a disk, how its free space changed. Null while too little is recorded. */
  readonly history: ReadonlyArray<string | null>;
}

export function machineLoadRows(
  { current, windows }: MachineLoad,
  formatBytes: (bytes: number) => string,
): ReadonlyArray<MachineLoadRow> {
  if (current === null) return [];
  const percent = (value: number | null) => (value === null ? null : `${value}%`);
  const change = (gb: number | null) =>
    gb === null ? null : gb === 0 ? "0" : `${gb > 0 ? "+" : "−"}${formatBytes(Math.abs(gb) * GB)}`;
  const disk = (
    key: "disk" | "systemDisk" | "worktreesDisk",
    space: MachineLoadReading["systemDisk"],
    changeKey: "systemDiskChangeGb" | "worktreesDiskChangeGb",
  ): MachineLoadRow => ({
    key,
    now: space ? formatBytes(space.freeGb * GB) : null,
    history: windows.map((window) => change(window[changeKey])),
  });
  const { systemDisk, worktreesDisk } = current;
  // Equal numbers mean one volume holds both.
  const oneDisk =
    systemDisk &&
    worktreesDisk &&
    systemDisk.totalGb === worktreesDisk.totalGb &&
    systemDisk.freeGb === worktreesDisk.freeGb;
  return [
    {
      key: "cpu",
      now: percent(current.cpuUsedPercent),
      history: windows.map((window) => percent(window.cpuUsedPercent)),
    },
    {
      key: "memory",
      now: percent(memoryUsedPercent(current)),
      history: windows.map((window) => percent(window.memoryUsedPercent)),
    },
    ...(oneDisk
      ? [disk("disk", worktreesDisk, "worktreesDiskChangeGb")]
      : [
          disk("systemDisk", systemDisk, "systemDiskChangeGb"),
          disk("worktreesDisk", worktreesDisk, "worktreesDiskChangeGb"),
        ]),
  ];
}
