import { describe, expect, spyOn, test } from "bun:test"
import { spawnSync } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { runGuardedHostCommand } from "../src/shell/guarded-command"
import { PidGuard } from "../src/shell/pid-guard"
import { ShellSessionState } from "../src/shell/session-env"
import { armDeadlineTimer, Shell } from "../src/shell/shell"

describe("Round 31: shell/pid-guard zsh recursion and negative PGID protection", () => {
  test("preserves original ZDOTDIR across nested zsh guards and resolves Windows/POSIX shell paths", async () => {
    const prevZdotdir = process.env.ZDOTDIR
    const prevOriginal = process.env._OPENCORVUS_ORIGINAL_ZDOTDIR
    try {
      process.env.ZDOTDIR = "/custom/zsh-home"
      delete process.env._OPENCORVUS_ORIGINAL_ZDOTDIR
      const first = await PidGuard.env("/bin/zsh")
      expect(first._OPENCORVUS_ORIGINAL_ZDOTDIR).toBe("/custom/zsh-home")
      expect(first.ZDOTDIR).toBeDefined()

      process.env.ZDOTDIR = first.ZDOTDIR
      process.env._OPENCORVUS_ORIGINAL_ZDOTDIR = first._OPENCORVUS_ORIGINAL_ZDOTDIR
      const nested = await PidGuard.env("/usr/local/bin/zsh")
      expect(nested.ZDOTDIR).toBe(first.ZDOTDIR)
      expect(nested._OPENCORVUS_ORIGINAL_ZDOTDIR).toBe("/custom/zsh-home")

      delete process.env._OPENCORVUS_ORIGINAL_ZDOTDIR
      const nestedWithoutOriginal = await PidGuard.env("zsh")
      expect(nestedWithoutOriginal._OPENCORVUS_ORIGINAL_ZDOTDIR).toBe("")

      const windowsBash = await PidGuard.env("C:\\Program Files\\Git\\bin\\bash.exe")
      expect(windowsBash.BASH_ENV).toBeDefined()

      const zshenv = await fs.readFile(path.join(first.ZDOTDIR!, ".zshenv"), "utf8")
      expect(zshenv).toContain('"$_OPENCORVUS_ORIGINAL_ZDOTDIR" != "$ZDOTDIR"')
    } finally {
      if (prevZdotdir === undefined) delete process.env.ZDOTDIR
      else process.env.ZDOTDIR = prevZdotdir
      if (prevOriginal === undefined) delete process.env._OPENCORVUS_ORIGINAL_ZDOTDIR
      else process.env._OPENCORVUS_ORIGINAL_ZDOTDIR = prevOriginal
    }
  })

  test("real bash pid-guard blocks positive and negative process-group kill targets while allowing kill -l", async () => {
    const shell = Shell.acceptable()
    const base = (shell.split(/[\\/]/).pop() ?? "").replace(/\.exe$/i, "").toLowerCase()
    if (base !== "bash" && base !== "sh") return

    const guardEnv = await PidGuard.env(shell)
    const testEnv = { ...process.env, ...guardEnv, OPENCORVUS_PROTECTED_PIDS: "999991,999992" }
    const runKill = (cmd: string) =>
      spawnSync(shell, ["-c", `. "$BASH_ENV"; ${cmd}`], {
        env: testEnv,
        encoding: "utf8",
        windowsHide: true,
      })

    const direct = runKill("kill -9 999991")
    const negAfterSig = runKill("kill -9 -999991")
    const negAfterDoubleDash = runKill("kill -- -999992")
    const negAfterFlagS = runKill("kill -s TERM -999991")
    const broadcastNegOne = runKill("kill -9 -1")
    const broadcastDoubleDash = runKill("kill -- -1")
    const groupZero = runKill("kill -TERM 0")
    const groupNegZero = runKill("kill -- -0")
    const nativeListSignal = runKill("builtin kill -l 9")
    const listSignal = runKill("kill -l 9")

    expect({ status: nativeListSignal.status, stdout: nativeListSignal.stdout.trim() }).toEqual({
      status: 0,
      stdout: expect.stringMatching(/^(SIG)?KILL$/),
    })

    expect({
      direct: { status: direct.status, stderr: direct.stderr.trim() },
      negAfterSig: { status: negAfterSig.status, stderr: negAfterSig.stderr.trim() },
      negAfterDoubleDash: { status: negAfterDoubleDash.status, stderr: negAfterDoubleDash.stderr.trim() },
      negAfterFlagS: { status: negAfterFlagS.status, stderr: negAfterFlagS.stderr.trim() },
      broadcastNegOne: { status: broadcastNegOne.status, stderr: broadcastNegOne.stderr.trim() },
      broadcastDoubleDash: { status: broadcastDoubleDash.status, stderr: broadcastDoubleDash.stderr.trim() },
      groupZero: { status: groupZero.status, stderr: groupZero.stderr.trim() },
      groupNegZero: { status: groupNegZero.status, stderr: groupNegZero.stderr.trim() },
      listSignalStatus: listSignal.status,
      listSignalStdout: listSignal.stdout.trim(),
    }).toEqual({
      direct: { status: 1, stderr: "opencorvus: refused to kill protected process 999991" },
      negAfterSig: { status: 1, stderr: "opencorvus: refused to kill protected process -999991" },
      negAfterDoubleDash: { status: 1, stderr: "opencorvus: refused to kill protected process -999992" },
      negAfterFlagS: { status: 1, stderr: "opencorvus: refused to kill protected process -999991" },
      broadcastNegOne: { status: 1, stderr: "opencorvus: refused to kill broadcast/group process target -1" },
      broadcastDoubleDash: { status: 1, stderr: "opencorvus: refused to kill broadcast/group process target -1" },
      groupZero: { status: 1, stderr: "opencorvus: refused to kill broadcast/group process target 0" },
      groupNegZero: { status: 1, stderr: "opencorvus: refused to kill broadcast/group process target -0" },
      listSignalStatus: 0,
      listSignalStdout: nativeListSignal.stdout.trim(),
    })
  })
})

