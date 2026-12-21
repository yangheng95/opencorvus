import { describe, expect, test } from "bun:test"
import path from "node:path"
import { createInProcessRequest, IN_PROCESS_BASE_URL } from "../src/server/in-process-client"

describe("Round 16: server/in-process-client UTF-8 Basic Auth contract", () => {
  test("encodes non-Latin1 UTF-8 credentials per RFC 7617 and preserves caller-supplied Authorization headers", () => {
    const prevUser = process.env.OPENCORVUS_SERVER_USERNAME
    const prevPass = process.env.OPENCORVUS_SERVER_PASSWORD
    try {
      process.env.OPENCORVUS_SERVER_USERNAME = "管理员"
      process.env.OPENCORVUS_SERVER_PASSWORD = "密码-🔐"

      const expected = `Basic ${Buffer.from("管理员:密码-🔐", "utf8").toString("base64")}`
      const defaultReq = createInProcessRequest(`${IN_PROCESS_BASE_URL}/global/health`)
      const preservedReq = createInProcessRequest(`${IN_PROCESS_BASE_URL}/global/health`, {
        headers: { authorization: "Bearer caller-token" },
      })

      process.env.OPENCORVUS_SERVER_PASSWORD = "   "
      const blankPassReq = createInProcessRequest(`${IN_PROCESS_BASE_URL}/global/health`)

      delete process.env.OPENCORVUS_SERVER_PASSWORD
      const unsetPassReq = createInProcessRequest(`${IN_PROCESS_BASE_URL}/global/health`)

      expect({
        defaultAuth: defaultReq.headers.get("authorization"),
        preservedAuth: preservedReq.headers.get("authorization"),
        blankPassAuth: blankPassReq.headers.get("authorization"),
        unsetPassAuth: unsetPassReq.headers.get("authorization"),
      }).toEqual({
        defaultAuth: expected,
        preservedAuth: "Bearer caller-token",
        blankPassAuth: `Basic ${Buffer.from("管理员:   ", "utf8").toString("base64")}`,
        unsetPassAuth: null,
      })
    } finally {
      if (prevUser === undefined) delete process.env.OPENCORVUS_SERVER_USERNAME
      else process.env.OPENCORVUS_SERVER_USERNAME = prevUser
      if (prevPass === undefined) delete process.env.OPENCORVUS_SERVER_PASSWORD
      else process.env.OPENCORVUS_SERVER_PASSWORD = prevPass
    }
  })
})

describe("Round 16: util/debug-trace safe serialization and bounded key tracking contract", () => {
  test("formats BigInt and cyclic payloads safely and handles >1024 distinct sync trace keys", () => {
    const modulePath = path.resolve(import.meta.dir, "../src/util/debug-trace.ts")
    const script = `
      import { traceBus, traceSync, isBusTraceEnabled } from ${JSON.stringify(modulePath)};
      const cyclic = { label: "bus-node" };
      cyclic.self = cyclic;
      traceBus({ enabled: isBusTraceEnabled(), big: 42n, cyclic });
      for (let i = 0; i < 1100; i++) {
        traceSync("key-" + i, i === 0 ? { big: 7n, cyclic } : {});
      }
      // After 1100 keys with cap 1024, evicted key-0 resets to count=1 on re-entry.
      traceSync("key-0", { reentered: true });
    `
    const run = Bun.spawnSync([process.execPath, "-e", script], {
      env: {
        ...process.env,
        OPENCORVUS_BUS_DISPATCH_TRACE: "1",
        OPENCORVUS_FS_SYNC_TRACE: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    })

    const stderr = run.stderr.toString("utf8")
    const lines = stderr.trim().split(/\r?\n/)
    const reenteredLine = lines[lines.length - 1] ?? ""

    expect(run.exitCode).toBe(0)
    expect(stderr).toContain("[bus-dispatch-trace]")
    expect(stderr).toContain('big="42n"')
    expect(stderr).toContain('"[Circular]"')
    expect(reenteredLine).toContain("[fs-sync-trace]")
    expect(reenteredLine).toContain('name="key-0"')
    expect(reenteredLine).toContain("count=1")
    expect(reenteredLine).toContain("reentered=true")
  })
})
