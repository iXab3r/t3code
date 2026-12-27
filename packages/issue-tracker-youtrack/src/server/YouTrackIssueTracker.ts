/**
 * YouTrack Cloud as an issue tracker. A scope is a project's short name (`EA`) and an issue key
 * its readable id (`EA-123`). States, assignees and most else are custom fields each project
 * configures; this reads the ones named State and Assignee, which new projects start with.
 */
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type {
  IssueActor,
  IssueCapabilities,
  IssueComment,
  IssueEvent,
  IssueInvolvement,
  IssueState,
  StandaloneIssueTrackerDescriptor,
} from "@t3tools/contracts/issue";
import type {
  StandaloneIssueTrackerApi,
  TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";

import { YOUTRACK_HOST, YOUTRACK_KIND, parseYouTrackIssueUrl } from "../shared/issueUrl.ts";
import * as YouTrackApi from "./YouTrackApi.ts";

const DESCRIPTOR: StandaloneIssueTrackerDescriptor = {
  tracker: YOUTRACK_KIND,
  displayName: "YouTrack",
  host: YOUTRACK_HOST,
  scopeNoun: "project",
  credential: {
    label: "Permanent token",
    helpUrl: "https://www.jetbrains.com/help/youtrack/cloud/manage-permanent-token.html",
    fields: [{ key: "site", label: "Site", placeholder: "yourteam.youtrack.cloud" }],
  },
};

const CAPABILITIES: IssueCapabilities = {
  create: true,
  edit: true,
  comment: true,
  labels: true,
  assignees: true,
  reactions: false,
  templates: false,
  linkedPullRequests: false,
  events: true,
  search: true,
};

const COMMENTS_PAGE = 50;
const HELPDESK = "HELPDESK";

const iso = (epochMillis: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMillis));

/** The parts of a custom field value, or of a change to one, that this adapter shows. */
interface NamedValue {
  readonly name?: string | null | undefined;
  readonly login?: string | null | undefined;
  readonly fullName?: string | null | undefined;
  readonly avatarUrl?: string | null | undefined;
  readonly isResolved?: boolean | null | undefined;
}

/** A single value, a list or nothing, as the list of its objects. */
const namedValues = (value: unknown): ReadonlyArray<NamedValue> =>
  (Array.isArray(value) ? value : [value]).filter(
    (item): item is NamedValue => typeof item === "object" && item !== null,
  );

const fieldNamed = (issue: YouTrackApi.YouTrackIssue, name: string) =>
  issue.customFields?.find((field) => field.name.toLowerCase() === name);

const isUserField = (field: YouTrackApi.YouTrackCustomField | undefined) =>
  field?.$type === "SingleUserIssueCustomField" || field?.$type === "MultiUserIssueCustomField";

const toActor = (
  user: { readonly login: string } & Omit<NamedValue, "login">,
  base: string,
): IssueActor => ({
  login: user.login,
  name: user.fullName?.trim() || null,
  // Avatars come as paths on the site.
  avatarUrl: user.avatarUrl ? (URL.parse(user.avatarUrl, base)?.href ?? null) : null,
});

/** White is what YouTrack gives a tag nobody colored. */
const tagColor = ({ color }: YouTrackApi.YouTrackTag) =>
  color?.background == null || /^#fff(?:fff)?$/iu.test(color.background) ? null : color.background;

/** `#Unresolved` and the closed date follow `resolved`, so the category does too. */
function toState(issue: YouTrackApi.YouTrackIssue): IssueState {
  const closed = issue.resolved != null;
  const name = namedValues(fieldNamed(issue, "state")?.value)[0]?.name?.trim();
  return { category: closed ? "closed" : "open", name: name || (closed ? "Resolved" : "Open") };
}

/** Every state the project offers, in its own order. A state machine offers moves, not states. */
function toStates(issue: YouTrackApi.YouTrackIssue): IssueState[] {
  const field = fieldNamed(issue, "state");
  if (field?.$type !== "StateIssueCustomField") return [];
  return (field.projectCustomField?.bundle?.values ?? []).flatMap((value) => {
    const name = value.name?.trim();
    return name && value.archived !== true
      ? [{ category: value.isResolved === true ? "closed" : "open", name } as const]
      : [];
  });
}

