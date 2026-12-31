/* oxlint-disable t3code/no-global-process-runtime -- CI bootstrap runs before workspace dependencies are installed. */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import { verifyManifest, writeManifest } from "./manifest.mjs";

const root = NodeURL.fileURLToPath(new URL("../../", import.meta.url));
process.chdir(root);
const output = NodePath.join(root, "ci-out");
const input = NodePath.join(root, "ci-input");
const repository = "iXab3r/t3code";
const publicConfig = NodeUtil.parseEnv(await NodeFSP.readFile(".env.example", "utf8"));
for (const name of [
  "T3CODE_CLERK_PUBLISHABLE_KEY",
  "T3CODE_CLERK_JWT_TEMPLATE",
  "T3CODE_CLERK_CLI_OAUTH_CLIENT_ID",
  "T3CODE_RELAY_URL",
]) {
  process.env[name] ||= publicConfig[name];
  if (!process.env[name]) throw new Error(`Missing public build configuration: ${name}`);
}
process.env.T3CODE_DESKTOP_UPDATE_REPOSITORY = repository;
process.env.T3CODE_TELEMETRY_CHANNEL = "dev";
process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";

function run(command, args, options = {}) {
  const result = NodeChildProcess.spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${command} failed (${result.status ?? result.signal}).`);
}
function capture(command, args) {
  const result = NodeChildProcess.spawnSync(command, args, { encoding: "utf8" });
  if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr);
  return result.stdout.trim();
}
const nodeArgs = (args) =>
  process.platform === "linux" && process.arch === "arm64" && args[0]?.endsWith(".ts")
    ? ["--import", new URL("./typescript-loader.mjs", import.meta.url).href, ...args]
    : args;
const node = (args, options) => run(process.execPath, nodeArgs(args), options);
const vp = (args, options) => run(process.platform === "win32" ? "vp.exe" : "vp", args, options);
const tar =
  process.platform === "win32"
    ? NodePath.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";
const revision = capture("git", ["rev-parse", "HEAD"]);
const packageJson = JSON.parse(await NodeFSP.readFile(NodePath.join(root, "package.json"), "utf8"));
if (process.versions.node !== packageJson.engines.node)
  throw new Error(`Expected Node ${packageJson.engines.node}, got ${process.versions.node}.`);

function message(name, value) {
  const escaped = value
    .replaceAll("|", "||")
    .replaceAll("'", "|'")
    .replaceAll("\n", "|n")
    .replaceAll("\r", "|r")
    .replaceAll("[", "|[")
    .replaceAll("]", "|]");
  console.log(`##teamcity[${name} '${escaped}']`);
}
async function resetOutput() {
  if (NodePath.dirname(output) !== NodePath.resolve(root) || NodePath.basename(output) !== "ci-out")
    throw new Error("Unsafe output directory.");
  await NodeFSP.rm(output, { recursive: true, force: true });
  await NodeFSP.mkdir(output);
  // An agent runs one build per checkout, so a lock left here belongs to a cancelled build.
  await NodeFSP.rm(NodePath.join(root, ".desktop-build.lock"), { recursive: true, force: true });
}
function install() {
  vp([
    "install",
    "--frozen-lockfile",
    "--filter=t3...",
    "--filter=@t3tools/web...",
    "--filter=@t3tools/desktop...",
    "--filter=@t3tools/scripts...",
  ]);
}

