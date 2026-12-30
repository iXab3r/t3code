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

const recordsMachineLoad = ({ connection, serverConfig }: EnvironmentPresentation) =>
  connection.phase === "connected" && serverConfig?.settings.machineLoadHistoryEnabled === true;

/** Known before the first load arrives, so a list can lay out its columns at once. */
export const someServerRecordsMachineLoad = (
  presentations: ReadonlyMap<EnvironmentId, EnvironmentPresentation>,
) => [...presentations.values()].some(recordsMachineLoad);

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
    for (const [environmentId, presentation] of get(input.presentationsAtom)) {
      if (!recordsMachineLoad(presentation)) continue;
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

const LEVELS = ["low", "medium", "high"] as const;

type LevelIndex = 0 | 1 | 2;

const busyLevel = (percent: number | null, medium: number, high: number): LevelIndex =>
  percent === null || percent < medium ? 0 : percent < high ? 1 : 2;

// The same limits the server warns about low disk space at.
const diskLevel = (disk: MachineLoadReading["systemDisk"]): LevelIndex =>
  !disk || disk.freeGb >= Math.min(20, disk.totalGb * 0.15)
    ? 0
    : disk.freeGb >= Math.min(5, disk.totalGb * 0.05)
      ? 1
      : 2;

/** The last ten minutes, so one spike does not count; the newest numbers until those are recorded. */
const recentPercents = (current: MachineLoadReading, windows: MachineLoad["windows"]) => {
  const recent = windows.find(({ minutes }) => minutes === 10);
  return {
    cpu: recent?.cpuUsedPercent ?? current.cpuUsedPercent,
    memory: recent?.memoryUsedPercent ?? memoryUsedPercent(current),
  };
};

export interface MachineLoadFigures {
  readonly level: MachineLoadLevel;
  readonly cpu: { readonly percent: number | null; readonly level: MachineLoadLevel };
  readonly memory: { readonly percent: number | null; readonly level: MachineLoadLevel };
  /** The disk closest to full, while it is short on space. */
  readonly lowDisk: { readonly freeGb: number; readonly level: MachineLoadLevel } | null;
}

/** How busy a machine is right now. Null when the machine did not answer. */
export function machineLoadFigures({ current, windows }: MachineLoad): MachineLoadFigures | null {
  if (current === null) return null;
  const percents = recentPercents(current, windows);
  const cpu = busyLevel(percents.cpu, 50, 80);
  // Memory runs fuller than CPU on an idle machine, above all on a Mac.
  const memory = busyLevel(percents.memory, 80, 90);
  const [fullest] = [current.systemDisk, current.worktreesDisk]
    .flatMap((disk) => (disk ? [{ freeGb: disk.freeGb, level: diskLevel(disk) }] : []))
    .sort((left, right) => right.level - left.level || left.freeGb - right.freeGb);
  const disk = fullest?.level ?? 0;
  return {
    level: LEVELS[Math.max(cpu, memory, disk)]!,
    cpu: { percent: percents.cpu, level: LEVELS[cpu] },
    memory: { percent: percents.memory, level: LEVELS[memory] },
    lowDisk: fullest && disk > 0 ? { freeGb: fullest.freeGb, level: LEVELS[disk] } : null,
  };
}

const GB = 1e9;

/** One line for a machine list; null when the machine did not answer. */
export function machineLoadSummary(
  { current, windows }: MachineLoad,
  formatBytes: (bytes: number) => string,
) {
  if (current === null) return null;
  const { cpu } = recentPercents(current, windows);
  const memory = formatBytes(current.memoryAvailableGb * GB);
  return cpu === null
    ? msg`${{ memory }} RAM free`
    : msg`CPU ${{ percent: cpu }}% · ${{ memory }} RAM free`;
}

/** Beside one machine's name: the figure that sets its level, CPU unless another one is worse. */
export function machineLoadCause(
  { level, cpu, memory, lowDisk }: MachineLoadFigures,
  formatBytes: (bytes: number) => string,
) {
  if (cpu.level === level && cpu.percent !== null) return msg`CPU ${{ percent: cpu.percent }}%`;
  if (lowDisk !== null && lowDisk.level === level && memory.level !== level) {
    return msg`${{ size: formatBytes(lowDisk.freeGb * GB) }} disk free`;
  }
  return memory.percent === null ? null : msg`RAM ${{ percent: memory.percent }}%`;
}

/** `machineLoadCause` for a line of plain text; null when the machine did not answer. */
export function machineLoadShortLine(load: MachineLoad, formatBytes: (bytes: number) => string) {
  const figures = machineLoadFigures(load);
  return figures && machineLoadCause(figures, formatBytes);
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
