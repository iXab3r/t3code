/**
 * YouTrack Cloud's REST API, signed with the permanent token saved in Settings and sent to the
 * site saved beside it. YouTrack returns only the fields a request names, so each read lists its
 * own. Its refusals are written for people and pass through.
 */
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  IssueTrackerError,
  type IssueTrackerCredential,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import { YOUTRACK_KIND, youTrackContextPath } from "../shared/issueUrl.ts";

const REQUEST_TIMEOUT = "30 seconds";
const PAGE = 100;
/** Pages read of a list that only feeds a picker; past it the list is reported truncated. */
const MAX_PAGES = 5;

const nullish = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const User = Schema.Struct({
  login: Schema.String,
  fullName: nullish(Schema.String),
  avatarUrl: nullish(Schema.String),
});
export type YouTrackUser = typeof User.Type;

const Tag = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: nullish(Schema.Struct({ background: nullish(Schema.String) })),
});
export type YouTrackTag = typeof Tag.Type;

const BundleValue = Schema.Struct({
  name: nullish(Schema.String),
  isResolved: nullish(Schema.Boolean),
  archived: nullish(Schema.Boolean),
});

const CustomField = Schema.Struct({
  $type: Schema.String,
  name: Schema.String,
  /** One bundle element or user, a list of them, or a scalar, by the field's type. */
  value: Schema.optional(Schema.Unknown),
  projectCustomField: nullish(
    Schema.Struct({
      bundle: nullish(
        Schema.Struct({
          values: nullish(Schema.Array(BundleValue)),
          aggregatedUsers: nullish(Schema.Array(User)),
        }),
      ),
    }),
  ),
});
export type YouTrackCustomField = typeof CustomField.Type;

const Issue = Schema.Struct({
  idReadable: Schema.String,
  summary: nullish(Schema.String),
  description: nullish(Schema.String),
  created: Schema.Number,
  updated: Schema.Number,
  resolved: nullish(Schema.Number),
  commentsCount: nullish(Schema.Number),
  reporter: nullish(User),
  tags: nullish(Schema.Array(Tag)),
  customFields: nullish(Schema.Array(CustomField)),
  project: nullish(
    Schema.Struct({ projectType: nullish(Schema.Struct({ id: nullish(Schema.String) })) }),
  ),
});
export type YouTrackIssue = typeof Issue.Type;

const Comment = Schema.Struct({
  id: Schema.String,
  text: nullish(Schema.String),
  created: Schema.Number,
  deleted: nullish(Schema.Boolean),
  author: nullish(User),
});
export type YouTrackComment = typeof Comment.Type;

const Activity = Schema.Struct({
  id: Schema.String,
  timestamp: Schema.Number,
  author: nullish(User),
  category: nullish(Schema.Struct({ id: Schema.String })),
  field: nullish(Schema.Struct({ name: nullish(Schema.String) })),
  added: Schema.optional(Schema.Unknown),
  removed: Schema.optional(Schema.Unknown),
});
export type YouTrackActivity = typeof Activity.Type;

const USER_FIELDS = "login,fullName,avatarUrl";
const TAG_FIELDS = "id,name,color(background)";
export const SUMMARY_FIELDS =
  `idReadable,summary,created,updated,resolved,commentsCount,reporter(${USER_FIELDS}),` +
  `tags(${TAG_FIELDS}),customFields($type,name,value(name,isResolved,${USER_FIELDS}))`;
/** The project's settings are closed to most accounts, but an issue shows what its fields accept. */
const FIELD_CHOICES =
  "customFields($type,name," +
  `value(name,isResolved,${USER_FIELDS}),` +
  `projectCustomField(bundle(values(name,isResolved,archived),aggregatedUsers(${USER_FIELDS}))))`;
export const DETAIL_FIELDS =
  `idReadable,summary,description,created,updated,resolved,commentsCount,reporter(${USER_FIELDS}),` +
  `tags(${TAG_FIELDS}),project(projectType(id)),${FIELD_CHOICES}`;
export const COMMENT_FIELDS = `id,text,created,deleted,author(${USER_FIELDS})`;
export const ACTIVITY_CATEGORIES = "CustomFieldCategory,SummaryCategory,TagsCategory";
export const ACTIVITY_FIELDS =
  `activities(id,timestamp,author(${USER_FIELDS}),category(id),field(name),` +
  "added(name,login,fullName,isResolved),removed(name,login,fullName,isResolved))";

