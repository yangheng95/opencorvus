import { expect, test } from "bun:test"
import path from "node:path"
import { overlayArchFromNode, overlayPlatformFromNode } from "../script/artifact-names"

test("overlay build reports the host and requested architecture for a cross-architecture target", () => {
  const platform = overlayPlatformFromNode()
  const host = overlayArchFromNode()
  const target = host === "x64" ? "arm64" : "x64"
  const suffix = { windows: "pc-windows-msvc", darwin: "apple-darwin", linux: "unknown-linux-gnu" }[platform]
  const triple = `${target === "arm64" ? "aarch64" : "x86_64"}-${suffix}`
  const script = path.resolve(import.meta.dir, "../script/build-overlay.ts")
  const result = Bun.spawnSync([process.execPath, script, "--target", triple, "--skip-tauri"])
  expect(result.exitCode).toBe(1)
  expect(result.stderr.toString()).toContain(
    `Overlay build requires a host target (host=${platform}-${host}, target=${platform}-${target}). ` +
      "Use the GitHub Actions matrix in .github/workflows/build-overlays.yml instead.",
  )
})
