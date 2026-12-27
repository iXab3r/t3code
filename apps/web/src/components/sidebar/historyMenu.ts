import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { truncate } from "@t3tools/shared/String";
import * as Schema from "effect/Schema";
import { getMessages, msg } from "gt-react";

import { useComposerDraftStore } from "../../composerDraftStore";
import type { MessageResolver } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import type { HistoryDirection } from "../../navigationHistory";
import type { AppRouter } from "../../router";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readProject, readThreadShell } from "../../state/entities";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { resolveActiveThreadRouteRef, resolveThreadRouteTarget } from "../../threadRoutes";
import { settingsBreadcrumbLabel } from "../settings/SettingsBreadcrumb";
import { isShellLessPage, readDismissedAppModalEntryKeys } from "./mainAppLocation";

const isEnvironmentId = Schema.is(EnvironmentId);
const isThreadId = Schema.is(ThreadId);

function threadLabel(m: MessageResolver, title?: string, project?: string) {
  const name = truncate(title?.trim().replace(/\s+/g, " ") ?? "", 72) || m(msg("Untitled thread"));
  return project ? `${name} · ${truncate(project.replace(/\s+/g, " "), 30)}` : name;
}

function historyLabel(m: MessageResolver, router: AppRouter, url: string) {
  // Electron uses hash routing. Query strings and citation fragments are not page names.
  const path = new URL(url).hash.slice(1).split(/[?#]/, 1)[0]?.replace(/\/+$/, "") || "/";
  if (isShellLessPage(path)) return null;
  switch (path) {
    case "/":
      return m(msg("Home"));
    case "/welcome":
      return m(msg("Welcome"));
    case "/new":
      return m(msg("New thread"));
    case "/usage":
      return m(msg("Usage"));
    case "/workflows":
      return m(msg("Workflows"));
    case "/issues":
      return m(msg({ context: "sidebar link to the list of issues" })`Issues`);
    case "/pull-requests":
      return m(msg("Pull requests"));
  }
  if (path === "/settings" || path.startsWith("/settings/")) {
    const section = settingsBreadcrumbLabel(path);
    const settings = m(msg("Settings"));
    return section ? `${settings} › ${m(section)}` : settings;
  }
  const { routeParams } = router.getMatchedRoutes(path);
  const { viaEnvironmentId, linkedEnvironmentId, linkedThreadId } = routeParams;
  if (
    isEnvironmentId(viaEnvironmentId) &&
    isEnvironmentId(linkedEnvironmentId) &&
    isThreadId(linkedThreadId)
  ) {
    const view = appAtomRegistry.get(
      peerLinkEnvironment.lastThreadView({
        environmentId: viaEnvironmentId,
        input: { environmentId: linkedEnvironmentId, threadId: linkedThreadId },
      }),
    );
    return threadLabel(m, view?.thread.projection?.thread.title ?? m(msg("Linked thread")));
  }
  const target = resolveThreadRouteTarget(routeParams);
  if (!target) return null;
  const drafts = useComposerDraftStore.getState();
  const draft = target.kind === "draft" ? drafts.getDraftSession(target.draftId) : null;
  const ref = resolveActiveThreadRouteRef(
    target,
    draft,
    target.kind === "draft" ? drafts.getPromotedDraftRedirect(target.draftId) : null,
  );
  const thread = ref ? readThreadShell(ref) : null;
  const owner = thread ?? draft;
  const project = owner && readProject(scopeProjectRef(owner.environmentId, owner.projectId));
  return threadLabel(
    m,
    ref ? thread?.title : m(msg("Unsent draft")),
    project?.isScratch ? undefined : project?.title,
  );
}

export async function showHistoryMenu(
  router: AppRouter,
  direction: HistoryDirection,
  position: { x: number; y: number },
  source: ContextMenuSource,
) {
  const current = window.navigation.currentEntry;
  if (!current) return;
  const entries = window.navigation.entries();
  const stops =
    direction === "back"
      ? entries.slice(0, current.index).reverse()
      : entries.slice(current.index + 1);
  const m = await getMessages();
  const dismissed = new Set(readDismissedAppModalEntryKeys());
  const items = stops.flatMap((entry) => {
    if (!entry.url || dismissed.has(entry.id)) return [];
    const label = historyLabel(m, router, entry.url);
    return label ? [{ id: entry.id, label }] : [];
  });
  if (!items.length) return;
  const selected = await ensureLocalApi().contextMenu.show(items, position, source);
  if (!selected || window.navigation.currentEntry !== current) return;
  const target = stops.find((entry) => entry.id === selected);
  if (target && target.index >= 0) router.history.go(target.index - current.index);
}