const ErrorBody = Schema.fromJsonString(
  Schema.Struct({
    error_description: nullish(Schema.String),
    error: nullish(Schema.String),
  }),
);
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);

interface YouTrackSite {
  /** The site with its context path, which both its pages and its API start from. */
  readonly base: string;
  readonly token: string;
}

export const fail = (
  operation: string,
  reason: IssueTrackerError["reason"],
  detail: string,
  extra: { readonly retryAt?: number | undefined; readonly cause?: unknown } = {},
) =>
  new IssueTrackerError({
    tracker: YOUTRACK_KIND,
    operation,
    reason,
    detail,
    ...(extra.retryAt === undefined ? {} : { retryAt: extra.retryAt }),
    ...(extra.cause === undefined ? {} : { cause: extra.cause }),
  });

/**
 * `acme`, `acme.youtrack.cloud`, `acme.myjetbrains.com` or any page of the site, as the address
 * requests start from. JetBrains' own https hosts only: the token rides on every request.
 */
export function siteBase(site: string): string | null {
  const trimmed = site.trim();
  const named = /^[a-z0-9-]+$/i.test(trimmed) ? `${trimmed}.youtrack.cloud` : trimmed;
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(named) ? named : `https://${named}`);
  if (url === null || url.protocol !== "https:") return null;
  const context = youTrackContextPath(url.host.toLowerCase());
  return context === null ? null : `${url.origin}${context}`;
}

const toSite = (operation: string, credential: IssueTrackerCredential) => {
  const base = siteBase(credential.fields["site"] ?? "");
  return base === null
    ? Effect.fail(
        fail(
          operation,
          "unauthenticated",
          "Enter the YouTrack Cloud site as yourteam.youtrack.cloud or yourteam.myjetbrains.com.",
        ),
      )
    : Effect.succeed<YouTrackSite>({ base, token: credential.token });
};

function retryAt(value: string | undefined, now: number): number | undefined {
  const seconds = /^\d+$/u.test(value?.trim() ?? "") ? Number(value) : Number.NaN;
  return Number.isSafeInteger(seconds) ? now + seconds * 1_000 : undefined;
}

type Query = Readonly<Record<string, string | number | undefined>>;

