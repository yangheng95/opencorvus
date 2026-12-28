import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { artifactEmbeddedExecutableRelativePaths } from "../packages/opencorvus/script/build-artifact"
import { WORK_ARTIFACT_RUNTIME_LOCK } from "../packages/opencorvus/script/work-artifact-runtime-lock"
import {
  WORK_ARTIFACT_TARGET_PACKAGE_MANIFEST,
  workArtifactManagedPackageFiles,
} from "../packages/opencorvus/src/work-artifact/runtime/package-manifest"
import {
  cliArchiveNames,
  overlayBundlePatterns,
  overlayUpdaterContract,
  selectOverlayReleaseAssets,
} from "./release-asset-contract"

describe("Overlay release asset contract", () => {
  const linuxAssets = [
    "OpenCorvus_0.1.33_aarch64.AppImage",
    "OpenCorvus_0.1.33_aarch64.AppImage.sig",
    "OpenCorvus_0.1.33_arm64.deb",
    "OpenCorvus-0.1.33-1.aarch64.rpm",
  ]

  test("selects the complete Linux installer and signed update contract from native output", () => {
    expect(
      selectOverlayReleaseAssets(
        "linux-arm64",
        "0.1.33",
        [...linuxAssets, "opencorvus-overlay"],
        "native output linux-arm64",
      ),
    ).toEqual(linuxAssets.toSorted())
  })

  test("installer selection binds one file per platform format", () => {
    const windows = ["OpenCorvus_0.1.33_x64_en-US.msi", "OpenCorvus_0.1.33_x64-setup.exe", "OpenCorvus_0.1.33_x64-setup.exe.sig"]
    const mac = ["OpenCorvus_0.1.33_x64.dmg", "OpenCorvus_0.1.33_x64.app.tar.gz", "OpenCorvus_0.1.33_x64.app.tar.gz.sig"]
    expect(selectOverlayReleaseAssets("windows-x64", "0.1.33", windows, "build")).toEqual(windows.toSorted())
    expect(selectOverlayReleaseAssets("darwin-x64", "0.1.33", mac, "build")).toEqual(mac.toSorted())
    expect(() => selectOverlayReleaseAssets("windows-x64", "0.1.33", [...windows, "OpenCorvus_0.1.33_x64_zh-CN.msi"], "build"))
      .toThrow("windows-x64 Windows MSI bundle requires exactly one file in build, found 2")
    expect(() => selectOverlayReleaseAssets("linux-arm64", "0.1.33", [...linuxAssets, "OpenCorvus-0.1.33-2.aarch64.rpm"], "build"))
      .toThrow("linux-arm64 Linux RPM bundle requires exactly one file in build, found 2")
  })

  test("reports the precise missing RPM contract before native transfer", () => {
    expect(() =>
      selectOverlayReleaseAssets("linux-arm64", "0.1.33", linuxAssets.slice(0, 3), "native output linux-arm64"),
    ).toThrow("linux-arm64 Linux RPM bundle requires exactly one file in native output linux-arm64, found 0")
  })

  test("reports the precise missing update signature contract", () => {
    expect(() =>
      selectOverlayReleaseAssets(
        "linux-arm64",
        "0.1.33",
        [linuxAssets[0]!, ...linuxAssets.slice(2)],
        "native output linux-arm64",
      ),
    ).toThrow(
      "Missing Linux AppImage updater bundle signature in native output linux-arm64: OpenCorvus_0.1.33_aarch64.AppImage.sig",
    )
  })

  test("reports an installer whose version differs from the release manifest", () => {
    expect(() =>
      selectOverlayReleaseAssets(
        "linux-arm64",
        "0.1.33",
        [...linuxAssets, "OpenCorvus-0.1.32-1.aarch64.rpm"],
        "native output linux-arm64",
      ),
    ).toThrow("Overlay bundle does not match release 0.1.33 for linux-arm64: OpenCorvus-0.1.32-1.aarch64.rpm")
  })

  test("maps the Linux ARM64 native bundle filenames produced by Tauri", () => {
    const patterns = overlayBundlePatterns("linux-arm64", "0.0.35-beta")
    const produced = [
      "OpenCorvus_0.0.35-beta_aarch64.AppImage",
      "OpenCorvus_0.0.35-beta_arm64.deb",
      "OpenCorvus-0.0.35-beta-1.aarch64.rpm",
    ]

    expect(patterns.map((item) => item.label)).toEqual([
      "Linux AppImage bundle",
      "Linux DEB bundle",
      "Linux RPM bundle",
    ])
    expect(patterns.map((item, index) => item.pattern.test(produced[index]!))).toEqual([true, true, true])
  })

  test("maps each native CLI row to its complete archive set", () => {
    expect(
      Object.fromEntries(
        ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "windows-x64"].map((platform) => [
          platform,
          cliArchiveNames(platform),
        ]),
      ),
    ).toEqual({
      "linux-x64": ["opencorvus-linux-x64.tar.gz", "opencorvus-linux-x64-baseline.tar.gz"],
      "linux-arm64": ["opencorvus-linux-arm64.tar.gz"],
      "darwin-x64": ["opencorvus-darwin-x64.tar.gz", "opencorvus-darwin-x64-baseline.tar.gz"],
      "darwin-arm64": ["opencorvus-darwin-arm64.tar.gz"],
      "windows-x64": ["opencorvus-windows-x64.tar.gz", "opencorvus-windows-x64-baseline.tar.gz"],
    })
  })

  test("maps every native GUI row to one signed Tauri updater artifact", () => {
    expect(
      Object.fromEntries(
        ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "windows-x64"].map((platform) => {
          const contract = overlayUpdaterContract(platform, "0.0.36-beta")
          const produced = {
            "linux-x64": "OpenCorvus_0.0.36-beta_amd64.AppImage",
            "linux-arm64": "OpenCorvus_0.0.36-beta_aarch64.AppImage",
            "darwin-x64": "OpenCorvus_0.0.36-beta_x64.app.tar.gz",
            "darwin-arm64": "OpenCorvus_0.0.36-beta_aarch64.app.tar.gz",
            "windows-x64": "OpenCorvus_0.0.36-beta_x64-setup.exe",
          }[platform]!
          return [
            platform,
            { target: contract.target, bundle: produced, matched: contract.bundlePattern.test(produced) },
          ]
        }),
      ),
    ).toEqual({
      "linux-x64": {
        target: "linux-x86_64",
        bundle: "OpenCorvus_0.0.36-beta_amd64.AppImage",
        matched: true,
      },
      "linux-arm64": {
        target: "linux-aarch64",
        bundle: "OpenCorvus_0.0.36-beta_aarch64.AppImage",
        matched: true,
      },
      "darwin-x64": {
        target: "darwin-x86_64",
        bundle: "OpenCorvus_0.0.36-beta_x64.app.tar.gz",
        matched: true,
      },
      "darwin-arm64": {
        target: "darwin-aarch64",
        bundle: "OpenCorvus_0.0.36-beta_aarch64.app.tar.gz",
        matched: true,
      },
      "windows-x64": {
        target: "windows-x86_64",
        bundle: "OpenCorvus_0.0.36-beta_x64-setup.exe",
        matched: true,
      },
    })
  })

  test("maps Tauri's native macOS updater archive to architecture-specific public assets", () => {
    expect(
      Object.fromEntries(
        ["darwin-x64", "darwin-arm64"].map((platform) => {
          const archive = overlayBundlePatterns(platform, "0.0.37-beta").find(
            (item) => item.label === "macOS app archive bundle",
          )!
          return [
            platform,
            {
              sourceMatched: archive.sourcePattern!.test("OpenCorvus.app.tar.gz"),
              assetName: archive.assetName,
              publicMatched: archive.pattern.test(archive.assetName!),
            },
          ]
        }),
      ),
    ).toEqual({
      "darwin-x64": {
        sourceMatched: true,
        assetName: "OpenCorvus_0.0.37-beta_x64.app.tar.gz",
        publicMatched: true,
      },
      "darwin-arm64": {
        sourceMatched: true,
        assetName: "OpenCorvus_0.0.37-beta_aarch64.app.tar.gz",
        publicMatched: true,
      },
    })
  })
})

