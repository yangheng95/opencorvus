import { expect, test } from "bun:test"
import { observedProcessOccurrence, observeRuntimeProcessOccurrence } from "../../src/runtime/process-occurrence"
import { terminateWindowsProcessTree } from "../../src/shell/process-supervisor/windows-helper"

test.skipIf(process.platform !== "win32")(
  "Windows cleanup checks the original creation time before settling the child",
  async () => {
    const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], {
      stdout: "ignore",
      stderr: "ignore",
    })
    try {
      const owner = observedProcessOccurrence(child.pid)
      if (!owner) throw new Error("Expected the spawned process creation time")
      await expect(terminateWindowsProcessTree(child.pid, "test")).rejects.toMatchObject({
        code: "owner_identity_required",
      })
      await expect(
        terminateWindowsProcessTree({ ...owner, processInstanceID: "win32:1" }, "test"),
      ).rejects.toMatchObject({ code: "owner_identity_mismatch" })
      expect(observeRuntimeProcessOccurrence(owner)).toBe("exact_live")
      await terminateWindowsProcessTree(owner, "test")
      expect(await child.exited).toBe(1)
    } finally {
      if (child.exitCode === null) child.kill()
      await child.exited
    }
  },
)
