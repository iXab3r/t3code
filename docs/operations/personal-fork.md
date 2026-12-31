# Personal Edition by Xab3r

This is [iXab3r/t3code](https://github.com/iXab3r/t3code), a personal fork of
[pingdotgg/t3code](https://github.com/pingdotgg/t3code). The personal edition keeps
upstream T3 Code plus personal patches and publishes its own desktop updates.

## Branches and PR targets

- `main` is the fork's default, integration, and release branch: upstream plus
  personal changes, including branding, update URLs, and release scripts.
  Visitors see this branch and its README by default.
- `upstream` mirrors `pingdotgg/t3code:main` exactly. It contains no fork changes
  or pending contribution candidates. The Git remote named `upstream` still points
  to `pingdotgg/t3code`; its `upstream/main` ref is distinct from our `origin/upstream` branch.
- Start fork topic branches from `origin/main`, use the `bugfix/` prefix by default,
  and target PRs at `iXab3r/t3code:main`.
- Start upstream contribution branches from `origin/upstream` or `upstream/main`.
  Review their diff against `upstream/main` before opening a PR to
  `pingdotgg/t3code:main`. An optional review PR here targets `upstream`; do not
  merge it into the mirror until the change has landed upstream.
- Never merge our `main` into `upstream` or base an upstream contribution on our
  `main`. If a fix was discovered in the fork, cherry-pick only that focused change
  onto a clean upstream contribution branch.

Update the clean mirror, then periodically merge it into our `main`, resolving
conflicts while preserving fork changes. Do not reset or force-push away fork work.

From a clean checkout:

```sh
git fetch upstream main
git push origin refs/remotes/upstream/main:refs/heads/upstream
git fetch origin main upstream
git switch -c bugfix/upstream-sync origin/main
git merge origin/upstream
# Resolve conflicts and verify. Push the topic branch; target our main if a PR is requested.
```

### Merge hotspots

Fork patches that touch upstream code conflict on most syncs. On each conflict,
check whether upstream now covers the behavior; if it does, drop our patch instead
of re-merging it.

- **Unread badges until viewed** (`9207d25fd6`, `39dcb5cfe8`):
  `apps/web/src/components/ThreadNotificationCoordinator.tsx`, its badge browser
  test, and `apps/desktop/src/ipc/methods/notificationBadge.ts` with its test.
  Upstream clears the badge on any window focus and has no "viewed" notion; we keep
  an unread tag per thread until it is visited and skip disabled environments.
  Keep upstream's new notification state fields and layer our `unreadTag` on top.
  Upstream's `badged` set holds alerts that still count; ours adds unread threads to it.
  Obsolete once upstream tracks unread completions itself. The costliest patch.
- **Provider CLI choice in app updates** (`e602c954ad`):
  `apps/web/src/components/sidebar/SidebarUpdatePill.tsx` and
  `useUpdateEverything.ts`. Upstream always includes provider updates. Combine
  with upstream's dialog changes rather than picking a side.
- **Desktop launch check flags**: `scripts/smoke-desktop-app.ts` keeps
  `--step-timeout-seconds` and `--electron-arg` for ARM64 checks under QEMU;
  upstream adds its own flags in the same block. Take both.
- **Windows packaging on our agents**: `scripts/build-desktop-artifact.ts`. Server ASAR
  unpack globs are anchored at the source directory, because Vivarium stages under
  `builds\.inputs` and asar's `**` does not cross dot directories. The payload budget
  ignores `resources/server-compile-cache`: upstream packages Windows on other hosts,
  which skip that cache, while our native build writes one file per bundle chunk.
  Keep upstream's limit; the over-budget error lists the payload files.
- **Self-signed macOS builds**: `scripts/build-desktop-artifact.ts` swaps in
  `scripts/personal-release/sign-macos.mjs` when `T3CODE_MACOS_SELF_SIGN_IDENTITY` is
  set. electron-builder only finds trusted identities, so the hook replaces its ad hoc
  identity with ours; keep it beside upstream's `--signed` branch.
  `scripts/build-cli-archive.ts` signs the `t3` CLI with the same identity. It leaves out
  upstream's hardened runtime, which would deny agents' commands calendar, microphone and
  Apple Events access without asking.
- **Sidebar search sort**: `searchThreadList` in `packages/client-runtime/src/state/threadList.ts` and
  `rankTitles` in the server's `ThreadSearch.ts`. Both must order matches before their limits cut.
  Upstream rewrites the ranking often; keep its version and apply `orderThreadSearchMatches` last.
- **`knip.jsonc` entries** for `scripts/personal-release/*.mjs` and the fork
  **README** installation section: keep ours alongside upstream's additions.

## Builds and updates

Releases build in [Vivarium](https://viv.eyeauras.net), our TeamCity-compatible CI
server; drive it with `teamcity-cli -p viv`. The release trigger watches
`refs/heads/main` only, so `upstream` never publishes. README, root agent guidance,
and operations docs changes do not trigger another binary release; application code,
build scripts, and shipped user docs do. The former TeamCity project at
build.eyeauras.net is paused with its trigger disabled and is kept only for history.

The chain prepares the shared bundle, Linux x64 AppImage and WSL runtime, packages
and checks Windows x64 in an interactive user session and macOS ARM64 on our Mac,
then validates and publishes the matching assets to
[our GitHub releases](https://github.com/iXab3r/t3code/releases).
The desktop updater uses that repository's nightly feed. The AppImage is the Linux desktop; the
Linux `.tar.gz` archive is a CLI/WSL runtime. Linux launch checks extract the
AppImage and open a seeded thread under Xvfb before publishing. Release staging
requires Windows, macOS ARM64, Linux x64, and Linux ARM64 manifests to match the source revision
and release version, with all desktop, update-feed, and CLI assets present.

Publish user-facing patch notes in English with every release. Separate imported
changes under **Upstream** from new fork changes under **Personal edition**; omit
either section when it has no changes in that release. Set `env.T3_RELEASE_NOTES` on
the Release build to concise Markdown bullets describing the changes; the release
script adds the heading and comparison link. For mixed releases, supply authored
notes and prefix personal-change bullets with `Personal edition:` so the distinction
survives updater summaries. Without authored notes it lists new
non-merge commit subjects since this fork's previous published nightly. Existing
draft release notes are preserved. The GitHub release body is also what desktop
clients show in the updater.

`LinuxArm64` consumes the shared bundle from `Prepare` and builds the ARM64 CLI,
AppImage, and `.deb` in an ARM64 container on an x64 Linux agent using QEMU. It has a separate
checkout and architecture-specific Vite+, Cargo, and Rustup volumes. Its bootstrap
checks ARM64 execution first and registers the pinned `binfmt` emulator only when
the host reports `exec format error`, including after a host reboot. That registration
uses a privileged Docker helper; packaging itself uses a regular container.
The ARM64 job runs packaging scripts through the existing JavaScript TypeScript
compiler, avoiding Node's unreliable Wasm TypeScript parser under QEMU. The loader
is passed only to build scripts and is absent from packaged runtime launch checks.
Both CLI and desktop launch checks execute in the target ARM64 environment.
ARM64 checks allow up to three minutes for startup and desktop interactions under
CPU emulation; native x64 checks retain their usual limits.
For extraction under QEMU, CI clears the AppImage ELF padding marker in a temporary
copy to match binfmt's ELF mask. Published AppImages and the extracted application
are unchanged.
The emulated desktop check runs as the container's `node` user, disables short V8
builtin calls, and runs the backend without JIT through a temporary QEMU launcher.
These settings apply only to the launch check, not to published packages.

`MacArm64` runs on the owner's logged-in Mac, which also runs their own T3 Code, so
it must stay out of their way: CI keeps its own Vite+ under `~/.t3-ci`, and the launch
check uses a private HOME and a mock keychain instead of the real profile and login
keychain. The app and the `t3` CLI are signed with our self-signed certificate (`env.T3_MAC_SIGN_P12`
and `env.T3_MAC_SIGN_P12_PASSWORD` on the `T3Personal` project), imported into a
throwaway keychain for each build. Its designated requirement pins that certificate,
which is what lets updates install and privacy grants survive them. With an ad hoc
signature, macOS asks again after every update for access such as removable volumes, and
the background service does not answer until someone clicks Allow on that Mac. Replacing the
certificate brings that prompt back once and breaks app updates for existing installs:
users must reinstall once. It is not
notarized, so first installs need **Open Anyway**. Moving to an Apple Developer ID
later means using upstream's `--signed` path, which also needs passkey provisioning.

Vivarium owns the build configuration on the server; nothing synchronizes it from
this repository, so change jobs there, not in `.teamcity/`. `.teamcity/` and
`scripts/personal-release/configure-teamcity.ps1` describe only the paused TeamCity
project. `env.GITHUB_TOKEN` (contents:write on `iXab3r/t3code`) is a password
parameter on the Vivarium root project; never commit secrets. Release manifests
require matching source revisions and hashes across the chain.

## Maintaining the fork overview

Keep [What this fork changes](../../README.md#what-this-fork-changes) current in
the same change that ships, changes, or removes a user-visible customization.
Describe the behavior and why it is useful, rather than implementation details.
Update README installation and usage instructions when the supported platforms,
release assets, or update process change. Open PRs and planned features do not
belong in the shipped feature list.