function checkAssets(...args: string[]) {
  const result = Bun.spawnSync([process.execPath, path.join(import.meta.dir, "check-release-assets.ts"), ...args])
  return { status: result.exitCode, output: result.stdout.toString().trim(), error: result.stderr.toString() }
}

test("release checker diagnoses malformed inventories before filesystem lookup", () => {
  for (const [message, ...args] of [
    ["cli mode requires --dir and --platforms", "cli", "--dir", "--platforms", "windows-x64"],
    ["cli mode requires at least one platform", "cli", "--dir", ".", "--platforms", ", "],
    ["Unsupported native release platform", "cli", "--dir", ".", "--platforms", "windows-invalid"],
    ["overlay mode requires --dir", "overlay", "--platform", "linux-arm64", "--version", "1.0.0"],
  ] as const) {
    const result = checkAssets(...args)
    expect(result.status).toBe(1)
    expect(result.error).toContain(message)
  }
}, 30000)

test("CLI archives and overlay signatures must be regular files", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "release-check-"))
  try {
    const platform = "linux-arm64"
    const root = path.join(dir, "opencorvus-" + platform)
    const packages = workArtifactManagedPackageFiles({
      lock: WORK_ARTIFACT_RUNTIME_LOCK, target: { os: "linux", arch: "arm64" },
    })
    for (const name of [
      ...artifactEmbeddedExecutableRelativePaths(platform), ...packages.map((file) => file.path),
      WORK_ARTIFACT_TARGET_PACKAGE_MANIFEST, "browser-runtime-node/package.json", "browser-runtime-node/worker.mjs",
      "node_modules/playwright/package.json", "node_modules/playwright/index.js",
      "node_modules/playwright-core/package.json", "node_modules/playwright-core/index.js", "node_modules/playwright-core/index.mjs",
      "ui/index.html", "ui/app.js", "ui/app.css",
    ]) {
      const file = path.join(root, name)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, "asset")
    }
    const cli = () => checkAssets("cli", "--dir", dir, "--platforms", platform, "--require-archives")
    const workerEntry = path.join(root, "node_modules", "playwright", "index.mjs")
    expect(cli().error).toContain("Missing required file: " + workerEntry)
    writeFileSync(workerEntry, "asset")
    const archive = root + ".tar.gz"
    mkdirSync(archive)
    expect(cli().error).toContain("Missing required file: " + archive)
    rmSync(archive, { recursive: true })
    writeFileSync(archive, "archive")
    expect(cli()).toMatchObject({ status: 0, output: "CLI assets validated for linux-arm64" })
    const overlay = () => checkAssets("overlay", "--dir", dir, "--platform", platform, "--version", "1.0.0", "--require-updater")
    const bundle = path.join(dir, "OpenCorvus_1.0.0_aarch64.AppImage")
    writeFileSync(path.join(dir, "opencorvus-overlay"), "binary")
    writeFileSync(bundle, "bundle")
    mkdirSync(bundle + ".sig")
    expect(overlay().error).toContain("Missing required file: " + bundle + ".sig")
    rmSync(bundle + ".sig", { recursive: true })
    writeFileSync(bundle + ".sig", "signature")
    expect(overlay()).toMatchObject({ status: 0, output: "Overlay assets validated for linux-arm64" })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30000)
