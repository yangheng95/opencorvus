import type { WebsiteDownloadAsset, WebsiteDownloadManifest } from "../../../../script/generate-website-download-manifest"

// The deployment workflow publishes this file before Astro runs. A source build
// without a release has no installer menu and never emits a synthetic release.
const manifests = import.meta.glob<WebsiteDownloadManifest>("../../public/downloads/latest.json", {
  eager: true,
  import: "default",
})

export type DownloadAsset = WebsiteDownloadAsset

export type DownloadGroup = {
  readonly platform: DownloadAsset["platform"]
  readonly label: string
  readonly assets: readonly DownloadAsset[]
}

export type DownloadManifest = {
  readonly version: string
  readonly releaseUrl: string
  readonly groups: readonly DownloadGroup[]
}

const PLATFORM_LABEL: Record<DownloadAsset["platform"], string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
}

/** Most-wanted installer first, per platform. Mirrors the client-side detection order. */
const FORMAT_ORDER: Record<DownloadAsset["platform"], string[]> = {
  windows: ["EXE", "MSI"],
  macos: ["DMG"],
  linux: ["AppImage", "DEB", "RPM"],
}

export function readDownloadManifest(): DownloadManifest | null {
  const [parsed] = Object.values(manifests)
  if (!parsed) return null
  if (parsed.protocol !== "opencorvus/website-downloads@1" || !parsed.version || !parsed.releaseUrl || !Array.isArray(parsed.assets)) {
    throw new Error("Invalid public/downloads/latest.json. Regenerate it with script/generate-website-download-manifest.ts")
  }

  const desktop = parsed.assets.filter((asset) => asset.product === "desktop")
  const groups = (["windows", "macos", "linux"] as const)
    .map((platform) => ({
      platform,
      label: PLATFORM_LABEL[platform],
      assets: desktop
        .filter((asset) => asset.platform === platform)
        .sort((left, right) => {
          const order = FORMAT_ORDER[platform]
          const byArch = left.architecture.localeCompare(right.architecture)
          const byFormat = order.indexOf(left.format) - order.indexOf(right.format)
          return byArch !== 0 ? byArch : byFormat
        }),
    }))
    .filter((group) => group.assets.length > 0)

  if (groups.length === 0) return null
  return { version: parsed.version, releaseUrl: parsed.releaseUrl, groups }
}

/** Human file size. Kept here so the same rounding is used server- and client-side. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ""
  const mib = bytes / (1024 * 1024)
  return mib >= 1024 ? `${(mib / 1024).toFixed(1)} GiB` : `${Math.round(mib)} MiB`
}
