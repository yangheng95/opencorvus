import { nativeReleasePlatform, type NativeReleasePlatform } from "./release-platform-contract"

export type OverlayBundleArchitecture = {
  mac?: string
  windows?: string
  linuxDeb?: string
  linuxAppImage?: string
  linuxRpm?: string
}

export type OverlayBundlePattern = {
  label: string
  pattern: RegExp
  sourcePattern?: RegExp
  assetName?: string
  updaterLabel?: string
  updaterOnly?: boolean
}

export type OverlayUpdaterContract = {
  target: NativeReleasePlatform["updater"]
  label: string
  bundlePattern: RegExp
}

/** CLI means command-line interface; these are the public archive names for one native row. */
export function cliArchiveNames(platform: string): string[] {
  const row = nativeReleasePlatform(platform)
  const names = [`opencorvus-${row.nativePlatform}.tar.gz`]
  if (row.architecture === "x64") names.push(`opencorvus-${row.nativePlatform}-baseline.tar.gz`)
  return names
}

export function escapedVersionPattern(version: string): string {
  return version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function overlayBundleArchitecture(platform: string): OverlayBundleArchitecture {
  return nativeReleasePlatform(platform).bundle
}

export function overlayBundlePatterns(platform: string, version: string): OverlayBundlePattern[] {
  const versionPattern = escapedVersionPattern(version)
  const arch = overlayBundleArchitecture(platform)
  if (platform.startsWith("windows")) {
    return [
      {
        label: "Windows MSI bundle",
        pattern: new RegExp(`^OpenCorvus_${versionPattern}_${arch.windows}(?:_[A-Za-z0-9-]+)?\\.msi$`),
      },
      {
        label: "Windows NSIS bundle",
        updaterLabel: "Windows NSIS updater bundle",
        pattern: new RegExp(`^OpenCorvus_${versionPattern}_${arch.windows}(?:_[A-Za-z0-9-]+)?-setup\\.exe$`),
      },
    ]
  }
  if (platform.startsWith("darwin")) {
    return [
      {
        label: "macOS DMG bundle",
        pattern: new RegExp(`^OpenCorvus_${versionPattern}_${arch.mac}\\.dmg$`),
      },
      {
        label: "macOS app archive bundle",
        updaterLabel: "macOS application updater archive",
        updaterOnly: true,
        pattern: new RegExp(`^OpenCorvus_${versionPattern}_${arch.mac}\\.app\\.tar\\.gz$`),
        sourcePattern: /^OpenCorvus\.app\.tar\.gz$/,
        assetName: `OpenCorvus_${version}_${arch.mac}.app.tar.gz`,
      },
    ]
  }
  if (platform.startsWith("linux")) {
    return [
      {
        label: "Linux AppImage bundle",
        updaterLabel: "Linux AppImage updater bundle",
        pattern: new RegExp(`^OpenCorvus_${versionPattern}_${arch.linuxAppImage}\\.AppImage$`),
      },
      {
        label: "Linux DEB bundle",
        pattern: new RegExp(`^OpenCorvus_${versionPattern}_${arch.linuxDeb}\\.deb$`),
      },
      {
        label: "Linux RPM bundle",
        pattern: new RegExp(`^OpenCorvus-${versionPattern}-[0-9]+\\.${arch.linuxRpm}\\.rpm$`),
      },
    ]
  }
  throw new Error(`Unsupported overlay bundle platform: ${platform}`)
}

export function overlayUpdaterContract(platform: string, version: string): OverlayUpdaterContract {
  const { updater: target } = nativeReleasePlatform(platform)
  const bundle = overlayBundlePatterns(platform, version).find((item) => item.updaterLabel)
  if (!bundle?.updaterLabel) throw new Error(`Missing updater bundle for ${platform}`)
  return { target, label: bundle.updaterLabel, bundlePattern: bundle.pattern }
}

export function updaterSignatureName(bundleName: string): string {
  return `${bundleName}.sig`
}

export function looksLikeOverlayBundle(filename: string): boolean {
  return /^OpenCorvus(?:[-_]|$)/.test(filename) && /\.(?:dmg|app\.tar\.gz|AppImage|deb|msi|rpm|exe)$/.test(filename)
}

/** The same classification is used before transfer and after artifact download. */
export function overlayReleaseAssetName(platform: string, version: string, filename: string): string | undefined {
  if (overlayBundlePatterns(platform, version).some(({ pattern }) => pattern.test(filename))) return filename
  const updater = overlayUpdaterContract(platform, version)
  if (filename.endsWith(".sig") && updater.bundlePattern.test(filename.slice(0, -4))) return filename
  if (looksLikeOverlayBundle(filename)) {
    throw new Error(`Overlay bundle does not match release ${version} for ${platform}: ${filename}`)
  }
  return undefined
}

export function requireOverlayBundles(platform: string, version: string, files: string[], context: string) {
  for (const { label, pattern } of overlayBundlePatterns(platform, version)) {
    const count = files.filter((file) => pattern.test(file)).length
    if (count !== 1) throw new Error(`${platform} ${label} requires exactly one file in ${context}, found ${count}`)
  }
}

export function selectOverlayReleaseAssets(
  platform: string,
  version: string,
  filenames: string[],
  context: string,
): string[] {
  const assets = filenames.flatMap((filename) => {
    const asset = overlayReleaseAssetName(platform, version, filename)
    return asset ? [asset] : []
  })
  requireOverlayBundles(platform, version, assets, context)
  const updater = overlayUpdaterContract(platform, version)
  const bundle = assets.find((asset) => updater.bundlePattern.test(asset))!
  const signature = updaterSignatureName(bundle)
  if (!assets.includes(signature)) throw new Error(`Missing ${updater.label} signature in ${context}: ${signature}`)
  return assets.sort()
}
