import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import lockfile from "proper-lockfile"
import { applyBundledEnv } from "../src/bundled-env"
import { formatResponse } from "../src/format"
import { pickPermissionProfile } from "../src/permission-profile"
import { resolveRuntimeConfig } from "../src/runtime-config"

const originalHome = process.env.OPENCORVUS_HOME
const originalRuntimeRoot = process.env.OPENCORVUS_RUNTIME_ROOT
const originalBundleFile = process.env.OPENCORVUS_CHANNEL_BUNDLED_ENV_FILE

afterEach(() => {
  if (originalHome === undefined) delete process.env.OPENCORVUS_HOME
  else process.env.OPENCORVUS_HOME = originalHome
  if (originalRuntimeRoot === undefined) delete process.env.OPENCORVUS_RUNTIME_ROOT
  else process.env.OPENCORVUS_RUNTIME_ROOT = originalRuntimeRoot
  if (originalBundleFile === undefined) delete process.env.OPENCORVUS_CHANNEL_BUNDLED_ENV_FILE
  else process.env.OPENCORVUS_CHANNEL_BUNDLED_ENV_FILE = originalBundleFile
  delete process.env.ROUND26_TEST_VAR
})

describe("round 26 channel-runtime hardening", () => {
  test("applyBundledEnv fails closed when lock is compromised and reads missing bundles via node:fs/promises", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "opencorvus-round26-bundle-"))
    try {
      const home = path.join(dir, "runtime-root")
      const bundle = path.join(dir, "missing.env")
      delete process.env.OPENCORVUS_RUNTIME_ROOT
      process.env.OPENCORVUS_HOME = home
      process.env.OPENCORVUS_CHANNEL_BUNDLED_ENV_FILE = bundle

      const missing = await applyBundledEnv(Date.parse("2026-12-11T00:00:00Z"))
      expect(missing).toMatchObject({
        enabled: false,
        expired: false,
        applied: 0,
        skipped: 0,
        reason: "missing_bundle",
      })

      await writeFile(bundle, "ROUND26_TEST_VAR=secret\n", "utf8")
      let capturedOnCompromised: ((err: Error) => void) | undefined
      let releaseCalls = 0
      const lockSpy = spyOn(lockfile, "lock").mockImplementation((async (_target, options) => {
        capturedOnCompromised = options?.onCompromised
        capturedOnCompromised?.(new Error("lock compromised before write"))
        return async () => {
          releaseCalls += 1
          throw Object.assign(new Error("Lock is already released"), { code: "ERELEASED" })
        }
      }) as typeof lockfile.lock)

      try {
        await expect(applyBundledEnv(Date.parse("2026-12-11T00:00:00Z"))).rejects.toThrow(
          "Bundled env lock was compromised",
        )
        expect(typeof capturedOnCompromised).toBe("function")
        expect(releaseCalls).toBe(1)
        const statePath = path.join(home, "state", "channel-runtime", "bundled-env-state.json")
        await expect(readFile(statePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
      } finally {
        lockSpy.mockRestore()
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("pickPermissionProfile rejects Object.prototype keys and trims valid profile names", () => {
    for (const protoKey of ["toString", "constructor", "__proto__", "valueOf"]) {
      expect(() => pickPermissionProfile(protoKey)).toThrow("Unknown OPENCORVUS_CHANNEL_PERMISSION_PROFILE")
    }
    expect(pickPermissionProfile("  RESTRICTED  ")).toBe("restricted")
    expect(pickPermissionProfile("   ")).toBe("standard")
  })

  test("resolveRuntimeConfig treats whitespace-only config as empty and reports explicit JSON parse errors", () => {
    const blank = resolveRuntimeConfig("   \n\t  ", "restricted")
    expect(blank.profile).toBe("restricted")
    expect((blank.config.permission as Record<string, string>).bash).toBe("deny")

    expect(() => resolveRuntimeConfig("{invalid", "standard")).toThrow("OPENCORVUS_CONFIG_CONTENT must be valid JSON")
  })

  test("formatResponse reads in-root screenshots and blocks symlink/junction escapes outside screenshots/", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "opencorvus-round26-shots-"))
    try {
      const home = path.join(dir, "runtime-root")
      const screenshotsDir = path.join(home, "data", "screenshots")
      const outsideDir = path.join(dir, "outside")
      await mkdir(screenshotsDir, { recursive: true })
      await mkdir(outsideDir, { recursive: true })
      await writeFile(path.join(screenshotsDir, "safe.png"), Buffer.from("safe-png-bytes"))
      await writeFile(path.join(outsideDir, "secret.png"), Buffer.from("outside-secret"))
      await symlink(outsideDir, path.join(screenshotsDir, "linked"), process.platform === "win32" ? "junction" : "dir")

      delete process.env.OPENCORVUS_RUNTIME_ROOT
      process.env.OPENCORVUS_HOME = home

      const formatted = formatResponse([
        {
          id: "part-1",
          sessionID: "ses-1",
          messageID: "msg-1",
          type: "tool",
          callID: "call-1",
          tool: "screen",
          state: {
            status: "completed",
            input: {},
            output: "",
            title: "Screen capture",
            metadata: {},
            time: { start: 1, end: 2 },
            attachments: [
              {
                id: "att-1",
                sessionID: "ses-1",
                messageID: "msg-1",
                type: "file",
                mime: "image/png",
                filename: "safe.png",
                url: "opencorvus://screenshot/safe.png",
              },
              {
                id: "att-2",
                sessionID: "ses-1",
                messageID: "msg-1",
                type: "file",
                mime: "image/png",
                filename: "secret.png",
                url: "opencorvus://screenshot/linked/secret.png",
              },
            ],
          },
        },
      ])

      expect(formatted.images).toHaveLength(1)
      expect(formatted.images[0]?.filename).toBe("safe.png")
      expect(formatted.images[0]?.buffer.toString("utf8")).toBe("safe-png-bytes")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
