import { nativeReleasePlatforms } from "./release-platform-contract"

export type OverlayBuildRow = { runner: string; platform: string }

export async function selectOverlayBuildMatrix(selection: string): Promise<OverlayBuildRow[]> {
  const rows = nativeReleasePlatforms.map(({ runner, nativePlatform }) => ({ runner, platform: nativePlatform }))
  const selected = rows.filter(
    (row) =>
      selection === "all" || (selection === "linux" ? row.platform.startsWith("linux-") : row.platform === selection),
  )
  if (selected.length === 0) throw new Error(`Unknown overlay build platform: ${selection}`)
  return selected
}

if (import.meta.main) {
  console.log(
    `matrix=${JSON.stringify({ include: await selectOverlayBuildMatrix(process.env.OVERLAY_BUILD_PLATFORM ?? "all") })}`,
  )
}
