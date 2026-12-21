// Native release rows in packaging order. Website display order is independent.
export const nativeReleasePlatforms = [
  {
    nativePlatform: "linux-x64", runner: "ubuntu-24.04", hostPlatform: "linux", architecture: "x64",
    platform: "linux", updater: "linux-x86_64",
    bundle: { linuxDeb: "amd64", linuxAppImage: "amd64", linuxRpm: "x86_64" },
  },
  {
    nativePlatform: "linux-arm64", runner: "ubuntu-24.04-arm", hostPlatform: "linux", architecture: "arm64",
    platform: "linux", updater: "linux-aarch64",
    bundle: { linuxDeb: "arm64", linuxAppImage: "aarch64", linuxRpm: "aarch64" },
  },
  {
    nativePlatform: "darwin-x64", runner: "macos-15-intel", hostPlatform: "darwin", architecture: "x64",
    platform: "macos", updater: "darwin-x86_64", bundle: { mac: "x64" },
  },
  {
    nativePlatform: "darwin-arm64", runner: "macos-latest", hostPlatform: "darwin", architecture: "arm64",
    platform: "macos", updater: "darwin-aarch64", bundle: { mac: "aarch64" },
  },
  {
    nativePlatform: "windows-x64", runner: "windows-latest", hostPlatform: "win32", architecture: "x64",
    platform: "windows", updater: "windows-x86_64", bundle: { windows: "x64" },
  },
] as const

export type NativeReleasePlatform = (typeof nativeReleasePlatforms)[number]

export function nativeReleasePlatform(platform: string): NativeReleasePlatform {
  const row = nativeReleasePlatforms.find(({ nativePlatform }) => nativePlatform === platform)
  if (!row) throw new Error(`Unsupported native release platform: ${platform}`)
  return row
}

export const nativePackageMatrix = nativeReleasePlatforms.map(({ nativePlatform, hostPlatform, architecture, platform }) => ({
  id: nativePlatform,
  hostPlatform,
  hostArch: architecture,
  skipReason: `requires a native ${platform} ${architecture} runner`,
}))
