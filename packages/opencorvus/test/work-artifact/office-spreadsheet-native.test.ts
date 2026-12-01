import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { Process } from "../../src/util/process"
import { declareNativeTaskProcessDeployment } from "../../src/runtime/task-process-deployment"
import { copyOfficeCliRuntime } from "../../script/build-runtime-binaries"
import { WORK_ARTIFACT_RUNTIME_LOCK } from "../../script/work-artifact-runtime-lock"
import { writeWorkArtifactTargetPackageManifest } from "../../src/work-artifact/runtime/package-manifest"

// This exercises the product document lifecycle, not the application's UI.
// The existing per-file test runner owns this fixture and retains it on failure.
const root = await fs.mkdtemp(path.join(os.tmpdir(), "office-native-qualification-"))
const target = { os: process.platform as "darwin" | "linux" | "win32", arch: process.arch as "arm64" | "x64" }
await copyOfficeCliRuntime({ target, outdir: root })
await writeWorkArtifactTargetPackageManifest({ root, target, lock: WORK_ARTIFACT_RUNTIME_LOCK, phase: "final" })

const sourceRequire = createRequire(import.meta.url)
const playwright = sourceRequire.resolve("playwright")
const cli = path.join(path.dirname(sourceRequire.resolve("playwright/package.json")), "cli.js")
declareNativeTaskProcessDeployment()
console.log("Preparing the pinned Chromium used by native Office qualification")
await Process.runHost(["node", cli, "install", "chromium"], {
  cwd: root,
  timeoutMs: 240_000,
  inactivityTimeoutMs: 180_000,
  maxOutputBytes: 8 * 1024 * 1024,
})
const browser = await Process.runHost(
  ["node", "-e", "process.stdout.write(require(process.argv[1]).chromium.executablePath())", playwright],
  { cwd: root, timeoutMs: 30_000 },
)
process.env.OPENCORVUS_BROWSER_EXECUTABLE = browser.stdout.toString().trim()
process.env.OPENCORVUS_WORK_ARTIFACT_PACKAGE_ROOT = root
process.env.OPENCORVUS_WORK_ARTIFACT_PROFILE = "office.spreadsheet@1"
await import("./office-native-lifecycle.test")
