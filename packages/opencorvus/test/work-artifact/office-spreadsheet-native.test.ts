import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { copyOfficeCliRuntime } from "../../script/build-runtime-binaries"
import { WORK_ARTIFACT_RUNTIME_LOCK } from "../../script/work-artifact-runtime-lock"
import { writeWorkArtifactTargetPackageManifest } from "../../src/work-artifact/runtime/package-manifest"
import { prepareNativeOfficeBrowser } from "../fixture/office-native-browser"

// This exercises the product document lifecycle, not the application's UI.
// The existing per-file test runner owns this fixture and retains it on failure.
const root = await fs.mkdtemp(path.join(os.tmpdir(), "office-native-qualification-"))
const target = { os: process.platform as "darwin" | "linux" | "win32", arch: process.arch as "arm64" | "x64" }
await copyOfficeCliRuntime({ target, outdir: root })
await writeWorkArtifactTargetPackageManifest({ root, target, lock: WORK_ARTIFACT_RUNTIME_LOCK, phase: "final" })

await prepareNativeOfficeBrowser(root)
process.env.OPENCORVUS_WORK_ARTIFACT_PACKAGE_ROOT = root
process.env.OPENCORVUS_WORK_ARTIFACT_PROFILE = "office.spreadsheet@1"
await import("./office-native-lifecycle.test")
