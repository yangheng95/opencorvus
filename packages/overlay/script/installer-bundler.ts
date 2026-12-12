import { $ } from "bun"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { runTimedStage } from "../../../script/timed-stage"

const repo = fileURLToPath(new URL("../../../", import.meta.url))

/** Shared installer producer; verbose output preserves native subprocess errors. */
export async function installerBundler(bundles: readonly string[]): Promise<string[]> {
  if (!bundles.includes("rpm")) return ["bun", "run", "tauri", "--verbose"]
  const settings = await runTimedStage("Prepare corrected RPM bundler", () =>
    $`python3 ${path.join(repo, "script/prepare-rpm-bundler.py")}`.cwd(repo).text(),
  )
  const { executable, rpmVersion } = JSON.parse(settings) as { executable: string; rpmVersion: string }
  if (!path.isAbsolute(executable)) throw new Error("RPM preparation did not return an absolute executable path")
  if (typeof rpmVersion !== "string" || !rpmVersion) throw new Error("RPM preparation did not return a package version")
  return ["env", `OPENCORVUS_RPM_PACKAGE_VERSION=${rpmVersion}`, executable, "--verbose"]
}
