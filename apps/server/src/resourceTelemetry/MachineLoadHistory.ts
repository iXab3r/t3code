import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type HostResourcesSnapshot,
  type HostVolumeSpace,
  type MachineLoad,
  type MachineLoadHistory as MachineLoadHistoryResult,
  MachineLoadReading,
  MACHINE_LOAD_WINDOW_MINUTES,
  type MachineLoadWindow,
} from "@t3tools/contracts/resourceTelemetry";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as HostResources from "./HostResources.ts";

const MINUTE_MS = 60_000;
const DAY_MS = 1_440 * MINUTE_MS;
const LONGEST_WINDOW_MS = Math.max(...MACHINE_LOAD_WINDOW_MINUTES) * MINUTE_MS;
/** A machine that takes longer is as good as offline, and must not delay the next round. */
const PEER_TIMEOUT = Duration.seconds(15);
const PEER_CONCURRENCY = 4;
/** After this long without a round, such as when this machine slept, no reading is current. */
const STALE_MS = 3 * MINUTE_MS;

// The poll only reads, so it asks for the narrowest access a link can carry.
const LIMITS = { runtimeMode: "approval-required", interactionMode: "plan" } as const;

const PeerMachine = Schema.Struct({ machine: Schema.optionalKey(MachineLoadReading) });

/** Records this server's load and that of its linked machines while the Labs setting is on. */
export class MachineLoadHistory extends Context.Service<
  MachineLoadHistory,
  {
    readonly read: Effect.Effect<MachineLoadHistoryResult>;
    /** One round now; the timer runs the same one each minute while recording is on. */
    readonly record: Effect.Effect<void>;
  }
>()("t3/resourceTelemetry/MachineLoadHistory") {}

const gigabytes = (bytes: number) => Math.round(bytes / 1e8) / 10;

const volume = (space: HostVolumeSpace | null | undefined) =>
  space ? { freeGb: gigabytes(space.freeBytes), totalGb: gigabytes(space.totalBytes) } : null;

export const readingOf = (snapshot: HostResourcesSnapshot) =>
  ({
    cpuUsedPercent:
      snapshot.cpuUtilization === null ? null : Math.round(snapshot.cpuUtilization * 100),
    memoryAvailableGb: gigabytes(snapshot.availableMemoryBytes),
    memoryTotalGb: gigabytes(snapshot.totalMemoryBytes),
    systemDisk: volume(snapshot.systemDisk),
    worktreesDisk: volume(snapshot.worktreesDisk),
  }) satisfies MachineLoadReading;

const memoryUsedPercent = (reading: MachineLoadReading) =>
  reading.memoryTotalGb > 0 ? 100 * (1 - reading.memoryAvailableGb / reading.memoryTotalGb) : null;

const whole = (value: number | null) => (value === null ? null : Math.round(value));
const megabytes = (disk: MachineLoadReading["systemDisk"]) =>
  whole(disk ? disk.freeGb * 1_000 : null);

interface Sample {
  readonly environment_id: string;
  readonly sampled_at: number;
  readonly cpu_used: number | null;
  readonly memory_used: number | null;
  readonly system_free_mb: number | null;
  readonly worktrees_free_mb: number | null;
}

const isNumber = (value: number | null) => value !== null;

/** `samples` are one machine's, oldest first, one a minute while it answered. */
export function summarizeMachineLoad(
  samples: ReadonlyArray<Sample>,
  now: number,
): ReadonlyArray<MachineLoadWindow> {
  return MACHINE_LOAD_WINDOW_MINUTES.map((minutes) => {
    const recent = samples.filter((sample) => sample.sampled_at > now - minutes * MINUTE_MS);
    const values = (key: Exclude<keyof Sample, "environment_id" | "sampled_at">) => {
      const known = recent.map((sample) => sample[key]).filter(isNumber);
      return known.length >= minutes / 2 ? known : null;
    };
    const average = (known: ReadonlyArray<number> | null) =>
      known && Math.round(known.reduce((sum, value) => sum + value, 0) / known.length);
    const change = (known: ReadonlyArray<number> | null) =>
      known && Math.round((known.at(-1)! - known[0]!) / 100) / 10;
    return {
      minutes,
      cpuUsedPercent: average(values("cpu_used")),
      memoryUsedPercent: average(values("memory_used")),
      systemDiskChangeGb: change(values("system_free_mb")),
      worktreesDiskChangeGb: change(values("worktrees_free_mb")),
    };
  });
}