function toSummary(issue: YouTrackApi.YouTrackIssue, base: string): TrackerIssueSummary {
  return {
    key: issue.idReadable,
    displayKey: issue.idReadable,
    title: issue.summary?.trim() || issue.idReadable,
    url: `${base}/issue/${issue.idReadable}`,
    author: issue.reporter == null ? null : toActor(issue.reporter, base),
    state: toState(issue),
    createdAt: iso(issue.created),
    updatedAt: iso(issue.updated),
    closedAt: issue.resolved == null ? null : iso(issue.resolved),
    assignees: namedValues(fieldNamed(issue, "assignee")?.value).flatMap((user) =>
      user.login ? [toActor({ ...user, login: user.login }, base)] : [],
    ),
    labels: (issue.tags ?? []).flatMap((tag) =>
      tag.name.trim() ? [{ name: tag.name, color: tagColor(tag) }] : [],
    ),
    commentCount: issue.commentsCount ?? 0,
  };
}

const toComments = (
  comments: ReadonlyArray<YouTrackApi.YouTrackComment>,
  issueUrl: string,
  base: string,
): IssueComment[] =>
  comments
    .filter((comment) => comment.deleted !== true)
    .map((comment) => ({
      id: comment.id,
      author: comment.author == null ? null : toActor(comment.author, base),
      body: comment.text ?? "",
      createdAt: iso(comment.created),
      url: `${issueUrl}#focus=Comments-${comment.id}.0-0`,
    }))
    .toReversed();

function toEvents(
  activities: ReadonlyArray<YouTrackApi.YouTrackActivity>,
  base: string,
): IssueEvent[] {
  return activities.toReversed().flatMap((activity) => {
    const added = namedValues(activity.added);
    const removed = namedValues(activity.removed);
    const event = (kind: IssueEvent["kind"], detail: string | null | undefined, suffix = "") => ({
      id: `${activity.id}${suffix}`,
      kind,
      actor: activity.author == null ? null : toActor(activity.author, base),
      createdAt: iso(activity.timestamp),
      detail: detail?.trim() || null,
    });
    switch (activity.category?.id) {
      case "SummaryCategory":
        return typeof activity.added === "string" ? [event("renamed", activity.added)] : [];
      case "TagsCategory":
        return [
          ...added.map((tag, index) => event("labeled", tag.name, `:+${index}`)),
          ...removed.map((tag, index) => event("unlabeled", tag.name, `:-${index}`)),
        ];
      case "CustomFieldCategory":
        switch (activity.field?.name?.toLowerCase()) {
          case "state": {
            const [to] = added;
            if (to === undefined) return [];
            const was = removed[0]?.isResolved === true;
            const now = to.isResolved === true;
            return [event(was === now ? "state-changed" : now ? "closed" : "reopened", to.name)];
          }
          case "assignee":
            return [
              ...removed.map((user, index) =>
                event("unassigned", user.fullName ?? user.login, `:-${index}`),
              ),
              ...added.map((user, index) =>
                event("assigned", user.fullName ?? user.login, `:+${index}`),
              ),
            ];
        }
    }
    return [];
  });
}

/** A value in YouTrack's query language. Braces hold spaces and cannot themselves be escaped. */
const braced = (value: string) => `{${value.replace(/[{}]/gu, " ").trim()}}`;

/**
 * Text as plain search words. YouTrack refuses a whole query over punctuation it reads as syntax,
 * and a bare `or` or a pasted `project:` would list issues outside the bound project.
 */
const searchWords = (query: string) =>
  query
    .replace(/[^\p{L}\p{M}\p{N}_.\s-]/gu, " ")
    .split(/\s+/u)
    .map((word) => word.replace(/^[-.]+|[-.]+$/gu, ""))
    .filter((word) => word.length > 0 && !/^(?:and|or|not)$/iu.test(word))
    .join(" ");

function involvementClause(involvement: IssueInvolvement): string | null {
  switch (involvement) {
    case "assigned":
      return "for: me";
    case "authored":
      return "by: me";
    case "mentioned":
      return "mentions: me";
    case "all":
      return null;
  }
}

const sameText = (a: string | null | undefined, b: string) =>
  a != null && a.trim().toLowerCase() === b.trim().toLowerCase();

