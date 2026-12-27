import { expect, test } from "bun:test"
import rootPackage from "../package.json" with { type: "json" }
import { generateWebsiteDownloadManifest } from "./generate-website-download-manifest"
import { cliArchiveNames } from "./release-asset-contract"

function release(version: string, day: string) {
  const root = new URL("releases", rootPackage.repository.url + "/").href
  const names = [
    ...["windows-x64", "darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"].flatMap(cliArchiveNames),
    ...[
      "x64.msi",
      "x64-setup.exe",
      "aarch64.dmg",
      "x64.dmg",
      "amd64.AppImage",
      "aarch64.AppImage",
      "amd64.deb",
      "arm64.deb",
    ].map((s) => `OpenCorvus_${version}_${s}`),
    ...["x86_64", "aarch64"].map((arch) => `OpenCorvus-${version}-1.${arch}.rpm`),
  ]
  return {
    draft: false,
    tag_name: "v" + version,
    published_at: day,
    html_url: root + "/tag/v" + version,
    assets: names.map((name) => ({ name, size: 2048, browser_download_url: `${root}/download/v${version}/${name}` })),
  }
}

test("an older dispatched release owns the publication and every installer even after a newer release", () => {
  const older = release("1.2.3", "2026-12-19T12:00:00.000Z")
  const releases = [release("1.2.4", "2026-12-20T12:00:00.000Z"), older]
  const exact = generateWebsiteDownloadManifest(releases, "v1.2.3")
  expect(exact).toMatchObject({ version: "1.2.3", publishedAt: older.published_at, releaseUrl: older.html_url })
  expect(exact.assets.map((a) => a.url).sort()).toEqual(older.assets.map((a) => a.browser_download_url).sort())
  expect(generateWebsiteDownloadManifest(releases).version).toBe("1.2.4")
})