// Not a migration: upstream numbers those, so one of this fork's would collide on every merge.
// Samples stay for years, so a row holds small whole numbers and a short machine id, and the time
// leads the key: reading the last day must not walk the rest.
const createTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS machine_load_machines (
      machine_id INTEGER PRIMARY KEY,
      environment_id TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS machine_load_samples (
      sampled_at INTEGER NOT NULL,
      machine_id INTEGER NOT NULL,
      cpu_used INTEGER,
      memory_used INTEGER,
      system_free_mb INTEGER,
      worktrees_free_mb INTEGER,
      PRIMARY KEY (sampled_at, machine_id)
    ) WITHOUT ROWID
  `;
});

/** Storage cleanup's rule for this history; without it every sample stays. */
export const deleteMachineLoadBefore = Effect.fn("MachineLoadHistory.deleteBefore")(function* (
  before: number,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* createTables;
  // A day at a time, so the first run over years of samples never holds the database for long.
  while (true) {
    const [oldest] = yield* sql<{ readonly at: number | null }>`
      SELECT MIN(sampled_at) AS at FROM machine_load_samples
    `;
    if (oldest === undefined || oldest.at === null || oldest.at >= before) return;
    yield* sql`
      DELETE FROM machine_load_samples WHERE sampled_at < ${Math.min(before, oldest.at + DAY_MS)}
    `;
    yield* Effect.yieldNow;
  }
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;
  const hostResources = yield* HostResources.HostResources;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const links = yield* PeerLinks.PeerLinks;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const latest = yield* Ref.make<{
    readonly at: number;
    readonly machines: ReadonlyArray<Omit<MachineLoad, "windows">>;
  } | null>(null);

  const readPeer = (environmentId: EnvironmentId) =>
    peers
      .call({
        environmentId,
        tool: "t3_environment_read",
        arguments: {},
        limits: LIMITS,
        success: PeerMachine,
      })
      .pipe(
        Effect.timeout(PEER_TIMEOUT),
        Effect.map((peer) => peer.machine ?? null),
        // Offline is an ordinary answer here; the link itself keeps the last error.
        Effect.orElseSucceed(() => null),
      );

  const poll = Effect.fn("MachineLoadHistory.poll")(
    function* () {
      const self = yield* environment.getDescriptor;
      const linked =
        links.disabled === undefined ? yield* links.names.pipe(Effect.orElseSucceed(() => [])) : [];
      const [own, theirs] = yield* Effect.all(
        [
          hostResources.read.pipe(Effect.map(readingOf)),
          Effect.forEach(
            linked,
            ({ environmentId, label }) =>
              readPeer(environmentId).pipe(
                Effect.map((current) => ({ environmentId, label, current })),
              ),
            { concurrency: PEER_CONCURRENCY },
          ),
        ],
        { concurrency: "unbounded" },
      );
      const machines = [
        { environmentId: self.environmentId, label: self.label, current: own },
        ...theirs,
      ];
      yield* createTables.pipe(Effect.provideService(SqlClient.SqlClient, sql));
      const at = yield* Clock.currentTimeMillis;
      yield* Ref.set(latest, { at, machines });
      for (const { environmentId, label, current } of machines) {
        if (current === null) continue;
        yield* sql`
          INSERT INTO machine_load_machines (environment_id, label)
          VALUES (${environmentId}, ${label})
          ON CONFLICT (environment_id) DO UPDATE SET label = excluded.label
          WHERE label <> excluded.label
        `;
        yield* sql`
          INSERT OR REPLACE INTO machine_load_samples
            (sampled_at, machine_id, cpu_used, memory_used, system_free_mb, worktrees_free_mb)
          SELECT
            ${at}, machine_id, ${whole(current.cpuUsedPercent)},
            ${whole(memoryUsedPercent(current))}, ${megabytes(current.systemDisk)},
            ${megabytes(current.worktreesDisk)}
          FROM machine_load_machines WHERE environment_id = ${environmentId}
        `;
      }
    },
    // One failed round leaves a gap; the next one tries again.
    Effect.catchCause((cause) => Effect.logWarning("Failed to record machine load", { cause })),
  );

  const enabled = Stream.concat(
    Stream.fromEffect(settings.getSettings.pipe(Effect.orElseSucceed(() => null))),
    settings.streamChanges,
  ).pipe(
    Stream.map((current) => current?.machineLoadHistoryEnabled === true),
    Stream.changes,
  );
  yield* enabled.pipe(
    Stream.switchMap((on) =>
      on
        ? Stream.fromEffectSchedule(poll(), Schedule.fixed("1 minute"))
        : Stream.fromEffect(Ref.set(latest, null)),
    ),
    Stream.runDrain,
    Effect.catchCause((cause) => Effect.logWarning("Machine load history stopped", { cause })),
    ServerActivation.forkParked,
  );

  const read = Effect.gen(function* () {
    const round = yield* Ref.get(latest);
    if (round === null) return { machines: [] };
    const now = yield* Clock.currentTimeMillis;
    const samples = yield* sql<Sample>`
      SELECT environment_id, sampled_at, cpu_used, memory_used, system_free_mb, worktrees_free_mb
      FROM machine_load_samples JOIN machine_load_machines USING (machine_id)
      WHERE sampled_at > ${now - LONGEST_WINDOW_MS} ORDER BY sampled_at
    `;
    const byMachine = Map.groupBy(samples, (sample) => sample.environment_id);
    return {
      machines: round.machines.map((machine): MachineLoad => {
        const current = now - round.at > STALE_MS ? null : machine.current;
        return {
          ...machine,
          current,
          windows:
            current === null
              ? []
              : summarizeMachineLoad(byMachine.get(machine.environmentId) ?? [], now),
        };
      }),
    };
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to read machine load history", { cause }).pipe(
        Effect.as({ machines: [] }),
      ),
    ),
    Effect.withSpan("MachineLoadHistory.read"),
  );

  return MachineLoadHistory.of({
    read,
    record: poll(),
  });
});

export const layer = Layer.effect(MachineLoadHistory, make);
