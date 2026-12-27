import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type {
  IssueTrackerCredential,
  StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import { parseYouTrackIssueUrl } from "../shared/issueUrl.ts";
import * as YouTrackApi from "./YouTrackApi.ts";
import * as YouTrackIssueTracker from "./YouTrackIssueTracker.ts";

const STORED: IssueTrackerCredential = {
  token: "perm-stored",
  fields: { site: "acme.myjetbrains.com" },
};
const BASE = "https://acme.myjetbrains.com/youtrack";

const ADA = { login: "ada", fullName: "Ada L", avatarUrl: "/hub/api/rest/avatar/1?s=48" };
const BOB = { login: "bob", fullName: "Bob", avatarUrl: null };

const state = (name: string, isResolved: boolean) => ({
  $type: "StateIssueCustomField",
  name: "State",
  value: { name, isResolved },
  projectCustomField: {
    bundle: {
      values: [
        { name: "Open", isResolved: false },
        { name: "Old", isResolved: false, archived: true },
        { name: "Fixed", isResolved: true },
      ],
    },
  },
});
const assignee = (value: unknown) => ({
  $type: "SingleUserIssueCustomField",
  name: "Assignee",
  value,
  projectCustomField: { bundle: { aggregatedUsers: [ADA, BOB] } },
});

const issue = (idReadable: string, extra: Record<string, unknown> = {}) => ({
  idReadable,
  summary: `Issue ${idReadable}`,
  created: 1_798_000_000_000,
  updated: 1_798_000_060_000,
  resolved: null,
  commentsCount: 0,
  reporter: BOB,
  tags: [{ id: "6-1", name: "bug", color: { background: "#fff" } }],
  customFields: [state("Open", false), assignee(ADA)],
  project: { projectType: { id: "DEFAULT" } },
  ...extra,
});

interface Seen {
  readonly method: string;
  readonly address: string;
  readonly query: URLSearchParams;
  readonly authorization: string | undefined;
  readonly body: unknown;
}

const refusal = (status: number, error_description: string) =>
  Response.json({ error: "bad_request", error_description }, { status });

/** Answers each request by `METHOD /path` under the site's API, the way the site would. */
function fakeYouTrack(
  answers: Record<string, (seen: Seen) => unknown>,
  stored: IssueTrackerCredential | null = STORED,
) {
  const requests: Seen[] = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const url = new URL(request.url);
        for (const [key, value] of request.urlParams.params) {
          if (typeof value === "string") url.searchParams.append(key, value);
        }
        const { body } = request;
        const seen: Seen = {
          method: request.method,
          address: `${url.origin}${url.pathname}`,
          query: url.searchParams,
          authorization: request.headers.authorization,
          body: body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(body.body)) : null,
        };
        requests.push(seen);
        const answered = answers[`${seen.method} ${url.pathname.split("/api")[1]}`]?.(seen);
        return HttpClientResponse.fromWeb(
          request,
          answered instanceof Response
            ? answered
            : answered === undefined
              ? refusal(404, "Entity not found")
              : Response.json(answered),
        );
      }),
    ),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: { get: () => Effect.succeed(Option.fromNullishOr(stored)) },
    }),
  );
  // Every operation this tracker declares is implemented; the type says so for the calls below.
  const tracker = YouTrackIssueTracker.make.pipe(
    Effect.map((api) => api as Required<StandaloneIssueTrackerApi>),
    Effect.provide(YouTrackApi.layer.pipe(Layer.provide(Layer.merge(http, host)))),
  );
  const writes = () => requests.filter((request) => request.method !== "GET");
  return { tracker, requests, writes };
}

const target = { cwd: "/w/app", host: "youtrack.cloud", scope: "EA" };
const listInput = {
  ...target,
  state: "open",
  involvement: "all",
  viewer: "ada",
  limit: 2,
  sort: "updated",
} as const;