describe("Round 31: shell/session-env pid-guard filtering and case-folded deduplication", () => {
  test("classifies pid-guard runtime env vars as volatile and deduplicates case-variant keys on Windows", async () => {
    expect({
      protectedPids: ShellSessionState.isPersistableEnvKey("OPENCORVUS_PROTECTED_PIDS"),
      bashEnv: ShellSessionState.isPersistableEnvKey("BASH_ENV"),
      zdotdir: ShellSessionState.isPersistableEnvKey("ZDOTDIR"),
      origZdotdir: ShellSessionState.isPersistableEnvKey("_OPENCORVUS_ORIGINAL_ZDOTDIR"),
      normalVar: ShellSessionState.isPersistableEnvKey("APP_MODE"),
    }).toEqual({
      protectedPids: false,
      bashEnv: false,
      zdotdir: false,
      origZdotdir: false,
      normalVar: true,
    })

    const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-session-env-r31-"))
    const sessionID = "ses_r31_case_dedupe"
    try {
      ShellSessionState.update(sessionID, {
        projectRoot: root,
        envDelta: {
          APP_MODE: "dev",
          OPENCORVUS_PROTECTED_PIDS: "1234",
          BASH_ENV: "/tmp/pid-guard.sh",
        },
      })
      ShellSessionState.update(sessionID, {
        projectRoot: root,
        envDelta: { app_mode: "prod" },
      })
      expect(ShellSessionState.getEnv(sessionID)).toEqual(
        process.platform === "win32" ? { app_mode: "prod" } : { APP_MODE: "dev", app_mode: "prod" },
      )
    } finally {
      ShellSessionState.clear(sessionID)
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

describe("Round 31: shell/shell and guarded-command boundaries", () => {
  test("blacklists fish and nu case-insensitively with or without .exe suffix", () => {
    expect({
      winFish: Shell.isBlacklistedShell("C:\\tools\\fish.exe", "win32"),
      winNuUpper: Shell.isBlacklistedShell("C:\\tools\\NU.EXE", "win32"),
      winBash: Shell.isBlacklistedShell("C:\\Program Files\\Git\\bin\\bash.exe", "win32"),
      linuxFish: Shell.isBlacklistedShell("/usr/bin/fish", "linux"),
      linuxZsh: Shell.isBlacklistedShell("/bin/zsh", "linux"),
    }).toEqual({
      winFish: true,
      winNuUpper: true,
      winBash: false,
      linuxFish: true,
      linuxZsh: false,
    })
  })

  test("detectLaunchAddress trims trailing prose punctuation and rejects out-of-range ports", () => {
    expect({
      urlWithPeriod: Shell.detectLaunchAddress("Server ready at http://localhost:3000/."),
      urlInParens: Shell.detectLaunchAddress("Listening (https://127.0.0.1:8443/app)"),
      validHostPort: Shell.detectLaunchAddress("Bound to 127.0.0.1:8080 now"),
      invalidPort: Shell.detectLaunchAddress("Bound to 127.0.0.1:99999 now"),
      zeroPort: Shell.detectLaunchAddress("Bound to localhost:0 now"),
    }).toEqual({
      urlWithPeriod: "http://localhost:3000",
      urlInParens: "https://127.0.0.1:8443/app",
      validHostPort: "http://127.0.0.1:8080",
      invalidPort: undefined,
      zeroPort: undefined,
    })
  })

  test("armDeadlineTimer clamps delays above 32-bit signed max and fires short deadlines once", async () => {
    const spy = spyOn(globalThis, "setTimeout")
    let overflowFired = 0
    const cancelLong = armDeadlineTimer(Date.now() + 3_000_000_000, () => {
      overflowFired += 1
    })
    try {
      const delays = spy.mock.calls.map((call) => call[1])
      expect(delays).toContain(2_147_483_647)
      await new Promise((resolve) => setTimeout(resolve, 15))
      expect(overflowFired).toBe(0)
    } finally {
      cancelLong()
      spy.mockRestore()
    }

    const fired = await new Promise<string>((resolve) => {
      armDeadlineTimer(Date.now() + 10, () => resolve("expired"))
    })
    expect(fired).toBe("expired")
  })

  test("runGuardedHostCommand rejects non-positive or non-finite timeoutMs with RangeError", async () => {
    const results: string[] = []
    for (const timeoutMs of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const outcome = await runGuardedHostCommand({
        command: "echo should-not-run",
        projectDir: os.tmpdir(),
        timeoutMs,
      }).then(
        () => "resolved",
        (error) => (error instanceof RangeError ? "RangeError" : String(error)),
      )
      results.push(outcome)
    }
    expect(results).toEqual(["RangeError", "RangeError", "RangeError", "RangeError"])
  })
})
