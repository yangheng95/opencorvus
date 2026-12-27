#!/usr/bin/env bun

import fs from "fs"
import path from "path"
import { artifactEmbeddedExecutableRelativePaths } from "../packages/opencorvus/script/build-artifact"
import { WORK_ARTIFACT_RUNTIME_LOCK } from "../packages/opencorvus/script/work-artifact-runtime-lock"
import {
  WORK_ARTIFACT_TARGET_PACKAGE_MANIFEST,
  workArtifactManagedPackageFiles,
} from "../packages/opencorvus/src/work-artifact/runtime/package-manifest"
import { nativeReleasePlatform } from "./release-platform-contract"
import { overlayBundlePatterns, overlayUpdaterContract, updaterSignatureName } from "./release-asset-contract"

const args = process.argv.slice(2)
const mode = args[0]

if (!mode || !["cli", "overlay"].includes(mode)) {
  throw new Error("Usage: bun ./script/check-release-assets.ts <cli|overlay> ...")
}

function flag(name: string) {
  const idx = args.indexOf(name)
  const value = idx >= 0 ? args[idx + 1]?.trim() : undefined
  return value?.startsWith("--") ? undefined : value
}

function version(name: string) {
  const value = flag(name)?.trim()
  if (!value) return undefined
  return value.replace(/^v(?=\d)/, "")
}

function isFile(file: string) {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true
}

function list(dir: string) {
  return fs.readdirSync(dir).filter((name) => isFile(path.join(dir, name)))
}

function requireFile(file: string) {
  if (!isFile(file)) throw new Error(`Missing required file: ${file}`)
}

function requireMatchingFile(dir: string, pattern: RegExp, label: string) {
  const files = list(dir)
  if (!files.some((file) => pattern.test(file))) {
    throw new Error(`Missing ${label} in ${dir}. Found: ${files.join(", ") || "none"}`)
  }
}

function overlayExecutablePattern(platform: string): RegExp {
  if (platform.startsWith("windows")) return /^opencorvus-overlay\.exe$/
  if (platform.startsWith("darwin") || platform.startsWith("linux")) return /^opencorvus-overlay$/
  throw new Error(`Unsupported overlay platform: ${platform}`)
}

// Walk dir recursively and return every file path relative to it, in
// posix-separator form. Used by ui/ asset checks since Vite emits
// hashed filenames under chunk-specific subpaths and the validator
// previously hardcoded `app.js` / `styles.css` (a stale assumption from
// when the panel was a single hand-written bundle).
function walk(dir: string, base: string = dir): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walk(full, base))
    } else if (entry.isFile()) {
      out.push(path.relative(base, full).replaceAll("\\", "/"))
    }
  }
  return out
}

function requireUiBundle(uiRoot: string) {
  requireFile(path.join(uiRoot, "index.html"))
  const all = walk(uiRoot)
  if (!all.some((f) => f.endsWith(".js"))) {
    throw new Error(`Missing UI script (.js) under ${uiRoot}. Found: ${all.join(", ") || "none"}`)
  }
  if (!all.some((f) => f.endsWith(".css"))) {
    throw new Error(`Missing UI stylesheet (.css) under ${uiRoot}. Found: ${all.join(", ") || "none"}`)
  }
}

function workArtifactTarget(platform: string) {
  const musl = platform.endsWith("-musl")
  const native = platform.replace(/-musl$/, "")
  const row = nativeReleasePlatform(native.replace(/-baseline$/, ""))
  if ((musl && row.hostPlatform !== "linux") || (native.endsWith("-baseline") && row.architecture !== "x64")) {
    throw new Error(`Unsupported CLI platform: ${platform}`)
  }
  return { os: row.hostPlatform, arch: row.architecture, ...(musl ? { abi: "musl" as const } : {}) }
}

const rawDir = flag("--dir")
if (mode === "cli") {
  const rawPlatforms = flag("--platforms")
  if (!rawDir || !rawPlatforms) throw new Error("cli mode requires --dir and --platforms")
  const platforms = rawPlatforms.split(",").map((item) => item.trim()).filter(Boolean)
  if (!platforms.length) throw new Error("cli mode requires at least one platform")
  const targets = platforms.map((platform) => ({ platform, target: workArtifactTarget(platform) }))
  const dir = path.resolve(rawDir)
  const requireArchives = args.includes("--require-archives")
  for (const { platform, target } of targets) {
    const root = path.join(dir, `opencorvus-${platform}`)
    const ui = path.join(root, "ui")
    if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Missing CLI platform directory: ${root}`)
    for (const executable of artifactEmbeddedExecutableRelativePaths(platform)) requireFile(path.join(root, executable))
    for (const file of workArtifactManagedPackageFiles({
      lock: WORK_ARTIFACT_RUNTIME_LOCK,
      target,
    })) {
      requireFile(path.join(root, ...file.path.split("/")))
    }
    requireFile(path.join(root, WORK_ARTIFACT_TARGET_PACKAGE_MANIFEST))
    requireFile(path.join(root, "browser-runtime-node", "worker.mjs"))
    requireFile(path.join(root, "browser-runtime-node", "node_modules", "playwright", "package.json"))
    requireUiBundle(ui)
    if (requireArchives) {
      const archive = path.join(dir, `opencorvus-${platform}.tar.gz`)
      requireFile(archive)
    }
  }
  console.log(`CLI assets validated for ${platforms.join(", ")}`)
  process.exit(0)
}

const platform = flag("--platform")
const current = version("--version")
const requireBundle = args.includes("--require-bundle")
const requireUpdater = args.includes("--require-updater")
if (!rawDir || !platform || !current) {
  throw new Error("overlay mode requires --dir, --platform and --version")
}

nativeReleasePlatform(platform)
const dir = path.resolve(rawDir)
requireMatchingFile(dir, overlayExecutablePattern(platform), `${platform} overlay binary`)

// build-overlay.ts runs `tauri build --no-bundle`, so per-platform
// installer bundles (deb/rpm/AppImage on Linux, dmg on macOS, msi/nsis on
// Windows) are NOT produced for dev snapshot runs. Release workflow uses
// overlay/script/build.ts, which must keep producing bundles because it opts
// in to this validator with `--require-bundle`.
if (requireBundle) {
  for (const { pattern, label } of overlayBundlePatterns(platform, current)) {
    requireMatchingFile(dir, pattern, label)
  }
}

if (requireUpdater) {
  const updater = overlayUpdaterContract(platform, current)
  const bundle = list(dir).filter((file) => updater.bundlePattern.test(file))
  if (bundle.length !== 1) {
    throw new Error(`${updater.label} must resolve to exactly one file in ${dir}; found ${bundle.length}`)
  }
  requireFile(path.join(dir, updaterSignatureName(bundle[0]!)))
}

console.log(`Overlay assets validated for ${platform}`)