export const make: Effect.Effect<StandaloneIssueTrackerApi, never, YouTrackApi.YouTrackApi> =
  Effect.gen(function* () {
    const youTrack = yield* YouTrackApi.YouTrackApi;

    const projectKey = (scope: string) => scope.trim().toUpperCase();

    const requireKey = (operation: string, key: string) => {
      const trimmed = key.trim().toUpperCase();
      return /^[A-Z][A-Z0-9_]*-[1-9]\d*$/u.test(trimmed)
        ? Effect.succeed(trimmed)
        : Effect.fail(
            YouTrackApi.fail(
              operation,
              "not-found",
              "YouTrack has no issue by that key, or this account cannot see it.",
            ),
          );
    };

    /** The key a write names, refused unless it is one of the bound project's. */
    const requireProjectKey = Effect.fn("YouTrackIssueTracker.requireProjectKey")(function* (
      operation: string,
      input: { readonly scope: string; readonly key: string },
    ) {
      const key = yield* requireKey(operation, input.key);
      const project = projectKey(input.scope);
      if (!key.startsWith(`${project}-`)) {
        return yield* YouTrackApi.fail(
          operation,
          "failed",
          `${key} does not belong to YouTrack project ${project}.`,
        );
      }
      return key;
    });

    /** The project's Assignee field set to the people a client named by login or full name. */
    const assigneeField = Effect.fn("YouTrackIssueTracker.assigneeField")(function* (
      operation: string,
      issue: YouTrackApi.YouTrackIssue | null,
      assignees: ReadonlyArray<string>,
    ) {
      const field = issue === null ? undefined : fieldNamed(issue, "assignee");
      if (field === undefined || !isUserField(field)) {
        return yield* YouTrackApi.fail(
          operation,
          "failed",
          "This YouTrack project has no Assignee field to set.",
        );
      }
      const multiple = field.$type === "MultiUserIssueCustomField";
      if (!multiple && assignees.length > 1) {
        return yield* YouTrackApi.fail(
          operation,
          "failed",
          "An issue in this YouTrack project has one assignee at most.",
        );
      }
      const people = field.projectCustomField?.bundle?.aggregatedUsers ?? [];
      const users = yield* Effect.forEach(assignees, (named) => {
        const found =
          people.find((user) => sameText(user.login, named)) ??
          people.find((user) => sameText(user.fullName, named));
        return found === undefined
          ? Effect.fail(
              YouTrackApi.fail(
                operation,
                "failed",
                `"${named}" cannot be assigned issues in this YouTrack project.`,
              ),
            )
          : Effect.succeed({ login: found.login });
      });
      return {
        $type: field.$type,
        name: field.name,
        value: multiple ? users : (users[0] ?? null),
      };
    });

    const tagsNamed = Effect.fn("YouTrackIssueTracker.tagsNamed")(function* (
      operation: string,
      names: ReadonlyArray<string>,
    ) {
      if (names.length === 0) return [];
      const { items } = yield* youTrack.tags;
      return yield* Effect.forEach(names, (name) => {
        const tag = items.find((candidate) => sameText(candidate.name, name));
        return tag === undefined
          ? Effect.fail(
              YouTrackApi.fail(operation, "failed", `YouTrack has no tag named "${name}".`),
            )
          : Effect.succeed(tag);
      });
    });

    const api: StandaloneIssueTrackerApi = {
      kind: YOUTRACK_KIND,
      capabilities: CAPABILITIES,
      standalone: DESCRIPTOR,
      parseIssueUrl: parseYouTrackIssueUrl,

      probeCredential: (credential) =>
        Effect.all([youTrack.me(credential), youTrack.projects(credential)], {
          concurrency: 2,
        }).pipe(
          Effect.map(([me, projects]) => ({
            account: me.fullName?.trim() || me.login,
            workspace: URL.parse(YouTrackApi.siteBase(credential.fields["site"] ?? "") ?? "")?.host,
            scopes: projects.filter((project) => project.key.trim() && project.name.trim()),
          })),
        ),

      getViewer: () => youTrack.me().pipe(Effect.map((me) => me.login)),

      listIssues: Effect.fn("YouTrackIssueTracker.listIssues")(function* (input) {
        const project = projectKey(input.scope);
        const base = yield* youTrack.base;
        const skip = /^\d+$/u.test(input.cursor ?? "") ? Number(input.cursor) : 0;
        const words = input.query === undefined ? "" : searchWords(input.query);
        const clauses = [
          `project: ${braced(project)}`,
          input.state === "all" ? null : input.state === "closed" ? "#Resolved" : "#Unresolved",
          involvementClause(input.involvement),
          input.assignee === undefined ? null : `Assignee: ${braced(input.assignee)}`,
          ...(input.labels ?? []).map((label) => `tag: ${braced(label)}`),
          words || null,
          `sort by: ${input.sort} desc`,
        ].filter((clause) => clause !== null);
        // `EA-12`, `#12` or `12` also asks for that one issue of this project.
        const reference = new RegExp(`^(?:${project}-|#)?([1-9]\\d*)$`, "iu").exec(
          input.query?.trim() ?? "",
        );
        const [found, named] = yield* Effect.all(
          [
            youTrack.search({ query: clauses.join(" "), skip, limit: input.limit }),
            reference === null || skip > 0
              ? Effect.succeed(null)
              : youTrack
                  .getSummary(`${project}-${reference[1]}`)
                  .pipe(Effect.orElseSucceed(() => null)),
          ],
          { concurrency: 2 },
        );
        const issues =
          named === null || found.some((issue) => issue.idReadable === named.idReadable)
            ? found
            : [named, ...found];
        return {
          items: issues.map((issue) => toSummary(issue, base)),
          nextCursor: found.length < input.limit ? null : String(skip + found.length),
        };
      }),

      getIssueSummaries: Effect.fn("YouTrackIssueTracker.getIssueSummaries")(function* (input) {
        const base = yield* youTrack.base;
        const keys = yield* Effect.forEach(input.keys, (key) =>
          requireKey("getIssueSummaries", key),
        );
        const issues = yield* youTrack
          .search({ query: `issue ID: ${keys.join(", ")}`, skip: 0, limit: keys.length })
          .pipe(
            // YouTrack refuses the whole query over one key that names no issue.
            Effect.catchIf(
              (error) => error.reason === "failed",
              () =>
                Effect.forEach(
                  keys,
                  (key) =>
                    youTrack.getSummary(key).pipe(
                      Effect.map((issue) => [issue]),
                      Effect.catchIf(
                        (error) => error.reason === "not-found",
                        () => Effect.succeed([]),
                      ),
                    ),
                  { concurrency: 4 },
                ).pipe(Effect.map((found) => found.flat())),
            ),
          );
        return issues.map((issue) => toSummary(issue, base));
      }),

      getIssue: Effect.fn("YouTrackIssueTracker.getIssue")(function* (input) {
        const key = yield* requireKey("getIssue", input.key);
        const [base, issue, activities, me] = yield* Effect.all(
          [
            youTrack.base,
            youTrack.getIssue(key),
            input.brief === true
              ? Effect.succeed([])
              : youTrack.getActivities(key).pipe(Effect.orElseSucceed(() => [])),
            youTrack.me().pipe(Effect.orElseSucceed(() => null)),
          ],
          { concurrency: 4 },
        );
        const summary = toSummary(issue, base);
        // Comments come oldest first, so the newest page starts this far in.
        const skip = Math.max(0, summary.commentCount - COMMENTS_PAGE);
        const comments = yield* youTrack
          .getComments({ key, skip, limit: COMMENTS_PAGE })
          .pipe(Effect.orElseSucceed(() => null));
        const states = toStates(issue);
        return {
          ...summary,
          body: issue.description ?? "",
          viewer: me?.login ?? null,
          viewerPermissions: {
            setState: states.length > 0,
            // A customer reads a Helpdesk ticket's comments, and nothing here can mark one internal.
            comment: issue.project?.projectType?.id !== HELPDESK,
            edit: true,
            labels: true,
            assignees: isUserField(fieldNamed(issue, "assignee")),
          },
          states,
          comments: toComments(comments ?? [], summary.url, base),
          ...(comments === null ? { commentsUnavailable: true } : {}),
          commentsCursor: comments !== null && skip > 0 ? String(skip) : null,
          events: toEvents(activities, base),
          linkedPullRequests: [],
        };
      }),

      getIssueLink: Effect.fn("YouTrackIssueTracker.getIssueLink")(function* (input) {
        const key = yield* requireKey("getIssueLink", input.key);
        const [base, issue] = yield* Effect.all([youTrack.base, youTrack.getSummary(key)]);
        const { title, url, displayKey } = toSummary(issue, base);
        return { title, url, displayKey };
      }),

      getComments: Effect.fn("YouTrackIssueTracker.getComments")(function* (input) {
        const key = yield* requireKey("getComments", input.key);
        // The cursor is how many older comments are still unread.
        const older = /^\d+$/u.test(input.cursor) ? Number(input.cursor) : 0;
        const skip = Math.max(0, older - COMMENTS_PAGE);
        const [base, comments] = yield* Effect.all([
          youTrack.base,
          older === 0
            ? Effect.succeed([])
            : youTrack.getComments({ key, skip, limit: older - skip }),
        ]);
        return {
          comments: toComments(comments, `${base}/issue/${key}`, base),
          nextCursor: skip > 0 ? String(skip) : null,
        };
      }),

      create: Effect.fn("YouTrackIssueTracker.create")(function* (input) {
        const project = projectKey(input.scope);
        const [base, tags, assignee] = yield* Effect.all([
          youTrack.base,
          tagsNamed("create", input.labels),
          input.assignees.length === 0
            ? Effect.succeed(null)
            : youTrack
                .sampleIssue(project)
                .pipe(Effect.flatMap((issue) => assigneeField("create", issue, input.assignees))),
        ]);
        const key = yield* youTrack.createIssue({
          project: { shortName: project },
          summary: input.title,
          ...(input.body.trim().length === 0 ? {} : { description: input.body }),
          ...(tags.length === 0 ? {} : { tags: tags.map(({ id }) => ({ id })) }),
          ...(assignee === null ? {} : { customFields: [assignee] }),
        });
        return { key, displayKey: key, url: `${base}/issue/${key}` };
      }),

      comment: Effect.fn("YouTrackIssueTracker.comment")(function* (input) {
        const key = yield* requireProjectKey("comment", input);
        const issue = yield* youTrack.getIssue(key);
        if (issue.project?.projectType?.id === HELPDESK) {
          return yield* YouTrackApi.fail(
            "comment",
            "failed",
            `${key} is a Helpdesk ticket, so its reporter would read this comment. Reply in YouTrack.`,
          );
        }
        yield* youTrack.addComment(key, input.body);
      }),

      update: Effect.fn("YouTrackIssueTracker.update")(function* (input) {
        const key = yield* requireProjectKey("update", input);
        const current =
          input.assignees === undefined && input.labels === undefined
            ? null
            : yield* youTrack.getIssue(key);
        // Names are resolved before anything is written, so a typo changes nothing.
        const tags = input.labels === undefined ? null : yield* tagsNamed("update", input.labels);
        const fields = {
          ...(input.title === undefined ? {} : { summary: input.title }),
          ...(input.body === undefined ? {} : { description: input.body }),
          ...(input.assignees === undefined
            ? {}
            : { customFields: [yield* assigneeField("update", current, input.assignees)] }),
        };
        if (Object.keys(fields).length > 0) yield* youTrack.updateIssue(key, fields);
        if (tags === null) return;
        const before = new Set(current?.tags?.map((tag) => tag.id));
        const after = new Set(tags.map((tag) => tag.id));
        yield* Effect.forEach(after.difference(before), (id) => youTrack.addTag(key, id));
        yield* Effect.forEach(before.difference(after), (id) => youTrack.removeTag(key, id));
      }),

      setState: Effect.fn("YouTrackIssueTracker.setState")(function* (input) {
        const key = yield* requireProjectKey("setState", input);
        const issue = yield* youTrack.getIssue(key);
        const field = fieldNamed(issue, "state");
        if (field?.$type !== "StateIssueCustomField") {
          return yield* YouTrackApi.fail(
            "setState",
            "failed",
            "This YouTrack project moves issues through a workflow. Change the state in YouTrack.",
          );
        }
        const wanted = toStates(issue).find((state) => sameText(state.name, input.state));
        if (wanted === undefined) {
          return yield* YouTrackApi.fail(
            "setState",
            "failed",
            `This YouTrack project has no state named "${input.state}".`,
          );
        }
        if (toState(issue).name === wanted.name) return;
        yield* youTrack.updateIssue(key, {
          customFields: [{ $type: field.$type, name: field.name, value: { name: wanted.name } }],
        });
      }),

      listCandidates: Effect.fn("YouTrackIssueTracker.listCandidates")(function* (input) {
        const [base, tags, sample] = yield* Effect.all(
          [youTrack.base, youTrack.tags, youTrack.sampleIssue(projectKey(input.scope))],
          { concurrency: 3 },
        );
        const field = sample === null ? undefined : fieldNamed(sample, "assignee");
        return {
          labels: tags.items.flatMap((tag) =>
            tag.name.trim() ? [{ name: tag.name, color: tagColor(tag), description: null }] : [],
          ),
          assignees: (field?.projectCustomField?.bundle?.aggregatedUsers ?? []).map((user) => ({
            ...toActor(user, base),
            id: user.login,
          })),
          truncated: tags.truncated,
        };
      }),
    };
    return api;
  });