describe("YouTrackIssueTracker", () => {
  it("recognises issue links on JetBrains' cloud hosts only", () => {
    const parse = (url: string) => parseYouTrackIssueUrl(new URL(url));
    expect(parse("https://acme.myjetbrains.com/youtrack/issue/EA-12/some-title")).toEqual({
      host: "youtrack.cloud",
      workspace: "acme.myjetbrains.com",
      scope: "EA",
      key: "EA-12",
    });
    expect(parse("https://acme.youtrack.cloud/issue/EA-12")?.workspace).toBe("acme.youtrack.cloud");
    for (const url of [
      "https://acme.youtrack.cloud/youtrack/issue/EA-12",
      "https://acme.youtrack.cloud.evil.test/issue/EA-12",
      "http://acme.youtrack.cloud/issue/EA-12",
      "https://linear.app/acme/issue/EA-12",
      "https://acme.youtrack.cloud/issues/EA",
    ]) {
      expect(parse(url)).toBeNull();
    }
  });

  it.effect("vets a credential on its own site and never sends the token elsewhere", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeYouTrack(
        {
          "GET /users/me": () => ADA,
          "GET /admin/projects": () => [
            { shortName: "EA", name: "EyeAuras", archived: false },
            { shortName: "OLD", name: "Old", archived: true },
          ],
        },
        null,
      );
      const api = yield* tracker;
      const probe = yield* api.probeCredential({
        token: "perm-new",
        fields: { site: "https://other.myjetbrains.com/youtrack/agiles" },
      });
      expect(probe).toEqual({
        account: "Ada L",
        workspace: "other.myjetbrains.com",
        scopes: [{ key: "EA", name: "EyeAuras" }],
      });
      expect(requests[0]).toMatchObject({
        address: "https://other.myjetbrains.com/youtrack/api/users/me",
        authorization: "Bearer perm-new",
      });

      const sent = requests.length;
      for (const site of ["http://acme.youtrack.cloud", "youtrack.evil.test", ""]) {
        const refused = yield* api
          .probeCredential({ token: "t", fields: { site } })
          .pipe(Effect.flip);
        expect(refused.reason).toBe("unauthenticated");
      }
      expect(requests).toHaveLength(sent);
    }),
  );

  it.effect("lists only the bound project, whatever the search text says", () =>
    Effect.gen(function* () {
      const queries: Array<string | null> = [];
      const { tracker } = fakeYouTrack({
        "GET /issues": ({ query }) => {
          queries.push(query.get("query"));
          return [issue("EA-2", { resolved: 1_798_000_050_000 }), issue("EA-1")];
        },
        "GET /issues/EA-12": () => issue("EA-12"),
      });
      const api = yield* tracker;
      const page = yield* api.listIssues({
        ...listInput,
        involvement: "assigned",
        assignee: "ada",
        labels: ["needs {care}"],
        query: "leak or project: POE #Resolved (C#)",
        cursor: "4",
      });
      expect(queries).toEqual([
        "project: {EA} #Unresolved for: me Assignee: {ada} tag: {needs  care} " +
          "leak project POE Resolved C sort by: updated desc",
      ]);
      expect(page.nextCursor).toBe("6");
      expect(page.items[0]).toEqual({
        key: "EA-2",
        displayKey: "EA-2",
        title: "Issue EA-2",
        url: `${BASE}/issue/EA-2`,
        author: { login: "bob", name: "Bob", avatarUrl: null },
        state: { category: "closed", name: "Open" },
        createdAt: "2026-12-23T04:26:40.000Z",
        updatedAt: "2026-12-23T04:27:40.000Z",
        closedAt: "2026-12-23T04:27:30.000Z",
        assignees: [
          {
            login: "ada",
            name: "Ada L",
            avatarUrl: "https://acme.myjetbrains.com/hub/api/rest/avatar/1?s=48",
          },
        ],
        labels: [{ name: "bug", color: null }],
        commentCount: 0,
      });
      // A bare number also finds that issue, listed first.
      const byNumber = yield* api.listIssues({ ...listInput, query: "12" });
      expect(byNumber.items.map((item) => item.key)).toEqual(["EA-12", "EA-2", "EA-1"]);
    }),
  );

  it.effect("reads linked issues one by one when a missing key fails the batch", () =>
    Effect.gen(function* () {
      const { tracker } = fakeYouTrack({
        "GET /issues": () => refusal(400, "The value EA-9 isn't used for the issue ID field."),
        "GET /issues/EA-1": () => issue("EA-1"),
      });
      const api = yield* tracker;
      const found = yield* api.getIssueSummaries({ ...target, keys: ["EA-1", "EA-9"] });
      expect(found.map((item) => item.key)).toEqual(["EA-1"]);
    }),
  );

  it.effect("reads an issue with its newest comments and the states the project offers", () =>
    Effect.gen(function* () {
      const comment = (id: string, extra = {}) => ({
        id,
        text: id,
        created: 1_798_000_000_000,
        author: ADA,
        ...extra,
      });
      const { tracker, requests } = fakeYouTrack({
        "GET /users/me": () => ADA,
        "GET /issues/EA-7": () => issue("EA-7", { description: "Body", commentsCount: 52 }),
        "GET /issues/EA-7/comments": ({ query }) =>
          query.get("$skip") === "2"
            ? [comment("4-3"), comment("4-4", { deleted: true }), comment("4-5")]
            : [comment("4-1"), comment("4-2")],
        "GET /issues/EA-7/activitiesPage": () => ({
          activities: [
            {
              id: "a3",
              timestamp: 1_798_000_003_000,
              author: ADA,
              category: { id: "CustomFieldCategory" },
              field: { name: "State" },
              added: [{ name: "Open", isResolved: false }],
              removed: [{ name: "Fixed", isResolved: true }],
            },
            {
              id: "a2",
              timestamp: 1_798_000_002_000,
              category: { id: "CustomFieldCategory" },
              field: { name: "Priority" },
              added: [{ name: "Major" }],
              removed: [],
            },
            {
              id: "a1",
              timestamp: 1_798_000_001_000,
              category: { id: "SummaryCategory" },
              added: "Issue EA-7",
              removed: "Was",
            },
          ],
        }),
      });
      const api = yield* tracker;
      const detail = yield* api.getIssue({ ...target, key: "ea-7" });
      expect(detail).toMatchObject({
        key: "EA-7",
        body: "Body",
        viewer: "ada",
        viewerPermissions: { setState: true, comment: true, assignees: true },
        states: [
          { category: "open", name: "Open" },
          { category: "closed", name: "Fixed" },
        ],
        commentsCursor: "2",
      });
      expect(detail.comments.map((item) => item.id)).toEqual(["4-5", "4-3"]);
      expect(detail.comments[0]?.url).toBe(`${BASE}/issue/EA-7#focus=Comments-4-5.0-0`);
      expect(detail.events.map((event) => [event.kind, event.detail])).toEqual([
        ["renamed", "Issue EA-7"],
        ["reopened", "Open"],
      ]);

      const older = yield* api.getComments({ ...target, key: "EA-7", cursor: "2" });
      expect(older.comments.map((item) => item.id)).toEqual(["4-2", "4-1"]);
      expect(older.nextCursor).toBeNull();
      expect(requests.at(-1)?.query.get("$top")).toBe("2");
    }),
  );

  it.effect("moves an issue only to a state its project offers", () =>
    Effect.gen(function* () {
      const { tracker, writes, requests } = fakeYouTrack({
        "GET /issues/EA-7": () => issue("EA-7"),
        "POST /issues/EA-7": () => ({ id: "2-7" }),
      });
      const api = yield* tracker;
      yield* api.setState({ ...target, key: "EA-7", state: "Open" });
      expect(writes()).toEqual([]);
      yield* api.setState({ ...target, key: "EA-7", state: "fixed" });
      expect(writes().map((request) => request.body)).toEqual([
        {
          customFields: [
            { $type: "StateIssueCustomField", name: "State", value: { name: "Fixed" } },
          ],
        },
      ]);
      const archived = yield* api
        .setState({ ...target, key: "EA-7", state: "Old" })
        .pipe(Effect.flip);
      expect(archived.detail).toBe('This YouTrack project has no state named "Old".');
      // A key from another project is refused before YouTrack is asked anything.
      const sent = requests.length;
      const foreign = yield* api
        .setState({ ...target, key: "POE-1", state: "Fixed" })
        .pipe(Effect.flip);
      expect(foreign.detail).toBe("POE-1 does not belong to YouTrack project EA.");
      expect(requests).toHaveLength(sent);
    }),
  );

  it.effect("files and edits an issue with names turned into what YouTrack addresses", () =>
    Effect.gen(function* () {
      const { tracker, writes } = fakeYouTrack({
        "GET /tags": () => [
          { id: "6-1", name: "bug" },
          { id: "6-2", name: "driver" },
        ],
        "GET /issues": () => [issue("EA-1")],
        "GET /issues/EA-7": () => issue("EA-7"),
        "POST /issues": () => ({ idReadable: "EA-9" }),
        "POST /issues/EA-7": () => ({}),
        "POST /issues/EA-7/tags": () => ({}),
        "DELETE /issues/EA-7/tags/6-1": () => new Response(null, { status: 200 }),
      });
      const api = yield* tracker;
      const created = yield* api.create({
        ...target,
        title: "New",
        body: "Hello",
        labels: ["Driver"],
        assignees: ["Bob"],
      });
      expect(created).toEqual({ key: "EA-9", displayKey: "EA-9", url: `${BASE}/issue/EA-9` });
      const bobAssigned = {
        $type: "SingleUserIssueCustomField",
        name: "Assignee",
        value: { login: "bob" },
      };
      expect(writes().at(-1)?.body).toEqual({
        project: { shortName: "EA" },
        summary: "New",
        description: "Hello",
        tags: [{ id: "6-2" }],
        customFields: [bobAssigned],
      });

      yield* api.update({ ...target, key: "EA-7", assignees: [], labels: ["driver"] });
      expect(writes().slice(1)).toMatchObject([
        { method: "POST", body: { customFields: [{ ...bobAssigned, value: null }] } },
        { method: "POST", body: { id: "6-2" } },
        { method: "DELETE", address: `${BASE}/api/issues/EA-7/tags/6-1` },
      ]);

      // One unknown name leaves the whole edit unwritten.
      const before = writes().length;
      const refused = yield* api
        .update({ ...target, key: "EA-7", title: "Renamed", labels: ["nope"] })
        .pipe(Effect.flip);
      expect(refused.detail).toBe('YouTrack has no tag named "nope".');
      expect(writes()).toHaveLength(before);
    }),
  );

  it.effect("never comments on a Helpdesk ticket, where its reporter would read it", () =>
    Effect.gen(function* () {
      const { tracker, writes } = fakeYouTrack({
        "GET /issues/BAN-3": () => issue("BAN-3", { project: { projectType: { id: "HELPDESK" } } }),
        "GET /issues/EA-7": () => issue("EA-7"),
        "POST /issues/EA-7/comments": () => ({ id: "4-1" }),
      });
      const api = yield* tracker;
      const ticket = { ...target, scope: "BAN", key: "BAN-3" };
      expect((yield* api.getIssue(ticket)).viewerPermissions.comment).toBe(false);
      const refused = yield* api.comment({ ...ticket, body: "Looking" }).pipe(Effect.flip);
      expect(refused.detail).toContain("Helpdesk");
      expect(writes()).toEqual([]);
      yield* api.comment({ ...target, key: "EA-7", body: "Looking" });
      expect(writes().map((request) => request.body)).toEqual([{ text: "Looking" }]);
    }),
  );
});
