import { afterEach, describe, expect, test } from "bun:test"
import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { Env } from "@/env"
import { Instance } from "@/project/instance"
import { withSkillSourceMutation, withSkillSourceMutations } from "@/skill/reference-lock"
import { SystemTerminal } from "@/system-terminal"
import { launchDetached } from "@/system-terminal/launch"
import fs from "node:fs/promises"
import path from "node:path"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const Round37UpperNotify = BusEvent.define("round37.B.notify", z.object({ id: z.string() }), { tier: 2 })
const Round37LowerNotify = BusEvent.define("round37.a.notify", z.object({ id: z.string() }), { tier: 2 })

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("SystemTerminal.buildCommand quoting and fallback hardening", () => {
  test("rejects CR, LF, and NUL characters in Windows cmd.exe arguments with ConfigError", () => {
    for (const payload of ["safe\recho injected", "safe\necho injected", "safe\0injected"]) {
      expect(() =>
        SystemTerminal.buildCommand({
          platform: "win32",
          cwd: "C:\\workspace",
          terminalApp: "C:\\Windows\\System32\\cmd.exe",
          profile: { command: "cmd.exe", args: [], icon: "terminal" },
          command: "echo",
          args: [payload],
        }),
      ).toThrow(SystemTerminal.ConfigError)
    }
    expect(() =>
      SystemTerminal.buildCommand({
        platform: "win32",
        cwd: "C:\\workspace\nwhoami",
        terminalApp: "C:\\Windows\\System32\\cmd.exe",
      }),
    ).toThrow(SystemTerminal.ConfigError)
  })

  test("rejects NUL bytes in POSIX shell and Windows PowerShell command builders with ConfigError", () => {
    expect(() =>
      SystemTerminal.buildCommand({
        platform: "linux",
        cwd: "/workspace",
        terminalApp: "x-terminal-emulator",
        command: "echo",
        args: ["bad\0arg"],
      }),
    ).toThrow(SystemTerminal.ConfigError)

    expect(() =>
      SystemTerminal.buildCommand({
        platform: "win32",
        cwd: "C:\\workspace",
        terminalApp: "C:\\Windows\\System32\\cmd.exe",
        profile: { command: "pwsh.exe", args: ["-NoLogo"], icon: "powershell" },
        command: "echo",
        args: ["bad\0arg"],
      }),
    ).toThrow(SystemTerminal.ConfigError)
  })

  test("escapes CR and LF in macOS AppleScript do-script string and rejects NUL bytes", () => {
    const spec = SystemTerminal.buildCommand({
      platform: "darwin",
      cwd: "/workspace",
      terminalApp: "/usr/bin/osascript",
      command: "echo",
      args: ["line1\r\nline2"],
    })
    const script = spec.args[1]!
    const doScriptLine = script.split("\n").find((line) => line.startsWith("do script "))
    expect(doScriptLine).toBe(`do script "cd '/workspace'; exec 'echo' 'line1\\r\\nline2'"`)

    expect(() =>
      SystemTerminal.buildCommand({
        platform: "darwin",
        cwd: "/workspace",
        terminalApp: "/usr/bin/osascript",
        command: "echo",
        args: ["bad\0arg"],
      }),
    ).toThrow(SystemTerminal.ConfigError)
  })

  test("falls back from whitespace-only defaultShell to SHELL or sh", () => {
    const originalShell = process.env.SHELL
    try {
      delete process.env.SHELL
      const fallbackSh = SystemTerminal.buildCommand({
        platform: "linux",
        cwd: "/workspace",
        terminalApp: "x-terminal-emulator",
        defaultShell: "   ",
      })
      expect(fallbackSh.args[3]).toBe("cd '/workspace'; exec 'sh'")

      process.env.SHELL = " /bin/zsh "
      const fallbackEnv = SystemTerminal.buildCommand({
        platform: "linux",
        cwd: "/workspace",
        terminalApp: "x-terminal-emulator",
        defaultShell: "   ",
      })
      expect(fallbackEnv.args[3]).toBe("cd '/workspace'; exec '/bin/zsh'")
    } finally {
      if (originalShell === undefined) delete process.env.SHELL
      else process.env.SHELL = originalShell
    }
  })
})

