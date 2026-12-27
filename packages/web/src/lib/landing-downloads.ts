import { publicNumbers } from "./numbers"
import type { PublicLocale } from "../content/public-market"
import { compareChangelogVersions } from "@opencorvus-ai/util/changelog"
import config from "../../config.mjs"
import type {
  WebsiteDownloadAsset,
  WebsiteDownloadManifest,
} from "../../../../script/generate-website-download-manifest"

type DownloadAsset = WebsiteDownloadAsset

type DownloadGroup = {
  readonly platform: DownloadAsset["platform"]
  readonly label: string
  readonly assets: readonly DownloadAsset[]
}

type LandingDownloads = {
  readonly version: string | null
  readonly releaseUrl: string
  readonly groups: readonly DownloadGroup[]
}

export function downloadArchitecture(architecture?: string, bitness?: string) {
  if (bitness && bitness !== "64") return
  switch (architecture?.toLowerCase()) {
    case "arm64":
    case "aarch64":
      return "arm64"
    case "arm":
      return bitness === "64" ? "arm64" : undefined
    case "x86":
      return bitness === "64" ? "x64" : undefined
    case "x86_64":
    case "x64":
      return "x64"
  }
}

export const PLATFORM_LABEL: Record<DownloadAsset["platform"], string> = {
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

const releaseIndex: LandingDownloads = { version: null, releaseUrl: `${config.github}/releases`, groups: [] }

/** A local, ignored manifest can outlive its release. Offer installers only for a current manifest. */
export function resolveLandingDownloads(
  parsed: WebsiteDownloadManifest | undefined,
  latestVersion: string,
  selectedVersion?: string,
): LandingDownloads {
  if (!parsed && selectedVersion !== undefined) throw new Error("The selected release is missing its download manifest")
  if (!parsed) return releaseIndex
  if (
    parsed.protocol !== "opencorvus/website-downloads@1" ||
    !parsed.version ||
    !parsed.releaseUrl ||
    !Array.isArray(parsed.assets)
  ) {
    throw new Error(
      "Invalid public/downloads/latest.json. Regenerate it with script/generate-website-download-manifest.ts",
    )
  }

  if (selectedVersion !== undefined && selectedVersion !== parsed.version)
    throw new Error("Download manifest differs from the selected release")
  if (selectedVersion === undefined && compareChangelogVersions(parsed.version, latestVersion) < 0) return releaseIndex

  const desktop = parsed.assets.filter((asset) => asset.product === "desktop")
  const groups = (["windows", "macos", "linux"] as const)
    .map((platform) => ({
      platform,
      label: PLATFORM_LABEL[platform],
      assets: desktop
        .filter((asset) => asset.platform === platform && FORMAT_ORDER[platform].includes(asset.format))
        .sort((left, right) => {
          const order = FORMAT_ORDER[platform]
          const byArch = left.architecture.localeCompare(right.architecture)
          const byFormat = order.indexOf(left.format) - order.indexOf(right.format)
          return byArch !== 0 ? byArch : byFormat
        }),
    }))
    .filter((group) => group.assets.length > 0)

  if (groups.length === 0) {
    if (selectedVersion !== undefined) throw new Error("The selected release has no desktop installers")
    return releaseIndex
  }
  return { version: parsed.version, releaseUrl: parsed.releaseUrl, groups }
}

export function formatBytes(bytes: number, locale: PublicLocale) {
  return publicNumbers(locale).bytes(bytes)
}
