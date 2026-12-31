# T3 Code — Personal Edition by Xab3r

This is [Xab3r's personal fork](https://github.com/iXab3r/t3code) of
[T3 Code by pingdotgg](https://github.com/pingdotgg/t3code). It keeps the upstream
coding-agent workspace and adds the personal changes listed below. This is an
unofficial fork, not affiliated with, endorsed by, or maintained by T3 Tools, Inc.,
with its own releases and update feed.

T3 Code runs agents on your machine and lets you control them from a desktop,
web, or mobile client. It works with your subscriptions and authenticated
Codex, Claude Code, Cursor, Grok Build, OpenCode, Antigravity, Kiro, Pi, Muse Code,
fx, and ACP providers.

## What this fork changes

- **Work with YouTrack issues.** Connect a YouTrack Cloud site in Settings → Source control &
  issues to browse, search, file, edit, and move its issues in Issues, and to link them to
  threads. Agents use the same connection.
- **See how busy each machine is.** Turn on Machine load history in Settings → Labs on
  one machine. It records CPU, memory, and disk use of itself and its linked machines
  once a minute. Run on and other machine lists then show the current load. An open
  thread shows it in its details, next to the machine's name, and the project menu in
  the sidebar compares all machines. Hover over it for the last 10 minutes, 1, 5, and 24 hours. The
  history is kept until you set an age for it in Settings → Maintenance.
- **Sort sidebar search results.** Use the sort button in the search field
  to order matches by relevance (the default), recent use, creation date,
  thread name, or project name. Recent use counts opening a thread or sending
  a message. The app remembers your choice on this device.
- **Organize a thread from the sidebar.** Hover over Add to group, Move to group,
  or Move to project to see destinations. Click the label for the full dialog.
  Choosing a group applies it immediately. Choosing a project opens the project
  picker with that project first; press Enter to confirm.
- **Jump through desktop history.** Right-click Back or Forward in the sidebar
  and choose a thread or page. The closest stop appears first.
- **Discard a recording with the mouse.** While dictating, hover over Stop and click
  the × below it to drop the recording and keep your draft. The same × is available
  on the top bar after switching threads.
- **Unread completion badges persist.** Background thread completions stay marked
  until you view the corresponding threads, so finishing work is easier to find.
- **Update T3 without updating providers.** The update dialog remembers whether to
  include provider CLI updates, with the choice beside the confirmation buttons.
- **Sidebar sections are easier to spot.** An expanded Working, Snoozed, or
  Settled section starts with a faint gradient under its header.

This list describes shipped differences. Keep it current when a fork feature is
added, changed, or removed; see the [fork workflow](docs/operations/personal-fork.md).

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, T3 Code can control it.

## Installation

Download the newest published nightly from
[this fork's releases](https://github.com/iXab3r/t3code/releases). Releases are
marked as prereleases, so use the releases list to find the newest one.

For fx, install [fx](https://fx.sh), run `fx login` on the server's machine, and
follow the [fx setup guide](docs/user/providers-fx.md).

| Platform                            | Personal build                                                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Windows x64                         | `T3-Code-<version>-x64.exe` desktop installer, or `t3-<version>-win32-x64.zip` standalone CLI                                      |
| Linux x64, including Nobara and WSL | `T3-Code-<version>-x86_64.AppImage` desktop app, or `t3-<version>-linux-x64.tar.gz` standalone CLI/runtime                         |
| Linux ARM64                         | `T3-Code-<version>-arm64.AppImage` desktop app, `T3-Code-<version>-arm64.deb`, or `t3-<version>-linux-arm64.tar.gz` standalone CLI |
| macOS on Apple silicon              | `T3-Code-<version>-arm64.dmg` desktop app, or `t3-<version>-darwin-arm64.tar.gz` standalone CLI                                    |

### Windows desktop

1. Download and run the `.exe` installer from a personal release.
2. Open T3 Code. The header identifies it as `personal edition by Xab3r`.
3. Install and authenticate at least one supported provider on the machine where
   agents will run, then select it in T3 Code.
4. Open your project folder, create a thread, and send a prompt.

To use the bundled `t3` command in a terminal, open **Settings → About → t3 command**.
To connect another device, open **Settings → Sharing & access** on the host and
follow the [remote access guide](docs/user/remote-access.md). Keep the host running.
The official upstream mobile app can connect to this server; this fork does not
currently publish its own mobile clients.

### Linux desktop

Download the `.AppImage` from the same personal release. Put it in its own folder,
open a terminal there, and run:

```sh
chmod +x ./T3-Code-*.AppImage
./T3-Code-*.AppImage
```

Authenticate a provider on that machine, open a project, and create a thread as
on Windows. The `.tar.gz` asset is the standalone CLI/WSL runtime, not the desktop app.
Choose `x86_64` for x64 PCs such as Nobara desktops, or `arm64` for ARM64 machines.
Debian and Ubuntu users can also install the release's matching `amd64.deb` or `arm64.deb` package.

### macOS desktop

Open the `.dmg` from a personal release and drag T3 Code into Applications. It
installs as `T3 Code (Nightly)`, replacing an official nightly if one is installed,
and from then on updates from this fork.

The personal build is signed with this fork's own certificate rather than an Apple
Developer ID, so macOS blocks the first launch. After the warning, open
**System Settings → Privacy & Security** and choose **Open Anyway**. Updates install
without asking again, and permissions you grant, such as microphone or files, carry
over between versions.

### Standalone CLI

Extract the matching CLI archive into its own folder and keep all its contents
together, including `client`, `resource-monitor`, and any bundled libraries.
Open a terminal in the extracted `t3-<version>-<platform>` folder.

On Windows:

```powershell
.\t3.exe --help
.\t3.exe serve
```

On Linux or macOS:

```sh
./t3 --help
./t3 serve
```

On macOS, an archive downloaded in a browser is quarantined and the self-signed
`t3` will not start; clear that once with `xattr -dr com.apple.quarantine .` in the
extracted folder.

Open the browser/pairing URL printed by the command. Authenticate a provider on
that host before starting an agent thread. Add the extracted folder to your
`PATH` if you want to run `t3` from elsewhere. See
[remote access](docs/user/remote-access.md) for `t3 up` and multi-device use.

### Upstream installation methods

`npx t3`, the installers at `t3.codes`, and the upstream winget, Scoop, Homebrew,
AUR, and Nix packages install upstream T3 Code. To get this personal edition,
use the release assets above or build this repository from source.

## Updating

The personal desktop app uses its built-in updater to download this fork's
nightly releases. Follow the update prompt, or download a newer personal `.exe`
or `.AppImage` manually from the releases page.

For the standalone CLI, run from its extracted folder:

```powershell
# Windows
.\t3.exe update --channel nightly
```

```sh
# Linux
./t3 update --channel nightly
```

If `t3` is on your `PATH`, use `t3 update --channel nightly`. Desktop builds
and CLI/runtime archives in a release share the same version and source revision.

## Branches and contributions

- **`main`** is this fork's default branch, including personal changes. Fork PRs
  target `main`, and Vivarium CI publishes personal builds from this branch.
- **`upstream`** is a clean mirror of `pingdotgg/t3code:main`. Start upstream
  contribution branches here, keeping them free of personal patches.
- Periodically merge `upstream` into our `main` to bring in upstream changes.

See [the fork workflow](docs/operations/personal-fork.md) for synchronization and
upstream contribution rules.

## Documentation

Full docs live in [docs/](./docs). There's no docs site yet.

- [FAQ](./docs/user/faq.md)
- [Install and first run](./docs/user/install.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Keyboard shortcuts](./docs/user/keybindings.md)
- [Project settings](./docs/user/project-settings.md)
- [Appearance preferences](./docs/user/appearance.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Connect Claude Code, Codex, ChatGPT and other agents over MCP](./docs/user/outside-agents.md)
- [Keeping app and server in sync](./docs/user/updating.md)
- [Source control integrations](./docs/user/source-control.md)
- Multiple accounts: [Codex](./docs/user/providers-codex.md) · [Claude](./docs/user/providers-claude.md)
- [Run T3 Code as a background service](./docs/user/background-service.md)

Building from source? Start at [docs/internals/overview.md](./docs/internals/overview.md).

## Building from source

### Install `vp`

T3 Code uses Vite+ so you'll need to install the global `vp` command-line tool.

#### macOS / Linux

```bash
curl -fsSL https://vite.plus | bash
```

#### Windows

```bash
irm https://vite.plus/ps1 | iex
```

Checkout their getting started guide for more information: https://viteplus.dev/guide/

### Clone and run this fork

```sh
git clone --branch main https://github.com/iXab3r/t3code.git
cd t3code
```

### Install dependencies

```bash
vp i
vp run dev
```

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before reporting a bug or opening a PR.

For fork-specific bugs and suggestions, use [our issues](https://github.com/iXab3r/t3code/issues). Upstream proposals belong in [upstream Ideas discussions](https://github.com/pingdotgg/t3code/discussions/categories/ideas).

The upstream [Discord](https://discord.gg/jn4EGJjrvv) supports upstream T3 Code; report personal-edition issues in this fork.

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