async function buildLinux(version, arch) {
  if (process.platform !== "linux" || process.arch !== arch)
    throw new Error(`Linux ${arch} packaging requires a matching target environment.`);
  const rustTarget = arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";
  node(["apps/server/scripts/cli.ts", "build-exe", "--verbose"]);
  run("cargo", [
    "build",
    "--locked",
    "--release",
    "--target",
    rustTarget,
    "--manifest-path",
    "native/resource-monitor/Cargo.toml",
  ]);
  const resourceDir = NodePath.join(output, "resource-monitor", `linux-${arch}`);
  await NodeFSP.mkdir(resourceDir, { recursive: true });
  await NodeFSP.cp(
    `native/resource-monitor/target/${rustTarget}/release/t3-resource-monitor`,
    NodePath.join(resourceDir, "t3-resource-monitor"),
  );
  node([
    "scripts/build-cli-archive.ts",
    "--platform",
    "linux",
    "--arch",
    arch,
    "--version",
    version,
    "--resource-monitor-dir",
    NodePath.dirname(resourceDir),
    "--output-dir",
    output,
  ]);
  const runtime = `t3-${version}-linux-${arch}.tar.gz`;
  // Both the CLI process proxy and Chromium create Unix sockets under the smoke test's temp root.
  const smokeEnv = { env: { ...process.env, TMPDIR: "/tmp" } };
  node(
    [
      "scripts/smoke-cli-archive.ts",
      "--archive",
      NodePath.join(output, runtime),
      "--expect-version",
      version,
      ...(arch === "arm64" ? ["--startup-timeout-seconds", "180"] : []),
    ],
    smokeEnv,
  );
  const linux = NodePath.join(output, "linux");
  const diagnostics = NodePath.join(output, "linux-launch-check");
  // The ARM64 check runs as node, which cannot traverse the agent's root-only temp directory.
  const tempParent = arch === "arm64" ? "/tmp" : NodePath.resolve(NodeOS.tmpdir());
  const temp = await NodeFSP.mkdtemp(NodePath.join(tempParent, "t3-personal-linux-"));
  if (
    NodePath.dirname(temp) !== tempParent ||
    !NodePath.basename(temp).startsWith("t3-personal-linux-")
  )
    throw new Error("Unexpected Linux packaging temporary directory.");
  await NodeFSP.mkdir(diagnostics);
  try {
    node(
      [
        "scripts/build-desktop-artifact.ts",
        "--platform",
        "linux",
        "--target",
        "AppImage",
        "--arch",
        arch,
        "--build-version",
        version,
        "--skip-build",
        "--output-dir",
        linux,
      ],
      {
        env: {
          ...process.env,
          TMPDIR: temp,
          TEMP: temp,
          TMP: temp,
          APPIMAGE_EXTRACT_AND_RUN: "1",
          T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR: "true",
        },
      },
    );
    const assets = await NodeFSP.readdir(linux);
    const appImages = assets.filter((name) => name.endsWith(".AppImage"));
    if (appImages.length !== 1) throw new Error("Expected exactly one Linux AppImage.");
    const appImage = NodePath.join(linux, appImages[0]);
    await NodeFSP.chmod(appImage, 0o755);
    let extractionImage = appImage;
    if (arch === "arm64") {
      // QEMU's binfmt mask rejects AppImage's ELF padding marker; change only an extraction copy.
      extractionImage = NodePath.join(temp, "extract.AppImage");
      await NodeFSP.copyFile(appImage, extractionImage);
      await NodeFSP.chmod(extractionImage, 0o755);
      const handle = await NodeFSP.open(extractionImage, "r+");
      try {
        const marker = Buffer.alloc(3);
        await handle.read(marker, 0, marker.length, 8);
        if (!marker.equals(Buffer.from([0x41, 0x49, 0x02])))
          throw new Error("Unexpected AppImage ELF marker.");
        await handle.write(Buffer.alloc(3), 0, 3, 8);
      } finally {
        await handle.close();
      }
    }
    run(extractionImage, ["--appimage-extract"], {
      cwd: temp,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const extracted = NodePath.join(temp, "squashfs-root");
    const feed = await NodeFSP.readFile(
      NodePath.join(extracted, "resources", "app-update.yml"),
      "utf8",
    );
    if (!/^owner:\s*iXab3r\s*$/m.test(feed) || !/^repo:\s*t3code\s*$/m.test(feed))
      throw new Error("Linux updater points outside the personal fork.");
    await NodeFSP.writeFile(NodePath.join(diagnostics, "app-update.yml"), feed);
    let executable = NodePath.join(extracted, "t3code");
    if (arch === "arm64") {
      // Packaged Electron filters NODE_OPTIONS; QEMU must reapply it to the backend process.
      executable = NodePath.join(temp, "launch.sh");
      await NodeFSP.writeFile(
        executable,
        '#!/bin/sh\nexport QEMU_SET_ENV=NODE_OPTIONS=--jitless\nexec "$(dirname "$0")/squashfs-root/t3code" "$@"\n',
        { mode: 0o755 },
      );
      // Electron's sandboxed renderer rejects root under QEMU even with --no-sandbox.
      // The check runs as node, and a CI checkout may be root-only (umask 0077).
      run("chmod", ["-R", "a+rX", process.cwd()]);
      await NodeFSP.chmod(temp, 0o755);
      await NodeFSP.chown(
        diagnostics,
        Number(capture("id", ["-u", "node"])),
        Number(capture("id", ["-g", "node"])),
      );
    }
    const smokeArgs = [
      "--",
      "xvfb-run",
      "-a",
      arch === "arm64" ? "/usr/local/bin/node" : process.execPath,
      ...nodeArgs([
        "scripts/smoke-desktop-app.ts",
        "--executable",
        executable,
        "--artifacts-dir",
        diagnostics,
        ...(arch === "arm64"
          ? [
              "--step-timeout-seconds",
              "180",
              "--electron-arg=--no-zygote",
              "--electron-arg=--js-flags=--no-short-builtin-calls",
            ]
          : []),
      ]),
    ];
    if (arch === "arm64")
      run("runuser", ["-u", "node", "--", "dbus-run-session", ...smokeArgs], smokeEnv);
    else run("dbus-run-session", smokeArgs, smokeEnv);
    if (assets.includes("builder-debug.yml")) {
      await NodeFSP.rename(
        NodePath.join(linux, "builder-debug.yml"),
        NodePath.join(diagnostics, "builder-debug.yml"),
      );
    }
    if (arch === "arm64")
      await NodeFSP.rename(NodePath.join(output, runtime), NodePath.join(linux, runtime));
    await writeManifest(linux, { version, revision, repository });
    message("publishArtifacts", `ci-out/linux/* => ${arch === "arm64" ? "linux-arm64" : "linux"}`);
  } finally {
    message("publishArtifacts", "ci-out/linux-launch-check/** => linux-launch-check");
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
}

// The personal certificate is self-signed, so it lives in a throwaway keychain for one build.
async function importMacSigningCertificate(temp) {
  const certificate = process.env.T3_MAC_SIGN_P12?.trim();
  const certificatePassword = process.env.T3_MAC_SIGN_P12_PASSWORD;
  if (!certificate || !certificatePassword) throw new Error("Missing macOS signing certificate.");
  const keychain = NodePath.join(temp, "signing.keychain-db");
  const keychainPassword = NodeCrypto.randomBytes(24).toString("hex");
  const p12 = NodePath.join(temp, "signing.p12");
  await NodeFSP.writeFile(p12, Buffer.from(certificate, "base64"), { mode: 0o600 });
  run("security", ["create-keychain", "-p", keychainPassword, keychain]);
  run("security", ["set-keychain-settings", keychain]);
  run("security", ["unlock-keychain", "-p", keychainPassword, keychain]);
  run(
    "security",
    ["import", p12, "-k", keychain, "-P", certificatePassword, "-T", "/usr/bin/codesign"],
    {
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  await NodeFSP.rm(p12);
  run(
    "security",
    [
      "set-key-partition-list",
      "-S",
      "apple-tool:,apple:,codesign:",
      "-s",
      "-k",
      keychainPassword,
      keychain,
    ],
    {
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  const identity = /^\s*\d+\)\s+([0-9A-F]{40})\s+"T3 Personal Code Signing"/m.exec(
    capture("security", ["find-identity", "-p", "codesigning", keychain]),
  )?.[1];
  if (!identity) throw new Error("The macOS signing certificate has no usable identity.");
  return { keychain, identity };
}

// codesign resolves identities only from the search list, even when given --keychain.
// Entries from a cancelled build's deleted keychain are dropped on the next restore.
function macKeychainSearchList() {
  return capture("security", ["list-keychains", "-d", "user"])
    .split("\n")
    .map((line) => line.trim().replace(/^"|"$/g, ""))
    .filter((path) => path && !path.startsWith("/tmp/t3-personal-mac-"));
}

// Updates and privacy grants follow the designated requirement, so it must name our certificate.
function assertPersonalMacSignature(target, identity) {
  const requirement = NodeChildProcess.spawnSync("codesign", ["-d", "-r-", target], {
    encoding: "utf8",
  });
  if (
    !`${requirement.stdout}${requirement.stderr}`.includes(
      `certificate root = H"${identity.toLowerCase()}"`,
    )
  )
    throw new Error(`${NodePath.basename(target)} is not signed with the personal certificate.`);
}

async function buildMac(version) {
  const rustTarget = "aarch64-apple-darwin";
  node(["apps/server/scripts/cli.ts", "build-exe", "--verbose"]);
  run("cargo", [
    "build",
    "--locked",
    "--release",
    "--target",
    rustTarget,
    "--manifest-path",
    "native/resource-monitor/Cargo.toml",
  ]);
  const resourceDir = NodePath.join(output, "resource-monitor", "darwin-arm64");
  await NodeFSP.mkdir(resourceDir, { recursive: true });
  await NodeFSP.cp(
    `native/resource-monitor/target/${rustTarget}/release/t3-resource-monitor`,
    NodePath.join(resourceDir, "t3-resource-monitor"),
  );
  const mac = NodePath.join(output, "mac");
  const diagnostics = NodePath.join(output, "mac-launch-check");
  // Chromium's singleton socket path must stay short; the macOS per-user temp path is long.
  const temp = await NodeFSP.mkdtemp("/tmp/t3-personal-mac-");
  if (NodePath.dirname(temp) !== "/tmp" || !NodePath.basename(temp).startsWith("t3-personal-mac-"))
    throw new Error("Unexpected macOS packaging temporary directory.");
  await NodeFSP.mkdir(diagnostics);
  const searchList = macKeychainSearchList();
  let keychain;
  let mount;
  try {
    const signing = await importMacSigningCertificate(temp);
    keychain = signing.keychain;
    run("security", ["list-keychains", "-d", "user", "-s", keychain, ...searchList]);
    const signingEnv = {
      ...process.env,
      T3CODE_MACOS_SELF_SIGN_IDENTITY: signing.identity,
      T3CODE_MACOS_SIGN_KEYCHAIN: keychain,
    };
    node(
      [
        "scripts/build-cli-archive.ts",
        "--platform",
        "mac",
        "--arch",
        "arm64",
        "--version",
        version,
        "--resource-monitor-dir",
        NodePath.dirname(resourceDir),
        "--output-dir",
        mac,
      ],
      { env: signingEnv },
    );
    const cli = `t3-${version}-darwin-arm64`;
    const cliArchive = NodePath.join(mac, `${cli}.tar.gz`);
    run(tar, ["-xzf", cliArchive, "-C", temp, `${cli}/t3`]);
    assertPersonalMacSignature(NodePath.join(temp, cli, "t3"), signing.identity);
    node(["scripts/smoke-cli-archive.ts", "--archive", cliArchive, "--expect-version", version]);
    node(
      [
        "scripts/build-desktop-artifact.ts",
        "--platform",
        "mac",
        "--target",
        "dmg",
        "--arch",
        "arm64",
        "--build-version",
        version,
        "--skip-build",
        "--output-dir",
        mac,
      ],
      {
        env: {
          ...signingEnv,
          T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR: "true",
        },
      },
    );
    const assets = await NodeFSP.readdir(mac);
    const dmgs = assets.filter((name) => name.endsWith(".dmg"));
    if (dmgs.length !== 1) throw new Error("Expected exactly one macOS disk image.");
    mount = NodePath.join(temp, "dmg");
    run("hdiutil", [
      "attach",
      "-nobrowse",
      "-readonly",
      "-mountpoint",
      mount,
      NodePath.join(mac, dmgs[0]),
    ]);
    const apps = (await NodeFSP.readdir(mount)).filter((name) => name.endsWith(".app"));
    if (apps.length !== 1) throw new Error("Expected exactly one app in the macOS disk image.");
    const app = NodePath.join(mount, apps[0]);
    run("codesign", ["--verify", "--deep", "--strict", app]);
    assertPersonalMacSignature(app, signing.identity);
    const feed = await NodeFSP.readFile(
      NodePath.join(app, "Contents", "Resources", "app-update.yml"),
      "utf8",
    );
    if (!/^owner:\s*iXab3r\s*$/m.test(feed) || !/^repo:\s*t3code\s*$/m.test(feed))
      throw new Error("macOS updater points outside the personal fork.");
    await NodeFSP.writeFile(NodePath.join(diagnostics, "app-update.yml"), feed);
    const executable = capture("/usr/libexec/PlistBuddy", [
      "-c",
      "Print :CFBundleExecutable",
      NodePath.join(app, "Contents", "Info.plist"),
    ]);
    // The agent is a person's logged-in Mac: a private HOME keeps the check off their real
    // T3 Code profile, and the mock keychain keeps it from prompting for their login keychain.
    const home = NodePath.join(temp, "home");
    await NodeFSP.mkdir(home);
    node(
      [
        "scripts/smoke-desktop-app.ts",
        "--executable",
        NodePath.join(app, "Contents", "MacOS", executable),
        "--artifacts-dir",
        diagnostics,
        "--electron-arg=--use-mock-keychain",
      ],
      { env: { ...process.env, HOME: home, TMPDIR: temp } },
    );
    if (assets.includes("builder-debug.yml"))
      await NodeFSP.rename(
        NodePath.join(mac, "builder-debug.yml"),
        NodePath.join(diagnostics, "builder-debug.yml"),
      );
    await writeManifest(mac, { version, revision, repository });
    message("publishArtifacts", "ci-out/mac/* => mac");
  } finally {
    message("publishArtifacts", "ci-out/mac-launch-check/** => mac-launch-check");
    if (mount)
      NodeChildProcess.spawnSync("hdiutil", ["detach", mount, "-force"], { stdio: "ignore" });
    if (keychain) {
      run("security", ["list-keychains", "-d", "user", "-s", ...searchList]);
      NodeChildProcess.spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
    }
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
}

// Agent checkouts persist, so stale hashed chunks would sit beside the extracted bundle.
async function extractBundle() {
  for (const dir of ["apps/server/dist", "apps/desktop/dist-electron"])
    await NodeFSP.rm(NodePath.join(root, dir), { recursive: true, force: true });
  run(tar, ["-xzf", NodePath.join(input, "prepare", "js-bundle.tar.gz"), "-C", root]);
}

const phase = process.argv[2];
if (phase === "check-github") {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) throw new Error("Missing GitHub publication credential.");
  const response = await fetch(`https://api.github.com/repos/${repository}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw new Error(`GitHub credential preflight failed: HTTP ${response.status}.`);
  const info = await response.json();
  if (!info.permissions?.push)
    throw new Error("GitHub account has no push access to the personal repository.");
  console.log(`GitHub credential preflight passed for ${repository}.`);
} else if (phase === "prepare") {
  if (process.platform !== "linux" || process.arch !== "x64")
    throw new Error("Prepare requires Linux x64 (use an amd64 container on Mac).");
  const counter = process.argv[3];
  if (!/^[1-9]\d*$/.test(counter ?? "")) throw new Error("Pass the TeamCity build counter.");
  const base = JSON.parse(await NodeFSP.readFile("apps/server/package.json", "utf8")).version.split(
    "-",
  )[0];
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const version = `${base}-nightly.${date}.${counter}`;
  await resetOutput();
  install();
  vp(["test", "run", "--config", "../vite.config.ts", "personal-release/manifest.test.mjs"], {
    cwd: NodePath.join(root, "scripts"),
  });
  node(["scripts/update-release-package-versions.ts", version]);
  vp(["run", "build:desktop"]);
  run(tar, [
    "-czf",
    NodePath.join(output, "js-bundle.tar.gz"),
    "apps/server/dist",
    "apps/desktop/dist-electron",
  ]);
  await buildLinux(version, "x64");
  await writeManifest(output, { version, revision, repository });
  message("buildNumber", version);
  message("publishArtifacts", "ci-out/*.tar.gz => prepare");
  message("publishArtifacts", "ci-out/manifest.json => prepare");
} else if (phase === "linux-arm64") {
  const manifest = await verifyManifest(NodePath.join(input, "prepare"), revision, undefined, [
    "js-bundle.tar.gz",
  ]);
  const { version } = manifest;
  await resetOutput();
  install();
  node(["scripts/update-release-package-versions.ts", version]);
  await extractBundle();
  await buildLinux(version, "arm64");
  message("buildNumber", version);
} else if (phase === "windows") {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("Windows packaging requires a Windows x64 agent.");
  const manifest = await verifyManifest(NodePath.join(input, "prepare"), revision);
  const { version } = manifest;
  const runtime = `t3-${version}-linux-x64.tar.gz`;
  if (!manifest.files["js-bundle.tar.gz"] || !manifest.files[runtime])
    throw new Error("Missing bundle or matching WSL runtime.");
  await resetOutput();
  install();
  node(["scripts/update-release-package-versions.ts", version]);
  await extractBundle();
  const tempParent = NodePath.resolve(NodeOS.tmpdir());
  const temp = await NodeFSP.mkdtemp(NodePath.join(tempParent, "t3-personal-package-"));
  process.env.TEMP = temp;
  process.env.TMP = temp;
  node([
    "scripts/build-desktop-artifact.ts",
    "--platform",
    "win",
    "--target",
    "nsis",
    "--arch",
    "x64",
    "--build-version",
    version,
    "--skip-build",
    "--keep-stage",
    "--wsl-runtime",
    NodePath.join(input, "prepare", runtime),
    "--output-dir",
    NodePath.join(output, "windows"),
  ]);
  const stages = (await NodeFSP.readdir(temp)).filter((name) =>
    name.startsWith("t3code-desktop-win-stage-"),
  );
  if (stages.length !== 1) throw new Error("Expected exactly one packaging stage.");
  const executable = NodePath.join(
    temp,
    stages[0],
    "app",
    "dist",
    "win-unpacked",
    "T3 Code (Nightly).exe",
  );
  const profile = NodePath.join(output, "smoke-profile");
  await NodeFSP.mkdir(profile);
  const feed = await NodeFSP.readFile(
    NodePath.join(NodePath.dirname(executable), "resources", "app-update.yml"),
    "utf8",
  );
  if (!/^owner:\s*iXab3r\s*$/m.test(feed) || !/^repo:\s*t3code\s*$/m.test(feed)) {
    throw new Error("Packaged updater points outside the personal fork.");
  }
  await NodeFSP.mkdir(NodePath.join(output, "launch-check"));
  await NodeFSP.writeFile(NodePath.join(output, "launch-check", "app-update.yml"), feed);
  try {
    node(
      [
        "scripts/smoke-desktop-app.ts",
        "--executable",
        executable,
        "--artifacts-dir",
        NodePath.join(output, "launch-check"),
      ],
      { env: { ...process.env, APPDATA: profile, LOCALAPPDATA: profile } },
    );
  } finally {
    message("publishArtifacts", "ci-out/launch-check/** => launch-check");
  }
  node(["apps/server/scripts/cli.ts", "build-exe", "--target", "win-x64"]);
  const resourceDir = NodePath.join(output, "resource-monitor", "win32-x64");
  await NodeFSP.mkdir(resourceDir, { recursive: true });
  await NodeFSP.cp(
    "native/resource-monitor/target/x86_64-pc-windows-msvc/release/t3-resource-monitor.exe",
    NodePath.join(resourceDir, "t3-resource-monitor.exe"),
  );
  node([
    "scripts/build-cli-archive.ts",
    "--platform",
    "win",
    "--arch",
    "x64",
    "--version",
    version,
    "--resource-monitor-dir",
    NodePath.dirname(resourceDir),
    "--output-dir",
    NodePath.join(output, "windows"),
  ]);
  node([
    "scripts/smoke-cli-archive.ts",
    "--archive",
    NodePath.join(output, "windows", `t3-${version}-win32-x64.zip`),
    "--expect-version",
    version,
  ]);
  await NodeFSP.cp(
    NodePath.join(input, "prepare", runtime),
    NodePath.join(output, "windows", runtime),
  );
  const builderDebug = NodePath.join(output, "windows", "builder-debug.yml");
  if ((await NodeFSP.readdir(NodePath.join(output, "windows"))).includes("builder-debug.yml")) {
    await NodeFSP.cp(builderDebug, NodePath.join(output, "launch-check", "builder-debug.yml"));
    await NodeFSP.rm(builderDebug);
  }
  message("publishArtifacts", "ci-out/launch-check/** => launch-check");
  await writeManifest(NodePath.join(output, "windows"), { version, revision, repository });
  message("buildNumber", version);
  message("publishArtifacts", "ci-out/windows/* => windows");
  if (
    NodePath.dirname(temp) !== tempParent ||
    !NodePath.basename(temp).startsWith("t3-personal-package-")
  )
    throw new Error("Unexpected packaging temporary directory.");
  await NodeFSP.rm(temp, { recursive: true, force: true });
} else if (phase === "mac") {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("macOS packaging requires an Apple silicon agent.");
  const manifest = await verifyManifest(NodePath.join(input, "prepare"), revision, undefined, [
    "js-bundle.tar.gz",
  ]);
  const { version } = manifest;
  await resetOutput();
  install();
  node(["scripts/update-release-package-versions.ts", version]);
  await extractBundle();
  await buildMac(version);
  message("buildNumber", version);
} else if (phase === "stage-release") {
  const sources = [
    {
      directory: "windows",
      assets: [".exe", ".blockmap", "nightly.yml", "-linux-x64.tar.gz", "-win32-x64.zip"],
    },
    { directory: "linux", assets: ["-x86_64.AppImage", "-amd64.deb", "nightly-linux.yml"] },
    {
      directory: "linux-arm64",
      assets: ["-arm64.AppImage", "-arm64.deb", "-linux-arm64.tar.gz", "nightly-linux-arm64.yml"],
    },
    {
      directory: "mac",
      assets: ["-arm64.dmg", "-arm64.zip", "-darwin-arm64.tar.gz", "nightly-mac.yml"],
    },
  ];
  let version;
  const files = new Map();
  for (const source of sources) {
    const directory = NodePath.join(input, source.directory);
    const manifest = await verifyManifest(directory, revision, version, source.assets);
    version ??= manifest.version;
    for (const [name, digest] of Object.entries(manifest.files)) {
      if (files.has(name)) throw new Error(`Release assets have colliding names: ${name}`);
      files.set(name, { path: NodePath.join(directory, name), digest });
    }
  }
  await resetOutput();
  const release = NodePath.join(output, "release");
  await NodeFSP.mkdir(release);
  for (const [name, file] of files) await NodeFSP.copyFile(file.path, NodePath.join(release, name));
  await writeManifest(release, { version, revision, repository });
  await NodeFSP.writeFile(
    NodePath.join(release, "SHA256SUMS"),
    [...files]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, file]) => `${file.digest}  ${name}\n`)
      .join(""),
  );
  message("buildNumber", version);
  message("publishArtifacts", "ci-out/release/* => release");
  console.log(
    `Validated Windows, macOS ARM64, and Linux x64/ARM64 v${version} at ${revision}; release assets are staged.`,
  );
} else {
  throw new Error(
    "Usage: run.mjs <check-github|prepare counter|linux-arm64|windows|mac|stage-release>",
  );
}
