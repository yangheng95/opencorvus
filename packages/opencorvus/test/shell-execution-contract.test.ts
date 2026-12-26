import { afterAll, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { NodeProcess } from "@opencorvus-ai/util/process-node"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { permissionDescriptor } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { PtyHost } from "@/pty/host"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { Shell } from "@/shell/shell"
import { SystemTerminal } from "@/system-terminal"
import { BashTool } from "@/tool/bash"
import { executeBashPty } from "@/tool/bash-pty"
import { createToolExecutionDeadline } from "@/tool/execution-deadline"
import { Tool } from "@/tool/tool"
import { conversationAuthority } from "./fixture/conversation-authority"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

async function context(abort = new AbortController().signal): Promise<Tool.Context> {
  const session = await Session.create({ kind: "assistant", title: "Shell contract" })
  return {
    sessionID: session.id,
    messageID: Identifier.ascending("message"),
    callID: Identifier.ascending("part"),
    agent: "coding",
    abort,
    messages: [],
    metadata() {},
    executionSurface: Tool.executionSurface(["bash"], []),
    executionAuthority: await conversationAuthority(session.id),
  }
}

test("a prepared PTY child receives precisely the caller's environment", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const hostName = "OC_HOST_" + crypto.randomUUID().replaceAll("-", "")
      const env = { ...process.env, OC_CHILD: "prepared" }
      process.env[hostName] = "host"
      const output: string[] = []
      const exited = Promise.withResolvers<number | null>()
      try {
        const info = await PtyHost.startPrepared({
          command: {
            command: process.execPath,
            args: [
              "-e",
              `const owner = process.platform === "win32" ? process.ppid : process.pid
               console.log(owner + ":" + process.env.OC_CHILD + ":" + (process.env.${hostName} ?? "clean"))`,
            ],
            cwd: project.path,
            directory: project.path,
            env,
          },
          onData: (_, chunk) => output.push(chunk),
          onExit: (_, event) => exited.resolve(event.exitCode),
        })
        try {
          expect(await exited.promise).toBe(0)
          expect(output.join("")).toContain(`${info.pid}:prepared:clean`)
        } finally {
          if (info.id) await PtyHost.remove({ id: info.id })
        }
      } finally {
        delete process.env[hostName]
      }
    },
  })
})

test.skipIf(process.platform === "win32")("a POSIX terminal drains the complete final frame before reporting exit", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const output: string[] = []
      const exited = Promise.withResolvers<number | null>()
      const info = await PtyHost.startPrepared({
        command: {
          command: process.execPath,
          args: ["-e", 'process.stdout.write("x".repeat(131072) + "end"); process.exitCode = 7'],
          cwd: project.path,
          directory: project.path,
          env: process.env,
        },
        onData: (_, chunk) => output.push(chunk),
        onExit: (_, event) => exited.resolve(event.exitCode),
      })
      try {
        expect(await exited.promise).toBe(7)
        expect(output.join("")).toBe("x".repeat(131072) + "end")
      } finally {
        if (info.id) await PtyHost.remove({ id: info.id })
      }
    },
  })
})

test.each(["cancelled", "timeout"])("PTY %s preserves the reason and both physical cleanup failures", async (termination) => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const controller = new AbortController()
      const ctx = await context(controller.signal)
      const timeout = termination === "timeout" ? 1 : 20000
      using deadline = createToolExecutionDeadline({ signal: ctx.abort, timeoutMs: timeout, settlementMs: 5000 })
      const reason = termination === "timeout" ? deadline.timeoutReason : new Error("cancelled by caller")
      const removal = new Error("terminal release failed")
      const network = new Error("network cleanup failed")
      const start = PtyHost.startPrepared
      const remove = PtyHost.remove
      const launch = spyOn(PtyHost, "startPrepared").mockImplementation(async (input) => {
        const info = await start(input)
        if (termination === "cancelled") controller.abort(reason)
        return info
      })
      const cleanup = spyOn(PtyHost, "remove").mockImplementation(async (input) => {
        await remove(input)
        throw removal
      })
      try {
        await expect(executeBashPty({
          ctx, deadline, cwd: project.path, shell: Shell.acceptable(), childEnv: { ...process.env },
          command: "read value", effectiveCommand: "read value", description: "wait for input",
          timeout, backgroundLease: 20000, closeSandboxNetwork: async () => { throw network },
        })).rejects.toMatchObject({
          name: "AggregateError", termination, cause: reason, errors: [removal, network],
        })
      } finally {
        cleanup.mockRestore()
        launch.mockRestore()
      }
    },
  })
})

