import { normalizeReleaseVersion } from "../../../script/release-version"

export function parseReleaseFlag(input?: string): boolean {
  switch (input?.trim().toLowerCase()) {
    case "true":
    case "1":
      return true
    case undefined:
    case "":
    case "false":
    case "0":
      return false
    default:
      throw new Error("OPENCORVUS_RELEASE must be true, false, 1 or 0")
  }
}

export function previewVersion(channel: string, now = new Date()): string {
  const slug = channel.replace(/[^a-zA-Z0-9-]+/g, "-").replace(/^-+|-+$/g, "")
  const prefix = !slug ? "dev" : /^[a-zA-Z]/.test(slug) ? slug : `dev-${slug}`
  const timestamp = now.toISOString().slice(0, 16).replace(/[-:T]/g, "")
  return `0.0.0-${prefix}-${timestamp}`
}

// Only the reserved 0.0.0-<channel> namespace permits development builds.
export function isPreviewVersion(version: string) {
  return version !== "0.0.0-beta" &&
    /^0\.0\.0-[a-zA-Z][0-9a-zA-Z-]*(?:\.[0-9A-Za-z-]+)*$/.test(version) &&
    version.split(".").every((part) => !/^0\d+$/.test(part))
}

export function normalizeScriptVersion(input?: string) {
  const version = input?.trim().replace(/^v(?=\d)/, "")
  if (version && isPreviewVersion(version)) return version
  return normalizeReleaseVersion(version)
}

// ── Release-version bump ──
//
// audit-2026-04-29 W2-V20. Lifted out of script/src/index.ts so the
// pure semver-bump logic is unit-testable without executing the
// host module's top-level `await $\`git branch\`` + npm registry
// fetch.

/**
 * Pre-fix `latestVersion.split(".").map((x) => Number(x) || 0)`
 * silently degraded to [N, N, 0] on a prerelease tag
 * (`1.0.0-rc.1` split → ["1","0","0-rc","1"] → Number("0-rc") =
 * NaN → || 0 → 0, so the patch component became 0 and the -rc.N
 * metadata vanished). If npm "latest" tag was ever pointed at a
 * prerelease (operator error, accidental npm dist-tag update) the
 * bump produced a version that had ALREADY been published — the
 * upload silently 409'd or overwrote.
 *
 * Reject anything that doesn't match strict X.Y.Z so the operator
 * sees the issue at build-time rather than after a botched
 * release.
 */
export function computeNextVersion(latestVersion: string, bump?: string): string {
  const semverMatch = latestVersion.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
  if (!semverMatch) {
    throw new Error(
      `npm latest version "${latestVersion}" is not a clean X.Y.Z release; ` +
        `cannot compute next bump. Either retag the npm "latest" dist-tag at a ` +
        `stable release, or pass env.VERSION explicitly.`,
    )
  }
  const [, major, minor, patch] = semverMatch
  switch (bump?.toLowerCase() ?? "patch") {
    case "major":
      return String(BigInt(major!) + 1n) + ".0.0"
    case "minor":
      return major + "." + (BigInt(minor!) + 1n) + ".0"
    case "patch":
      return major + "." + minor + "." + (BigInt(patch!) + 1n)
    default:
      throw new Error("BUMP must be major, minor or patch")
  }
}
