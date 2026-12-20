import fs from "node:fs/promises"
import path from "node:path"
import { requiredNativeBundleFiles, resolveNativeBinaryArtifacts } from "../package-native-binary"
import {
  WORK_ARTIFACT_RUNTIME_LOCK,
  WORK_ARTIFACT_RUNTIME_LOCK_PATH,
} from "../../packages/opencorvus/script/work-artifact-runtime-lock"
import { writeWorkArtifactTargetPackageManifest } from "../../packages/opencorvus/src/work-artifact/runtime/package-manifest"

export async function nativeInstallBundle(root: string, version = "1.2.3") {
  const [artifact] = resolveNativeBinaryArtifacts(root, process.platform, process.arch)
  if (!artifact) throw new Error("Native target unavailable")
  const { bundleDir } = artifact
  await fs.mkdir(path.join(bundleDir, "node_modules"), { recursive: true })
  const files = requiredNativeBundleFiles(artifact, process.platform, process.arch)
  for (const file of files) {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, path.relative(bundleDir, file))
  }
  const suffix = process.platform === "win32" ? ".exe" : ""
  await fs.writeFile(artifact.executable, `#!/usr/bin/env bash\necho ${version}\n`)
  await fs.writeFile(
    path.join(bundleDir, "browser-runtime-node", "node" + suffix),
    '#!/usr/bin/env bash\nexec node "$@"\n',
  )
  await fs.writeFile(path.join(bundleDir, "package.json"), JSON.stringify({ version }))
  await fs.copyFile(
    WORK_ARTIFACT_RUNTIME_LOCK_PATH,
    path.join(bundleDir, WORK_ARTIFACT_RUNTIME_LOCK.packaged_lock_path),
  )
  const executable = path.join(bundleDir, "bin", "officecli" + suffix)
  // Use a real native image for the package writer's machine inspection.
  await fs.copyFile(
    process.platform === "win32"
      ? path.join(process.env.SystemRoot!, "System32", "where.exe")
      : process.platform === "darwin"
        ? process.execPath
        : "/usr/bin/true",
    executable,
  )
  await fs.chmod(executable, 0o755)
  await writeWorkArtifactTargetPackageManifest({
    root: bundleDir,
    lock: WORK_ARTIFACT_RUNTIME_LOCK,
    target: { os: process.platform as "win32" | "linux" | "darwin", arch: process.arch as "x64" | "arm64" },
  })
  return { artifact, files }
}
