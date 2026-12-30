import { useAtomValue } from "@effect/atom-react";
import {
  machineLoadCause,
  machineLoadFigures,
  type MachineLoadFigures,
  type MachineLoadLevel,
  type MachineLoadRow,
  machineLoadRows,
  machineLoadSummary,
} from "@t3tools/client-runtime/machine-load";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MachineLoad } from "@t3tools/contracts/resourceTelemetry";
import { msg, type Msg, useGT, useMessages } from "gt-react";
import { HardDriveIcon, SignalHighIcon, SignalLowIcon, SignalMediumIcon } from "lucide-react";

import { formatBytes } from "../lib/formatBytes";
import { cn } from "../lib/utils";
import { machineLoadsAtom, recordsMachineLoadAtom } from "../state/presentation";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

const LEVELS = {
  low: { icon: SignalLowIcon, className: "text-success-foreground" },
  medium: { icon: SignalMediumIcon, className: "text-warning-foreground" },
  high: { icon: SignalHighIcon, className: "text-error-foreground" },
} satisfies Record<MachineLoadLevel, unknown>;

const ROW_LABELS: Record<MachineLoadRow["key"], string | Msg> = {
  cpu: msg({ context: "machine load row label" })`CPU`,
  memory: msg({ context: "machine load row label" })`Memory`,
  disk: msg("Disk, free"),
  systemDisk: msg("System disk, free"),
  worktreesDisk: msg("Worktrees disk, free"),
};

const WINDOW_LABELS: Record<number, string | Msg> = {
  10: msg("10 min"),
  60: msg("1 h"),
  300: msg("5 h"),
  1440: msg("24 h"),
};

const COLUMN_CLASS = "w-9 shrink-0 text-end text-xs text-muted-foreground tabular-nums";

function MachineLoadTable({ load }: { readonly load: MachineLoad }) {
  const gt = useGT();
  const m = useMessages();
  return (
    <table className="whitespace-nowrap tabular-nums">
      <thead className="text-muted-foreground">
        <tr>
          <td />
          <th scope="col" className="ps-3 text-end font-normal">
            {gt({ context: "column of current values" })`Now`}
          </th>
          {load.windows.map(({ minutes }) => (
            <th key={minutes} scope="col" className="ps-3 text-end font-normal">
              {m(WINDOW_LABELS[minutes] ?? "")}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {machineLoadRows(load, formatBytes).map((row) => (
          <tr key={row.key}>
            <th scope="row" className="text-start font-normal text-muted-foreground">
              {m(ROW_LABELS[row.key])}
            </th>
            <td className="ps-3 text-end text-foreground">{row.now ?? "–"}</td>
            {row.history.map((value, index) => (
              <td key={load.windows[index]!.minutes} className="ps-3 text-end">
                {value ?? "–"}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MachineLoadUnavailable({ columns = false }: { readonly columns?: boolean }) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={<span className="inline-flex shrink-0 gap-2 text-xs text-muted-foreground" />}
      label={gt`Load unavailable: the machine did not answer.`}
    >
      {columns ? (
        <>
          <span className={COLUMN_CLASS}>–</span>
          <span className={COLUMN_CLASS}>–</span>
        </>
      ) : (
        "–"
      )}
    </SharedTooltipTrigger>
  );
}

const useMachineLoad = (environmentId: EnvironmentId) =>
  useAtomValue(machineLoadsAtom, (loads) => loads.get(environmentId));

/** Load of a machine in a list of machines. Shows nothing unless a connected server records it. */
export function MachineLoadBadge({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const load = useMachineLoad(environmentId);
  if (load === undefined) return null;
  const figures = machineLoadFigures(load);
  const summary = machineLoadSummary(load, formatBytes);
  if (figures === null || summary === null) return <MachineLoadUnavailable />;
  const { icon: Icon, className } = LEVELS[figures.level];
  return (
    <SharedTooltipTrigger
      render={
        <span className="inline-flex shrink-0 items-center gap-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums" />
      }
      label={<MachineLoadTable load={load} />}
      side="right"
      sideOffset={44}
      className="max-w-none"
    >
      <Icon className={`size-3.5 ${className}`} aria-hidden="true" />
      {m(summary)}
    </SharedTooltipTrigger>
  );
}

/** In a thread's details, beside its machine: one figure, the one that makes the machine busy. */
export function ThreadMachineLoad({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const load = useMachineLoad(environmentId);
  if (load === undefined) return null;
  const figures = machineLoadFigures(load);
  const cause = figures && machineLoadCause(figures, formatBytes);
  if (!figures || !cause) return <MachineLoadUnavailable />;
  const { icon, className } = LEVELS[figures.level];
  const Icon =
    figures.cpu.level !== figures.level && figures.memory.level !== figures.level
      ? HardDriveIcon
      : icon;
  return (
    <SharedTooltipTrigger
      render={
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 text-xs font-normal whitespace-nowrap tabular-nums",
            figures.level === "low" ? "text-muted-foreground" : className,
          )}
        />
      }
      label={<MachineLoadTable load={load} />}
      className="max-w-none"
    >
      <Icon className={`size-3.5 shrink-0 ${className}`} aria-hidden="true" />
      {m(cause)}
    </SharedTooltipTrigger>
  );
}

export const useRecordsMachineLoad = () => useAtomValue(recordsMachineLoadAtom);

/** Heads the figures of `MachineLoadColumns`. */
export function MachineLoadColumnHeads() {
  const gt = useGT();
  return (
    <div className="flex items-center gap-2 px-2 pt-1">
      <span className="flex-1" />
      <span className={COLUMN_CLASS}>{gt({ context: "machine load column" })`CPU`}</span>
      <span className={COLUMN_CLASS}>{gt({ context: "machine load column" })`RAM`}</span>
    </div>
  );
}

/** Load of a machine in a list that compares machines, one column per figure. */
export function MachineLoadColumns({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const load = useMachineLoad(environmentId);
  if (load === undefined) return null;
  const figures = machineLoadFigures(load);
  if (figures === null) return <MachineLoadUnavailable columns />;
  const { icon: Icon, className } = LEVELS[figures.level];
  const column = ({ percent, level }: MachineLoadFigures["cpu"]) => (
    <span className={cn(COLUMN_CLASS, level !== "low" && LEVELS[level].className)}>
      {percent === null ? "–" : `${percent}%`}
    </span>
  );
  return (
    <SharedTooltipTrigger
      render={<span className="inline-flex shrink-0 items-center gap-2" />}
      label={<MachineLoadTable load={load} />}
      side="right"
      sideOffset={20}
      className="max-w-none"
    >
      {figures.lowDisk ? (
        <span
          className={cn(
            "inline-flex items-center gap-1 text-xs tabular-nums",
            LEVELS[figures.lowDisk.level].className,
          )}
        >
          <HardDriveIcon className="size-3.5" aria-hidden="true" />
          {formatBytes(figures.lowDisk.freeGb * 1e9)}
        </span>
      ) : null}
      <Icon className={`size-3.5 ${className}`} aria-hidden="true" />
      {column(figures.cpu)}
      {column(figures.memory)}
    </SharedTooltipTrigger>
  );
}
