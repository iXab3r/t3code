import { useAtomValue } from "@effect/atom-react";
import {
  machineLoadLevel,
  type MachineLoadLevel,
  type MachineLoadRow,
  machineLoadRows,
  machineLoadSummary,
} from "@t3tools/client-runtime/machine-load";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MachineLoad } from "@t3tools/contracts/resourceTelemetry";
import { msg, type Msg, useGT, useMessages } from "gt-react";
import { SignalHighIcon, SignalLowIcon, SignalMediumIcon } from "lucide-react";

import { formatBytes } from "../lib/formatBytes";
import { machineLoadsAtom } from "../state/presentation";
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

/** Load of a machine in a list of machines. Shows nothing unless a connected server records it. */
export function MachineLoadBadge({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const load = useAtomValue(machineLoadsAtom, (loads) => loads.get(environmentId));
  if (load === undefined) return null;
  const level = machineLoadLevel(load);
  const summary = machineLoadSummary(load, formatBytes);
  if (level === null || summary === null) {
    return (
      <SharedTooltipTrigger
        render={<span className="shrink-0 text-xs text-muted-foreground" />}
        label={gt`Load unavailable: the machine did not answer.`}
      >
        –
      </SharedTooltipTrigger>
    );
  }
  const { icon: Icon, className } = LEVELS[level];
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
