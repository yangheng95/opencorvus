import { expect, test } from "bun:test"
import { cleanImportFailureDetail, removeTemporaryPath } from "../script/check/module-topology"

test("module-topology reports exact clean-import child termination facts", () => {
  expect(
    cleanImportFailureDetail({
      stderr: "",
      exitCode: null,
      signalCode: "SIGTERM",
      exitedDueToTimeout: true,
    }),
  ).toBe("timed out after 120000ms (SIGTERM)")
  expect(
    cleanImportFailureDetail({
      stderr: "",
      exitCode: null,
      signalCode: "SIGKILL",
      exitedDueToTimeout: false,
    }),
  ).toBe("terminated by signal SIGKILL")
  expect(
    cleanImportFailureDetail({
      stderr: "import failed with exact stderr",
      exitCode: 1,
      signalCode: null,
      exitedDueToTimeout: false,
    }),
  ).toBe("import failed with exact stderr")
})

test("module-topology retries transient Windows EBUSY/EPERM errors when cleaning temp snapshots", async () => {
  let calls = 0
  await removeTemporaryPath("D:/temp/.module-topology-test", {
    attempts: 4,
    delayMs: 1,
    remove: async () => {
      calls += 1
      if (calls === 1) throw Object.assign(new Error("busy"), { code: "EBUSY" })
      if (calls === 2) throw Object.assign(new Error("locked"), { code: "EPERM" })
    },
  })
  expect(calls).toBe(3)
})
