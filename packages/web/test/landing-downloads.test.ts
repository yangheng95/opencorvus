import { expect, test } from "bun:test"
import type { WebsiteDownloadManifest } from "../../../script/generate-website-download-manifest"
import config from "../config.mjs"
import { resolveLandingDownloads } from "../src/lib/landing-downloads"

function manifest(version: string): WebsiteDownloadManifest {
  const fileName = `OpenCorvus_${version}_x64_en-US.msi`
  return {
    protocol: "opencorvus/website-downloads@1",
    version,
    publishedAt: "2026-12-18T00:00:00Z",
    releaseUrl: `${config.github}/releases/tag/v${version}`,
    prerelease: version.includes("-beta"),
    assets: [{
      id: "desktop-windows-x64-msi",
      product: "desktop",
      platform: "windows",
      architecture: "x64",
      format: "MSI",
      fileName,
      bytes: 1024,
      url: `${config.github}/releases/download/v${version}/${fileName}`,
      compatible: true,
    }],
  }
}

test("source builds use the release index when the manifest is missing or predates the changelog", () => {
  const index = { releaseUrl: `${config.github}/releases`, version: null, groups: [] }
  expect(resolveLandingDownloads(undefined, "0.2.4")).toEqual(index)
  expect(resolveLandingDownloads(manifest("0.1.2-beta"), "0.2.4")).toEqual(index)
  expect(resolveLandingDownloads(manifest("0.2.4-beta.10"), "0.2.4")).toEqual(index)
})

test("current and newer release manifests retain their own versioned installer targets", () => {
  for (const version of ["0.2.4", "0.2.10"]) {
    const release = manifest(version)
    expect(resolveLandingDownloads(release, "0.2.4")).toEqual({
      version,
      releaseUrl: release.releaseUrl,
      groups: [{ platform: "windows", label: "Windows", assets: release.assets }],
    })
  }
})

test("an exact dispatched manifest retains its installer even when a newer changelog exists",()=>{
  expect(resolveLandingDownloads(manifest("1.2.3"),"1.2.4","1.2.3")).toMatchObject({
    version:"1.2.3",releaseUrl:manifest("1.2.3").releaseUrl,
  })
})

test("selected releases must project at least one supported desktop installer", () => {
  const release = manifest("1.2.3")
  const asset = release.assets[0]!
  for (const assets of [[], [{ ...asset, product: "cli" as const }], [{ ...asset, format: "DMG" as const }]]) {
    const input = { ...release, assets }
    expect(() => resolveLandingDownloads(input, "1.2.4", release.version)).toThrow(
      "The selected release has no desktop installers",
    )
    expect(resolveLandingDownloads(input, release.version)).toEqual({
      version: null, groups: [], releaseUrl: `${config.github}/releases`,
    })
  }
})
