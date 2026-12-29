import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import {
  CALM_HOST_PRESSURE,
  type MachineLoadReading,
  MachineLoadReading as Reading,
} from "@t3tools/contracts/resourceTelemetry";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as TestClock from "effect/testing/TestClock";

import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../peer/PeerLinks.testkit.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as HostResources from "./HostResources.ts";
import * as MachineLoadHistory from "./MachineLoadHistory.ts";

const GB = 1e9;
const MINUTE = 60_000;

const layerHostResources = Layer.succeed(HostResources.HostResources, {
  read: Effect.succeed({
    sampledAt: 0,
    cpuUtilization: 0.5,
    cpuCount: 8,
    availableMemoryBytes: 8 * GB,
    totalMemoryBytes: 32 * GB,
    systemDisk: { freeBytes: 300 * GB, totalBytes: 2000 * GB },
    worktreesDisk: null,
  }),
  pressure: Stream.never,
  readPressure: Effect.succeed(CALM_HOST_PRESSURE),
});

const toolkit = Toolkit.make(
  Tool.make("t3_environment_read", {
    description: "This machine's load.",
    success: Schema.Struct({ machine: Reading }),
    dependencies: [McpInvocationContext.McpInvocationContext],
  }),
);

it.effect("reads linked machines, and drops the load of one whose link stopped working", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const reading: MachineLoadReading = {
        cpuUsedPercent: 20,
        memoryAvailableGb: 4,
        memoryTotalGb: 16,
        systemDisk: { freeGb: 100, totalGb: 500 },
        worktreesDisk: { freeGb: 900, totalGb: 1000 },
      };
      const box = descriptorOf("environment-box", "Box");
      const peer = yield* servePeer(
        box,
        McpHttpServer.toolkitRegistration(
          toolkit,
          McpToolAccess.toLayer(toolkit, {
            t3_environment_read: McpToolAccess.reads(() => Effect.succeed({ machine: reading })),
          }),
        ),
      );
      const here = descriptorOf("environment-a", "A");
      const context = yield* Layer.build(
        MachineLoadHistory.layer.pipe(
          Layer.provideMerge(layerLinkingEnvironment(here)),
          Layer.provide(layerHostResources),
        ),
      );
      const history = Context.get(context, MachineLoadHistory.MachineLoadHistory);
      yield* linkTo(Context.get(context, PeerLinks.PeerLinks), peer);
      expect(yield* history.read).toEqual({ machines: [] });

      yield* history.record;
      expect((yield* history.read).machines).toMatchObject([
        { environmentId: here.environmentId, current: { cpuUsedPercent: 50, worktreesDisk: null } },
        { environmentId: box.environmentId, label: "Box", current: reading },
      ]);
      for (let minute = 0; minute < 4; minute++) {
        yield* TestClock.adjust("1 minute");
        yield* history.record;
      }
      expect((yield* history.read).machines.map((machine) => machine.windows[0])).toEqual([
        {
          minutes: 10,
          cpuUsedPercent: 50,
          memoryUsedPercent: 75,
          systemDiskChangeGb: 0,
          worktreesDiskChangeGb: null,
        },
        {
          minutes: 10,
          cpuUsedPercent: 20,
          memoryUsedPercent: 75,
          systemDiskChangeGb: 0,
          worktreesDiskChangeGb: 0,
        },
      ]);

      // Its address now answers as another machine, so no reading may be taken from it.
      yield* Ref.set(peer.descriptor, descriptorOf("environment-other", "Other"));
      yield* history.record;
      expect((yield* history.read).machines[1]).toEqual({
        environmentId: box.environmentId,
        label: "Box",
        current: null,
        windows: [],
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it("averages a window only once half of it is recorded", () => {
  const now = 100 * MINUTE;
  const samples = Array.from({ length: 40 }, (_, index) => ({
    environment_id: "box",
    sampled_at: now - (39 - index) * MINUTE,
    cpu_used: index < 20 ? 20 : 80,
    memory_used: 75,
    system_free_mb: 100_000,
    worktrees_free_mb: index < 20 ? 900_000 : 880_000,
  }));
  const unknown = {
    cpuUsedPercent: null,
    memoryUsedPercent: null,
    systemDiskChangeGb: null,
    worktreesDiskChangeGb: null,
  };
  const known = { memoryUsedPercent: 75, systemDiskChangeGb: 0 };
  expect(MachineLoadHistory.summarizeMachineLoad(samples, now)).toEqual([
    { ...known, minutes: 10, cpuUsedPercent: 80, worktreesDiskChangeGb: 0 },
    { ...known, minutes: 60, cpuUsedPercent: 50, worktreesDiskChangeGb: -20 },
    { ...unknown, minutes: 300 },
    { ...unknown, minutes: 1_440 },
  ]);
});
