import { useAtomValue } from "@effect/atom-react";
import { machineLoadLine } from "@t3tools/client-runtime/machine-load";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { useMessages } from "gt-react-native";

import { machineLoadsAtom } from "../../state/presentation";

/** A line of load per machine for lists of machines; empty while no server records it. */
export function useMachineLoadLines() {
  const m = useMessages();
  const loads = useAtomValue(machineLoadsAtom);
  return new Map(
    [...loads].map(([environmentId, load]) => [
      environmentId,
      m(machineLoadLine(load, formatBytes)),
    ]),
  );
}