describe("detached launcher and terminal-side command acknowledgements", () => {
  test("reports actual command startup independently from a completed launcher", async () => {
    await using project = await memoryProject()
    const receipt = await launchDetached({
      cwd: project.path,
      env: process.env,
      target: {
        command: process.execPath,
        args: ["-e", "require('node:fs').writeFileSync('start.txt', process.argv[1])", "执行 'quoted'"],
      },
      launcher: adapter => adapter,
      waitForLauncherExit: true,
    })
    expect(SystemTerminal.OpenResponse.parse(receipt)).toEqual({
      processOccurrenceID: expect.stringMatching(/\S/), launcher: "launched", exitCode: 0, signal: null, commandStart: "started",
    })
    expect(await fs.readFile(path.join(project.path, "start.txt"), "utf8")).toBe("执行 'quoted'")
  })

  test("a failed command spawn is observed in the terminal adapter", async () => {
    await using project = await memoryProject()
    const receipt = await launchDetached({
      cwd: project.path, env: process.env,
      target: { command: path.join(project.path, "unavailable-command"), args: [] },
      launcher: adapter => adapter,
      waitForLauncherExit: true,
    })
    expect(receipt).toMatchObject({ launcher: "failed", commandStart: "failed", exitCode: 126 })
  })

  test("an exit after 450 ms carries the actual launcher failure and occurrence", async () => {
    const receipt = await launchDetached({
      cwd: process.cwd(), env: process.env,
      target: { command: process.execPath, args: ["--version"] },
      launcher: () => ({ command: process.execPath, args: ["-e", "setTimeout(() => process.exit(23), 450)"] }),
      waitForLauncherExit: true,
    })
    expect(receipt).toMatchObject({
      processOccurrenceID: expect.stringMatching(/\S/), launcher: "failed", commandStart: "unobserved", exitCode: 23,
    })
  })

  test("a silent launcher times out and retains its detached process", async () => {
    await using project = await memoryProject()
    const receipt = await launchDetached({
      cwd: project.path, env: process.env,
      target: { command: process.execPath, args: ["--version"] },
      launcher: () => ({
        command: process.execPath,
        args: ["-e", "setTimeout(() => require('node:fs').writeFileSync('late.txt', 'alive'), 350)"],
      }),
      waitForLauncherExit: false,
      acknowledgementMs: 100,
    })
    expect(receipt).toMatchObject({ launcher: "timed_out", commandStart: "timed_out", exitCode: null })
    const proof = path.join(project.path, "late.txt")
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline && !(await fs.stat(proof).catch(() => undefined))) await Bun.sleep(25)
    expect(await fs.readFile(proof, "utf8")).toBe("alive")
  })

  test("a successful handoff without the terminal-side acknowledgement records a command timeout", async () => {
    const receipt = await launchDetached({
      cwd: process.cwd(), env: process.env,
      target: { command: process.execPath, args: ["--version"] },
      launcher: () => ({ command: process.execPath, args: ["-e", "process.exit(0)"] }),
      waitForLauncherExit: true,
      acknowledgementMs: 1_000,
    })
    expect(receipt).toMatchObject({ launcher: "launched", commandStart: "timed_out", exitCode: 0 })
  })
})

describe("Env prototype isolation and key validation", () => {
  test("uses a null-prototype store and rejects prototype-chain keys", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: () => {
        expect(Object.getPrototypeOf(Env.all())).toBeNull()
        expect(Env.get("toString")).toBeUndefined()
        expect(Env.get("constructor")).toBeUndefined()
        expect(Env.get("__proto__")).toBeUndefined()

        Env.set("ROUND37_ENV_CONTRACT", "active")
        expect(Env.get("ROUND37_ENV_CONTRACT")).toBe("active")
        Env.remove("ROUND37_ENV_CONTRACT")
        expect(Env.get("ROUND37_ENV_CONTRACT")).toBeUndefined()

        for (const forbidden of ["", "__proto__", "constructor", "prototype"]) {
          expect(() => Env.set(forbidden, "blocked")).toThrow("Invalid environment variable key")
        }
      },
    })
  })
})

describe("BusEvent deterministic en-US ordering", () => {
  test("orders notifyTypes and payloads union options identically using pinned en-US collation", () => {
    const notifyTypes = BusEvent.notifyTypes()
    const lowerNotifyIdx = notifyTypes.indexOf(Round37LowerNotify.type)
    const upperNotifyIdx = notifyTypes.indexOf(Round37UpperNotify.type)
    expect(lowerNotifyIdx).toBeGreaterThanOrEqual(0)
    expect(upperNotifyIdx).toBeGreaterThan(lowerNotifyIdx)

    const union = BusEvent.payloads()
    const payloadTypes = union.options.map((option) => (option as z.ZodObject<{ type: z.ZodLiteral<string> }>).shape.type.value)
    const lowerPayloadIdx = payloadTypes.indexOf(Round37LowerNotify.type)
    const upperPayloadIdx = payloadTypes.indexOf(Round37UpperNotify.type)
    expect(lowerPayloadIdx).toBeGreaterThanOrEqual(0)
    expect(upperPayloadIdx).toBeGreaterThan(lowerPayloadIdx)
  })
})

describe("Skill reference lock key normalization", () => {
  test("deduplicates equivalent filesystem path variants without self-deadlock and serializes concurrent writers", async () => {
    const variantA =
      process.platform === "win32" ? "C:\\Round37SkillLock\\DemoSkill" : "/tmp/round37-skill-lock/demo-skill"
    const variantB =
      process.platform === "win32" ? "c:/round37skilllock/demoskill/" : "/tmp/round37-skill-lock/demo-skill/"

    const dedupResult = await withSkillSourceMutations([variantA, variantB], async () => "deduplicated")
    expect(dedupResult).toBe("deduplicated")

    const events: string[] = []
    let releaseFirst!: () => void
    const firstEntered = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let allowFirstExit!: () => void
    const firstHold = new Promise<void>((resolve) => {
      allowFirstExit = resolve
    })

    const first = withSkillSourceMutation(variantA, async () => {
      events.push("first:start")
      releaseFirst()
      await firstHold
      events.push("first:end")
      return "first"
    })

    await firstEntered
    const second = withSkillSourceMutation(variantB, async () => {
      events.push("second:start")
      events.push("second:end")
      return "second"
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(events).toEqual(["first:start"])
    allowFirstExit()
    expect(await Promise.all([first, second])).toEqual(["first", "second"])
    expect(events).toEqual(["first:start", "first:end", "second:start", "second:end"])
  })

  test("preserves synthetic URI-prefixed source keys verbatim so distinct case-sensitive keys run independently", async () => {
    let arrived = 0
    let releaseBarrier!: () => void
    const bothInside = new Promise<void>((resolve) => {
      releaseBarrier = resolve
    })

    const enter = (key: string) =>
      withSkillSourceMutation(key, async () => {
        arrived += 1
        if (arrived === 2) releaseBarrier()
        await bothInside
        return key
      })

    const [upper, lower] = await Promise.all([enter("market:owner/repo/SkillA"), enter("market:owner/repo/skilla")])
    expect([upper, lower]).toEqual(["market:owner/repo/SkillA", "market:owner/repo/skilla"])
  })
})