export class YouTrackApi extends Context.Service<
  YouTrackApi,
  {
    /** The address issues are linked on. Fails when YouTrack is not connected. */
    readonly base: Effect.Effect<string, IssueTrackerError>;
    /** Takes the credential so it can vet a new one before it is stored. */
    readonly me: (
      credential?: IssueTrackerCredential,
    ) => Effect.Effect<YouTrackUser, IssueTrackerError>;
    readonly projects: (
      credential?: IssueTrackerCredential,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly key: string; readonly name: string }>,
      IssueTrackerError
    >;
    readonly search: (input: {
      readonly query: string;
      readonly skip: number;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<YouTrackIssue>, IssueTrackerError>;
    readonly getSummary: (key: string) => Effect.Effect<YouTrackIssue, IssueTrackerError>;
    /** With the description and what each custom field accepts. */
    readonly getIssue: (key: string) => Effect.Effect<YouTrackIssue, IssueTrackerError>;
    /** Oldest first, as YouTrack keeps them. */
    readonly getComments: (input: {
      readonly key: string;
      readonly skip: number;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<YouTrackComment>, IssueTrackerError>;
    /** Newest first. */
    readonly getActivities: (
      key: string,
    ) => Effect.Effect<ReadonlyArray<YouTrackActivity>, IssueTrackerError>;
    readonly tags: Effect.Effect<
      { readonly items: ReadonlyArray<YouTrackTag>; readonly truncated: boolean },
      IssueTrackerError
    >;
    /** Any issue of the project with what its custom fields accept, or null in an empty project. */
    readonly sampleIssue: (
      project: string,
    ) => Effect.Effect<YouTrackIssue | null, IssueTrackerError>;
    readonly createIssue: (
      body: Record<string, unknown>,
    ) => Effect.Effect<string, IssueTrackerError>;
    readonly updateIssue: (
      key: string,
      body: Record<string, unknown>,
    ) => Effect.Effect<void, IssueTrackerError>;
    readonly addTag: (key: string, tagId: string) => Effect.Effect<void, IssueTrackerError>;
    readonly removeTag: (key: string, tagId: string) => Effect.Effect<void, IssueTrackerError>;
    readonly addComment: (key: string, text: string) => Effect.Effect<void, IssueTrackerError>;
  }
>()("@t3tools/issue-tracker-youtrack/server/YouTrackApi") {}

export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const host = yield* IssueTrackerHost.IssueTrackerHost;

  const storedSite = (operation: string) =>
    host.credentials.get(YOUTRACK_KIND).pipe(
      Effect.flatMap(
        Effect.fromOption(() =>
          fail(operation, "unauthenticated", "YouTrack is not connected on this server."),
        ),
      ),
      Effect.flatMap((credential) => toSite(operation, credential)),
    );

  const refusal = Effect.fn("YouTrackApi.refusal")(function* (
    operation: string,
    response: HttpClientResponse.HttpClientResponse,
  ): Effect.fn.Return<never, IssueTrackerError> {
    const now = yield* Clock.currentTimeMillis;
    const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    const said = Option.match(decodeErrorBody(body), {
      onNone: () => undefined,
      onSome: (error) => error.error_description?.trim() || error.error?.trim() || undefined,
    });
    if (response.status === 429) {
      return yield* fail(operation, "rate-limited", "YouTrack's rate limit was reached.", {
        retryAt: retryAt(response.headers["retry-after"], now),
      });
    }
    if (response.status === 401) {
      return yield* fail(operation, "unauthenticated", "YouTrack rejected the permanent token.");
    }
    if (response.status === 404) {
      return yield* fail(operation, "not-found", said ?? "YouTrack has nothing at that address.");
    }
    return yield* fail(
      operation,
      "failed",
      said ??
        (response.status === 403
          ? "This YouTrack account is not allowed to do that."
          : `YouTrack returned HTTP ${response.status}.`),
    );
  });

  const send = Effect.fn("YouTrackApi.send")(function* <S extends Schema.Top>(
    operation: string,
    schema: S,
    request: {
      readonly method: "GET" | "POST" | "DELETE";
      readonly path: string;
      readonly query?: Query;
      readonly body?: unknown;
      readonly credential?: IssueTrackerCredential | undefined;
    },
  ): Effect.fn.Return<S["Type"], IssueTrackerError, S["DecodingServices"]> {
    yield* Effect.annotateCurrentSpan({ "youtrack.operation": operation });
    const site =
      request.credential === undefined
        ? yield* storedSite(operation)
        : yield* toSite(operation, request.credential);
    const base = HttpClientRequest.make(request.method)(`${site.base}/api${request.path}`, {
      urlParams: Object.entries(request.query ?? {}).flatMap(([key, value]) =>
        value === undefined ? [] : [[key, String(value)] as const],
      ),
    }).pipe(HttpClientRequest.acceptJson, HttpClientRequest.bearerToken(site.token));
    const unreachable = (cause: unknown) =>
      fail(operation, "failed", "YouTrack could not be reached.", { cause });
    // The deadline covers the body too: a site can send its headers and then stall.
    return yield* Effect.gen(function* () {
      const response = yield* httpClient
        .execute(
          request.body === undefined
            ? base
            : base.pipe(HttpClientRequest.bodyJsonUnsafe(request.body)),
        )
        .pipe(Effect.mapError(unreachable));
      if (response.status < 200 || response.status >= 300) {
        return yield* refusal(operation, response);
      }
      // A delete answers 200 with no body.
      if (request.method === "DELETE") return undefined as S["Type"];
      return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError((cause) =>
          fail(operation, "failed", "YouTrack returned an unexpected body.", { cause }),
        ),
      );
    }).pipe(
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError((error) => (Cause.isTimeoutError(error) ? unreachable(error) : error)),
    );
  });

  const paged = Effect.fn("YouTrackApi.paged")(function* <A>(
    read: (skip: number) => Effect.Effect<ReadonlyArray<A>, IssueTrackerError>,
  ): Effect.fn.Return<
    { readonly items: ReadonlyArray<A>; readonly truncated: boolean },
    IssueTrackerError
  > {
    const items: A[] = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const batch = yield* read(page * PAGE);
      items.push(...batch);
      if (batch.length < PAGE) return { items, truncated: false };
    }
    return { items, truncated: true };
  });

  const issuePath = (key: string) => `/issues/${encodeURIComponent(key)}`;

  const searchFor = (
    operation: string,
    input: { readonly query: string; readonly skip: number; readonly limit: number },
    fields: string,
  ) =>
    send(operation, Schema.Array(Issue), {
      method: "GET",
      path: "/issues",
      query: { query: input.query, fields, $skip: input.skip, $top: input.limit },
    });

  const me: YouTrackApi["Service"]["me"] = (credential) =>
    send("me", User, {
      method: "GET",
      path: "/users/me",
      query: { fields: USER_FIELDS },
      credential,
    });

  const projects: YouTrackApi["Service"]["projects"] = (credential) =>
    paged((skip) =>
      send(
        "projects",
        Schema.Array(
          Schema.Struct({
            shortName: Schema.String,
            name: Schema.String,
            archived: nullish(Schema.Boolean),
          }),
        ),
        {
          method: "GET",
          path: "/admin/projects",
          query: { fields: "shortName,name,archived", $skip: skip, $top: PAGE },
          credential,
        },
      ),
    ).pipe(
      Effect.map(({ items }) =>
        items.flatMap((project) =>
          project.archived === true ? [] : [{ key: project.shortName, name: project.name }],
        ),
      ),
    );

  const getActivities: YouTrackApi["Service"]["getActivities"] = (key) =>
    send("getActivities", Schema.Struct({ activities: nullish(Schema.Array(Activity)) }), {
      method: "GET",
      path: `${issuePath(key)}/activitiesPage`,
      query: { categories: ACTIVITY_CATEGORIES, reverse: "true", fields: ACTIVITY_FIELDS },
    }).pipe(Effect.map((page) => page.activities ?? []));

  const search: YouTrackApi["Service"]["search"] = (input) =>
    searchFor("search", input, SUMMARY_FIELDS);

  const getSummary: YouTrackApi["Service"]["getSummary"] = (key) =>
    send("getSummary", Issue, {
      method: "GET",
      path: issuePath(key),
      query: { fields: SUMMARY_FIELDS },
    });

  const getIssue: YouTrackApi["Service"]["getIssue"] = (key) =>
    send("getIssue", Issue, {
      method: "GET",
      path: issuePath(key),
      query: { fields: DETAIL_FIELDS },
    });

  const getComments: YouTrackApi["Service"]["getComments"] = (input) =>
    send("getComments", Schema.Array(Comment), {
      method: "GET",
      path: `${issuePath(input.key)}/comments`,
      query: { fields: COMMENT_FIELDS, $skip: input.skip, $top: input.limit },
    });

  const tags: YouTrackApi["Service"]["tags"] = paged((skip) =>
    send("tags", Schema.Array(Tag), {
      method: "GET",
      path: "/tags",
      query: { fields: TAG_FIELDS, $skip: skip, $top: PAGE },
    }),
  );

  const sampleIssue: YouTrackApi["Service"]["sampleIssue"] = (project) =>
    searchFor(
      "sampleIssue",
      { query: `project: {${project}} sort by: updated desc`, skip: 0, limit: 1 },
      `idReadable,created,updated,${FIELD_CHOICES}`,
    ).pipe(Effect.map(([issue]) => issue ?? null));

  const createIssue: YouTrackApi["Service"]["createIssue"] = (body) =>
    send("createIssue", Schema.Struct({ idReadable: Schema.String }), {
      method: "POST",
      path: "/issues",
      query: { fields: "idReadable" },
      body,
    }).pipe(Effect.map((issue) => issue.idReadable));

  const updateIssue: YouTrackApi["Service"]["updateIssue"] = (key, body) =>
    send("updateIssue", Schema.Unknown, { method: "POST", path: issuePath(key), body }).pipe(
      Effect.asVoid,
    );

  const addTag: YouTrackApi["Service"]["addTag"] = (key, tagId) =>
    send("addTag", Schema.Unknown, {
      method: "POST",
      path: `${issuePath(key)}/tags`,
      body: { id: tagId },
    }).pipe(Effect.asVoid);

  const removeTag: YouTrackApi["Service"]["removeTag"] = (key, tagId) =>
    send("removeTag", Schema.Void, {
      method: "DELETE",
      path: `${issuePath(key)}/tags/${encodeURIComponent(tagId)}`,
    });

  const addComment: YouTrackApi["Service"]["addComment"] = (key, text) =>
    send("addComment", Schema.Unknown, {
      method: "POST",
      path: `${issuePath(key)}/comments`,
      body: { text },
    }).pipe(Effect.asVoid);

  return YouTrackApi.of({
    base: storedSite("base").pipe(Effect.map((site) => site.base)),
    me,
    projects,
    search,
    getSummary,
    getIssue,
    getComments,
    getActivities,
    tags,
    sampleIssue,
    createIssue,
    updateIssue,
    addTag,
    removeTag,
    addComment,
  });
});

export const layer = Layer.effect(YouTrackApi, make);
