#!/usr/bin/env bash
set -euo pipefail

# The macOS agent is a person's logged-in Mac: keep CI's Vite+ apart from their own install.
export CI=true
export VP_HOME="$HOME/.t3-ci/vite-plus"
export RUSTUP_TOOLCHAIN=1.96.1
# An empty wrapper overrides a personal sccache, whose socket path the agent's temp exceeds.
export RUSTC_WRAPPER=
export PATH="$VP_HOME/bin:$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"

if [[ "$(launchctl managername)" != Aqua ]]; then
  echo 'T3 desktop checks require an agent in a logged-in macOS session.' >&2
  exit 1
fi
rustup toolchain install "$RUSTUP_TOOLCHAIN" --profile minimal --target aarch64-apple-darwin
mkdir -p "$HOME/.t3-ci"
if [[ ! -x "$VP_HOME/bin/vp" ]]; then
  curl --location --fail --silent --show-error https://vite.plus -o "$TMPDIR/t3-vp.sh"
  # The installer may add itself to shell profiles; give it CI's directory as HOME.
  HOME="$HOME/.t3-ci" VP_NODE_MANAGER=no VP_VERSION=1.4.0 bash "$TMPDIR/t3-vp.sh" </dev/null
fi
node_version=$(node -p 'require("./package.json").engines.node')
package_manager=$(node -p 'require("./package.json").packageManager')
vp env exec --node "$node_version" --package-manager "$package_manager" node scripts/personal-release/run.mjs mac
