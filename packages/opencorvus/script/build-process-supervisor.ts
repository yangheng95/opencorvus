import { stat } from "node:fs/promises"
import path from "node:path"
import { NodeProcess } from "../../util/src/process-node"
import { isRecord } from "../../util/src/is-record"

export async function buildWindowsSupervisorHelper() {
  if (process.platform !== "win32") throw new Error("Windows process supervisor helper must be built on Windows")
  const repoRoot = path.resolve(import.meta.dir, "../../..")
  const crate = path.join(repoRoot, "packages/opencorvus/native/process-supervisor")
  const target = path.resolve(repoRoot, process.env.CARGO_TARGET_DIR?.trim() || path.join(crate, "target"))
  const result = await NodeProcess.run({
    cwd: repoRoot,
    command: {
      executable: "cargo",
      args: [
        "build",
        "--locked",
        "--release",
        "--manifest-path",
        path.join(crate, "Cargo.toml"),
        "--target-dir",
        target,
        "--message-format=json-render-diagnostics",
      ],
    },
    timeoutMs: 180_000,
    maxOutputBytes: 8 * 1024 * 1024,
    nothrow: true,
  })
  const decoder = new TextDecoder()
  if (result.receipt.exitCode !== 0)
    throw new Error("Windows supervisor build failed: " + decoder.decode(result.stderr))

  // Cargo reports the actual artifact, including any configured target triple.
  for (const line of decoder.decode(result.stdout).split(/\r?\n/)) {
    if (!line) continue
    const artifact: unknown = JSON.parse(line)
    if (!isRecord(artifact) || artifact.reason !== "compiler-artifact" || typeof artifact.executable !== "string")
      continue
    const binary = artifact.executable
    if (path.basename(binary) !== "opencorvus-process-supervisor.exe") continue
    const relative = path.relative(target, binary)
    if (path.isAbsolute(relative) || relative.startsWith(".." + path.sep)) break
    if ((await stat(binary)).isFile()) return binary
  }
  throw new Error("Cargo did not report the Windows supervisor executable under " + target)
}
