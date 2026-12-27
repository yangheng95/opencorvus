import { describe, expect, test } from "bun:test"

import { nativeReleasePlatforms } from "./release-platform-contract"
import { generateWebsiteDownloadManifest } from "./generate-website-download-manifest"
import { cliArchiveNames, overlayBundlePatterns } from "./release-asset-contract"

function release(version: string, publishedAt: string) {
  const repository = "https://github.com/yangheng95/opencorvus"
  const platforms = nativeReleasePlatforms.map(({ nativePlatform }) => nativePlatform)
  const assets = [
    ...platforms.flatMap((platform) =>
      overlayBundlePatterns(platform, version).map(({ assetName, pattern, label }) => {
        const name =
          assetName ??
          ({
            "Windows MSI bundle": `OpenCorvus_${version}_x64_en-US.msi`,
            "Windows NSIS bundle": `OpenCorvus_${version}_x64-setup.exe`,
            "macOS DMG bundle": `OpenCorvus_${version}_${platform === "darwin-x64" ? "x64" : "aarch64"}.dmg`,
            "Linux AppImage bundle": `OpenCorvus_${version}_${platform === "linux-x64" ? "amd64" : "aarch64"}.AppImage`,
            "Linux DEB bundle": `OpenCorvus_${version}_${platform === "linux-x64" ? "amd64" : "arm64"}.deb`,
            "Linux RPM bundle": `OpenCorvus-${version}-1.${platform === "linux-x64" ? "x86_64" : "aarch64"}.rpm`,
          }[label] as string)
        expect(pattern.test(name)).toBe(true)
        return name
      }),
    ),
    ...platforms.flatMap(cliArchiveNames),
  ].map((name, index) => ({
    name,
    size: 1_000_000 + index,
    browser_download_url: `${repository}/releases/download/v${version}/${name}`,
  }))
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: version.includes("-"),
    published_at: publishedAt,
    html_url: `${repository}/releases/tag/v${version}`,
    assets,
  }
}

describe("website download manifest", () => {
  test("projects the highest published release into complete deterministic desktop and CLI downloads", () => {
    const older = release("0.0.37", "2026-08-08T01:00:00Z")
    const current = release("0.0.38-beta", "2026-08-09T07:43:43Z")
    const manifest = generateWebsiteDownloadManifest([older, current])

    expect(manifest).toMatchObject({
      protocol: "opencorvus/website-downloads@1",
      version: "0.0.38-beta",
      publishedAt: "2026-08-09T07:43:43.000Z",
      releaseUrl: "https://github.com/yangheng95/opencorvus/releases/tag/v0.0.38-beta",
      prerelease: true,
    })
    expect(manifest.assets).toHaveLength(18)
    expect(manifest.assets.slice(0, 5).map(({ id }) => id)).toEqual([
      "desktop-windows-x64-msi",
      "desktop-windows-x64-exe",
      "desktop-macos-x64-dmg",
      "desktop-macos-arm64-dmg",
      "desktop-linux-x64-appimage",
    ])
    expect(manifest.assets.filter(({ product }) => product === "desktop")).toHaveLength(10)
    expect(manifest.assets.filter(({ product }) => product === "cli")).toHaveLength(8)
    expect(manifest.assets.filter(({ compatible }) => compatible).map(({ id }) => id)).toEqual([
      "cli-windows-x64-tar-gz-compatible",
      "cli-macos-x64-tar-gz-compatible",
      "cli-linux-x64-tar-gz-compatible",
    ])
    for (const asset of manifest.assets) {
      expect(asset.bytes).toBeGreaterThan(0)
      expect(asset.url).toContain("/releases/download/v0.0.38-beta/")
    }
  })

  test("binds the release page and each asset to the configured repository and exact endpoint", () => {
    for (const alter of [
      (url: string) => url.replace("yangheng95", "another-owner"),
      (url: string) => url.replace("github.com", "github.com:0"),
      (url: string) => url.replace("/v1.2.3", "/v1.2.4"),
      (url: string) => url + "/tail",
      (url: string) => url + "?redirect=1",
    ]) {
      const row = release("1.2.3", "2026-08-09T07:43:43Z")
      expect(() => generateWebsiteDownloadManifest([{ ...row, html_url: alter(row.html_url) }]))
        .toThrow("Release URL is not bound to v1.2.3")
      const asset = row.assets[0]!
      asset.browser_download_url = alter(asset.browser_download_url)
      expect(() => generateWebsiteDownloadManifest([row])).toThrow("Release asset URL is not bound to v1.2.3")
    }
    const row = release("1.2.3", "2026-08-09T07:43:43Z")
    row.assets[0]!.browser_download_url = row.assets[1]!.browser_download_url
    expect(() => generateWebsiteDownloadManifest([row])).toThrow("Release asset URL is not bound to v1.2.3")
  })

  test("an older dispatched release keeps its own configured page and asset URLs", () => {
    const older = release("1.2.3", "2026-12-19T12:00:00Z")
    const newer = release("1.2.4", "2026-12-20T12:00:00Z")
    const exact = generateWebsiteDownloadManifest([newer, older], "v1.2.3")
    expect(exact).toMatchObject({ version: "1.2.3", releaseUrl: older.html_url })
    expect(exact.assets.map((asset) => asset.url).sort()).toEqual(
      older.assets.filter(({ name }) => !name.endsWith(".app.tar.gz")).map((asset) => asset.browser_download_url).sort(),
    )
  })

  test("reports an unpublished dispatch and an incomplete selected release precisely", () => {
    const current = release("0.0.38-beta", "2026-08-09T07:43:43Z")
    expect(() => generateWebsiteDownloadManifest([current], "0.0.39-beta")).toThrow(
      "Dispatched Release must resolve to exactly one published release: v0.0.39-beta",
    )
    current.assets = current.assets.filter(({ name }) => name !== "OpenCorvus_0.0.38-beta_x64-setup.exe")
    expect(() => generateWebsiteDownloadManifest([current])).toThrow(
      "Windows NSIS bundle for windows-x64 must resolve to exactly one Release asset; found 0",
    )
  })
})