test("Windows token enforcement returns SANDBOX_UNAVAILABLE for both restricted PTY modes", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ctx = await context()
      const windows = Sandbox.detectBackend({ platform: "win32" })
      const detect = spyOn(Sandbox, "detectBackend").mockReturnValue(windows)
      try {
        for (const mode of ["workspace-write", "read-only"] as const) {
          await Config.updateProjectPatch({ sandbox: { mode } })
          const bash = await BashTool.init()
          await expect(bash.execute({ command: "echo test", description: "check token", tty: true }, ctx))
            .rejects.toMatchObject({ name: "SandboxUnavailableError", code: "SANDBOX_UNAVAILABLE", mode })
        }
      } finally {
        detect.mockRestore()
      }
    },
  })
})

test("persistent shell permissions and the single execution policy use its observed directory", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const nested = path.join(project.path, "nested")
      await fs.mkdir(nested)
      await Config.updateProjectPatch({ sandbox: { mode: "full-access" } })
      const ctx = await context()
      const bash = await BashTool.init()
      const first = await bash.execute({ shell_id: "work", command: "cd nested", description: "change directory" }, ctx)
      expect(first.metadata.exit).toBe(0)
      expect(PersistentShellRegistry.find(ctx.sessionID, "shell:work")?.cwd).toBe(nested)
      const args = { shell_id: "work", command: "pwd", description: "show directory" }
      const descriptor = await permissionDescriptor({
        providerKind: "builtin", providerID: "bash", toolName: "bash", args, sessionID: ctx.sessionID,
      }, await Config.get())
      expect(descriptor?.scope.resource).toMatchObject({ working_directory: nested })
      const resolve = spyOn(Sandbox, "resolvePolicy")
      try {
        const result = await bash.execute(args, ctx)
        expect(result.metadata.exit).toBe(0)
        expect(result.output).toContain("nested")
        expect(resolve.mock.calls.map(([root, options]) => [root, options?.cwd])).toEqual([[project.path, nested]])
      } finally {
        resolve.mockRestore()
      }
      const explicit = await bash.execute({ ...args, workdir: "." }, ctx)
      expect(explicit.metadata.exit).toBe(0)
      expect(PersistentShellRegistry.find(ctx.sessionID, "shell:work")?.cwd).toBe(project.path)
    },
  })
})

test("both system terminal launch paths deliver profile.env to the launcher", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await Config.updateProjectPatch({
        terminal: {
          default_profile_id: "sample",
          profiles: { sample: { label: "Sample", command: process.execPath, args: [], env: { OC_PROFILE: "selected" } } },
        },
      })
      const original = NodeProcess.spawn
      const launcher = spyOn(NodeProcess, "spawn").mockImplementation((request) => original({
        ...request,
        windowsHide: true,
        windowsVerbatimArguments: false,
        command: {
          executable: process.execPath,
          args: ["-e", "require('node:fs').appendFileSync('launch.txt', process.env.OC_PROFILE + ';')"],
        },
      }))
      const previous = process.env.OPENCORVUS_SYSTEM_TERMINAL_BIN
      process.env.OPENCORVUS_SYSTEM_TERMINAL_BIN = process.execPath
      try {
        await SystemTerminal.open({ cwd: project.path, profileID: "sample" })
        await SystemTerminal.openCommand({ cwd: project.path, terminalProfileID: "sample", command: "echo" })
        expect(await fs.readFile(path.join(project.path, "launch.txt"), "utf8")).toBe("selected;selected;")
      } finally {
        if (previous === undefined) delete process.env.OPENCORVUS_SYSTEM_TERMINAL_BIN
        else process.env.OPENCORVUS_SYSTEM_TERMINAL_BIN = previous
        launcher.mockRestore()
      }
    },
  })
})
