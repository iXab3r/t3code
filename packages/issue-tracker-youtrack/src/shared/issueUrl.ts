import { IssueTrackerKind } from "@t3tools/contracts/issue";

export const YOUTRACK_KIND = IssueTrackerKind.make("youtrack");
/** Every YouTrack Cloud site; the one a server reads is part of the saved credential. */
export const YOUTRACK_HOST = "youtrack.cloud";

/** Where a cloud site keeps YouTrack: older `myjetbrains.com` sites serve it under `/youtrack`. */
export function youTrackContextPath(hostname: string): "" | "/youtrack" | null {
  if (/^[a-z0-9-]+\.youtrack\.cloud$/.test(hostname)) return "";
  if (/^[a-z0-9-]+\.myjetbrains\.com$/.test(hostname)) return "/youtrack";
  return null;
}

/** `https://<site>/issue/<PROJECT>-<n>[/<slug>]`, keeping the site as the workspace. */
export function parseYouTrackIssueUrl(url: URL) {
  const workspace = url.host.toLowerCase();
  const context = youTrackContextPath(workspace);
  if (url.protocol !== "https:" || context === null) return null;
  if (!url.pathname.startsWith(`${context}/issue/`)) return null;
  const key = url.pathname.slice(`${context}/issue/`.length).split("/")[0]!;
  const scope = /^([A-Za-z][A-Za-z0-9_]*)-[1-9][0-9]*$/.exec(key)?.[1];
  return scope === undefined ? null : { host: YOUTRACK_HOST, workspace, scope, key };
}
