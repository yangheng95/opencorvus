#!/usr/bin/env bun
/**
 * Local host packaging script.
 *
 * Builds artifacts that can be verified on the current machine:
 *   - overlay + bound opencorvus sidecar: native build
 *   - native Tauri installer bundles without updater signatures
 *   - overlay linux-x64 / linux-arm64: Docker build
 *
 * Usage:
 *   bun run package:local                      # native + Docker Linux
 *   bun run package:local --skip-linux         # skip Docker Linux overlay builds
 *   bun run package:local --skip-native        # skip native overlay build
 *   bun run package:local --target=linux-x64   # Docker: specific Linux target only
 */

import { $ } from "bun"
import path from "path"
import { fileURLToPath } from "url"
import { nativeBinaryBuildEnv } from "./package-native-binary"
import { nativeReleasePlatforms } from "./release-platform-contract"
import { prepareDmgBundler, type DmgConfiguration } from "../packages/overlay/script/dmg-bundler"
import { overlayBundleTargets } from "../packages/overlay/script/release-build-options"
import { overlayArchFromNode, overlayPackageName } from "../packages/overlay/script/artifact-names"
import { installerBundler } from "../packages/overlay/script/installer-bundler"

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const overlay = path.join(repo, "packages/overlay")

const skipLinux = process.argv.includes("--skip-linux")
const skipNative = process.argv.includes("--skip-native")

export function localDockerPlan(argv: readonly string[]) {
  const requested = argv.filter((arg) => arg.startsWith("--target=")).map((arg) => arg.slice("--target=".length))
  const linux = nativeReleasePlatforms.filter((row) => row.platform === "linux")
  const targets = requested.length ? requested : linux.map((row) => row.nativePlatform)
  const dockerArgs = targets.map((target) => `--target=${target}`)
  const outputs = targets.map((target) => {
    const row = linux.find((entry) => entry.nativePlatform === target)
    if (!row) throw new Error(`Unsupported Docker target: ${target}`)
    const name = overlayPackageName("linux", row.architecture)
    return `packages/overlay/dist/${name}/`
  })
  return { dockerArgs, outputs }
}

export function localBundleTargets(platform: NodeJS.Platform = process.platform): string[] {
  return overlayBundleTargets(platform).filter((kind) => kind !== "dmg")
}

export function localTauriBundleConfig() {
  return {
    build: { beforeBuildCommand: null },
    bundle: { resources: [], createUpdaterArtifacts: false },
  }
}

export function localCargoTarget(repoRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.CARGO_TARGET_DIR?.trim()
  return configured
    ? path.resolve(repoRoot, configured)
    : path.join(repoRoot, "packages", "overlay", "src-tauri", "target")
}

export function localBuildEnvironment(
  repoRoot: string,
  version: string,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv & { CARGO_TARGET_DIR: string } {
  const buildEnv = nativeBinaryBuildEnv(env, version)
  if (buildEnv.OPENCORVUS_VERSION !== version) {
    throw new Error(
      `Local package version must match desktop metadata ${version}; received ${buildEnv.OPENCORVUS_VERSION}`,
    )
  }
  return { ...buildEnv, CARGO_TARGET_DIR: localCargoTarget(repoRoot, env) }
}

async function main() {
  const docker = skipLinux ? undefined : localDockerPlan(process.argv.slice(2))
  const { version } = await Bun.file(path.join(repo, "packages/opencorvus/package.json")).json()
  const nativeEnvironment = localBuildEnvironment(repo, version)
  const nativeTarget = nativeEnvironment.CARGO_TARGET_DIR
  const nativeBundle = path.join(nativeTarget, "release", "bundle")
  // ── 1. overlay — current platform (native) ─────────────────────────────────
  if (!skipNative) {
    console.log(`\n=== overlay ${process.platform}-${process.arch} (native) ===`)
    const dmg = process.platform === "darwin" ? await prepareDmgBundler() : undefined
    await $`bun run build:overlay --skip-dist-copy`.cwd(overlay).env(nativeEnvironment)
    const bundles = localBundleTargets()
    const bundler = await installerBundler(bundles)
    await $`${bundler} bundle --bundles ${bundles} --config ${JSON.stringify(localTauriBundleConfig())}`
      .cwd(overlay)
      .env(nativeEnvironment)
    if (dmg) {
      const configurationDirectory = path.join(overlay, "src-tauri")
      await dmg({
        configuration: (await Bun.file(path.join(configurationDirectory, "tauri.conf.json")).json()) as DmgConfiguration,
        arch: overlayArchFromNode(),
        configurationDirectory,
        release: path.dirname(nativeBundle),
      })
    }
    console.log(`  overlay native done -> ${nativeBundle}`)
  } else {
    console.log("  [skip] overlay native (--skip-native)")
  }

  // ── 2. overlay — Linux targets via Docker ──────────────────────────────────
  if (docker) {
    console.log("\n=== overlay Linux targets (Docker) ===")

    // Check Docker is available
    const dockerCheck = await $`docker info`.nothrow().quiet()
    if (dockerCheck.exitCode !== 0) {
      throw new Error(
        "Docker is required for Linux overlay builds. Start Docker Desktop and re-run, or pass --skip-linux explicitly.",
      )
    }
    await $`bun run script/build-docker.ts ${docker.dockerArgs}`.cwd(overlay)
  } else {
    console.log("  [skip] overlay Linux (--skip-linux)")
  }

  if (process.platform !== "darwin") {
    console.log("\n  [info] overlay darwin-* skipped: requires macOS hardware (Apple SDK restriction)")
  }

  // ── Summary ─────────────────────────────────────────────────────────────────
  console.log(`
=== Package complete ===
  overlay (native):    ${skipNative ? "skipped" : nativeBundle}
  overlay (linux):     ${docker?.outputs.join(", ") ?? "skipped"}
`)
}

if (import.meta.main) await main()
