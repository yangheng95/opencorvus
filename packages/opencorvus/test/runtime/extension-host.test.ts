import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Plugin } from "@/plugin"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Instance } from "@/project/instance"
import {
  ExtensionHost,
  ExtensionHostError,
  RUNTIME_PROFILES,
  resolveRuntimeProfile,
  UnknownRuntimeProfileError,
} from "@/runtime/extension-host"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Shell } from "@/shell/shell"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

const originalProfile = process.env.OPENCORVUS_RUNTIME_PROFILE

afterEach(async () => {
  if (originalProfile === undefined) delete process.env.OPENCORVUS_RUNTIME_PROFILE
  else process.env.OPENCORVUS_RUNTIME_PROFILE = originalProfile
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("ExtensionHost reversible container and Runtime Profiles", () => {
  test("executes disposers in strict LIFO order across extensions and within an extension", async () => {
    const events: string[] = []
    const host = ExtensionHost.create({ profile: "studio-full" })

    await host.register({
      id: "ext-alpha",
      kind: "tool-group",
      register(ctx) {
        ctx.registerService("svc-alpha", { ok: true })
        ctx.registerToolProvider("tp-alpha", { tools: ["a"] })
        ctx.registerHook("tool.before", (_event, _input, out) => {
          ;(out as string[]).push("alpha")
        })
        ctx.onDispose(() => {
          events.push("alpha:dispose-1")
        })
        ctx.onDispose(() => {
          events.push("alpha:dispose-2")
        })
        return () => {
          events.push("alpha:returned-disposer")
        }
      },
    })

    await host.register({
      id: "ext-beta",
      kind: "mcp-connector",
      register(ctx) {
        ctx.registerHook("tool.before", (_event, _input, out) => {
          ;(out as string[]).push("beta")
        })
        ctx.onDispose(() => {
          events.push("beta:dispose")
        })
      },
    })

    const hookOutput: string[] = []
    await host.triggerHook("tool.before", {}, hookOutput)
    expect(hookOutput).toEqual(["alpha", "beta"])
    expect(host.getService<{ ok: boolean }>("svc-alpha")).toEqual({ ok: true })
    expect(host.listToolProviders().has("tp-alpha")).toBe(true)

    await host.dispose()
    expect(host.disposed).toBe(true)
    expect(events).toEqual([
      "beta:dispose",
      "alpha:returned-disposer",
      "alpha:dispose-2",
      "alpha:dispose-1",
    ])
    expect(host.getService("svc-alpha")).toBeUndefined()
    expect(host.listServices().size).toBe(0)
    expect(host.listToolProviders().size).toBe(0)
  })

  test("rolls back partial registrations automatically on failure and supports reload", async () => {
    const host = ExtensionHost.create({ profile: "studio-full" })
    const rolledBack: string[] = []

    await expect(
      host.register({
        id: "ext-broken",
        kind: "js-plugin",
        register(ctx) {
          ctx.registerService("ephemeral", { v: 1 })
          ctx.onDispose(() => {
            rolledBack.push("cleaned")
          })
          throw new Error("boom during setup")
        },
      }),
    ).rejects.toThrow("boom during setup")

    expect(rolledBack).toEqual(["cleaned"])
    expect(host.hasExtension("ext-broken")).toBe(false)
    expect(host.getService("ephemeral")).toBeUndefined()

    // Reload cleanly replaces previous hooks/services without duplicate-ID collision
    let version = 1
    const makeDescriptor = () => ({
      id: "ext-reloadable",
      kind: "js-plugin" as const,
      register(ctx: Parameters<Parameters<typeof host.register>[0]["register"]>[0]) {
        const current = version
        ctx.registerService("reloadable-svc", { version: current })
        ctx.registerHook("ping", (_event, _input, out) => {
          ;(out as number[]).push(current)
        })
      },
    })

    await host.register(makeDescriptor())
    const first: number[] = []
    await host.triggerHook("ping", {}, first)
    expect(first).toEqual([1])

    version = 2
    await host.reload(makeDescriptor())
    const second: number[] = []
    await host.triggerHook("ping", {}, second)
    expect(second).toEqual([2])
    expect(host.getService<{ version: number }>("reloadable-svc")).toEqual({ version: 2 })

    // Duplicate service ID across different extensions fails explicitly
    await expect(
      host.register({
        id: "ext-conflict",
        kind: "subsystem",
        register(ctx) {
          ctx.registerService("reloadable-svc", { version: 99 })
        },
      }),
    ).rejects.toBeInstanceOf(ExtensionHostError)

    await host.dispose()
  })

  test("filters extensions by RuntimeProfile and rejects unknown profiles explicitly", async () => {
    expect(resolveRuntimeProfile("cli-minimal")).toBe(RUNTIME_PROFILES["cli-minimal"])
    expect(resolveRuntimeProfile("studio-full")).toBe(RUNTIME_PROFILES["studio-full"])
    expect(() => resolveRuntimeProfile("nonexistent-profile")).toThrow(UnknownRuntimeProfileError)

    const minimalHost = ExtensionHost.create({ profile: "cli-minimal" })
    const summaryStudioOnly = await minimalHost.register({
      id: "studio-daemon",
      kind: "subsystem",
      profiles: ["studio-full"],
      register() {
        throw new Error("must not execute under cli-minimal")
      },
    })
    const summaryShared = await minimalHost.register({
      id: "core-hooks",
      kind: "declarative-hooks",
      register() {},
    })

    expect(summaryStudioOnly).toEqual({ id: "studio-daemon", kind: "subsystem", status: "skipped" })
    expect(summaryShared).toEqual({ id: "core-hooks", kind: "declarative-hooks", status: "registered" })
    expect(minimalHost.hasExtension("studio-daemon")).toBe(false)
    expect(minimalHost.hasExtension("core-hooks")).toBe(true)
    await minimalHost.dispose()
  })

  test("extension events retain their order and declarative project reads track the execution lifecycle", async () => {
    await using project = await memoryProject()
    const dir = path.join(project.path, ".opencorvus")
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, "opencorvus.jsonc"), "{}")
    await Instance.provide({ directory: project.path, fn: async () => {
      const host = await Plugin.extensionHost()
      const events = ["tool.definition", "tool.definition", "experimental.chat.messages.transform",
        "tool.execute.before", "tool.execute.after", "chat.params"]
      const received: string[] = []
      await host.register({
        id: "event-observer",
        kind: "subsystem",
        register(ctx) {
          ctx.registerHook("*", name => { received.push(name) })
        },
      })
      const reads: string[] = []
      const file = Config.projectConfigFile()
      const previous = Config.TestHooks.afterSourceSnapshotRead
      let current = ""
      try {
        Config.TestHooks.afterSourceSnapshotRead = async input => {
          if (input.path === file) reads.push(current)
        }
        for (const name of events) {
          current = name
          await host.triggerHook(name, { tool: "read" }, {})
        }
      } finally {
        Config.TestHooks.afterSourceSnapshotRead = previous
      }
      expect(received).toEqual(events)
      expect(reads).toEqual(["tool.execute.before", "tool.execute.after"])
    } })
  })

  test("unregistering the shell service in a different project retires its original processes", async () => {
    await using owner = await memoryDirectory()
    await using caller = await memoryDirectory()
    const sessionID = "ses_shared"
    const stopped: string[] = []
    const released: string[] = []
    const start = async () => {
      const cwd = Instance.directory
      const command = "setTimeout(() => {}, 120000)"
      const child = await ProcessSupervisor.spawnHostCommand({ executable: process.execPath, args: ["-e", command], cwd })
      BackgroundProcessRegistry.register({
        id: "bg_shared", sessionID, pid: child.pid, command, description: "Wait for service teardown", cwd,
        async stop() {
          await child.terminate()
          await child.settled
          stopped.push(cwd)
          return child.exited
        },
      })
      const result = await PersistentShellRegistry.execute({
        sessionID, shellID: "worker", command: "echo ready", timeoutMs: 15_000, abort: new AbortController().signal,
        spawnInput: {
          shell: Shell.preferred(), cwd, env: process.env, spawn: ProcessSupervisor.spawnHostShell,
          async closeResources() { released.push(cwd) },
        },
      })
      expect(result.stdout.trim()).toBe("ready")
      return child.pid
    }
    const host = await Instance.provide({ directory: owner.path, fn: async () => {
      const host = await Plugin.extensionHost()
      await start()
      return host
    } })
    await Instance.provide({ directory: caller.path, fn: async () => {
      const pid = await start()
      expect(await host.unregister("builtin:shell-runtime")).toBe(true)
      expect({ stopped, released }).toEqual({ stopped: [owner.path], released: [owner.path] })
      expect(BackgroundProcessRegistry.find(sessionID, "bg_shared")).toMatchObject({ pid, status: "running" })
      expect(PersistentShellRegistry.find(sessionID, "worker")).toMatchObject({ commandCount: 1, lastExitCode: 0 })
    } })
    await Instance.disposeAll()
    expect(stopped).toEqual([owner.path, caller.path])
    expect(released).toEqual([owner.path, caller.path])
  }, 60_000)

  test("Plugin converges onto a per-Instance ExtensionHost that disposes cleanly on Instance.dispose", async () => {
    await using project = await memoryProject()
    let capturedHost: Awaited<ReturnType<typeof Plugin.extensionHost>> | undefined
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Plugin.init()
        capturedHost = await Plugin.extensionHost()
        expect(capturedHost.disposed).toBe(false)
        expect(capturedHost.hasExtension("builtin:declarative-hooks")).toBe(true)
        expect(capturedHost.hasExtension("builtin:plugin-bus-bridge")).toBe(true)
      },
    })
    await Instance.disposeAll()
    expect(capturedHost?.disposed).toBe(true)
  })

  test("InstanceBootstrap under cli-minimal mounts core Plugin/Hooks with minimal feature matrix", async () => {
    await using project = await memoryProject()
    process.env.OPENCORVUS_RUNTIME_PROFILE = "cli-minimal"
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        const host = await Plugin.extensionHost()
        expect(host.profile).toEqual(RUNTIME_PROFILES["cli-minimal"])
        expect(host.profile.features).toMatchObject({
          agentLoop: true,
          coreTools: true,
          eventLog: true,
          declarativeHooks: true,
          taskControlPlane: false,
          fileWatcher: false,
          schedulers: false,
        })
        expect(host.hasExtension("builtin:declarative-hooks")).toBe(true)
        expect(host.hasExtension("builtin:plugin-bus-bridge")).toBe(true)
        expect(typeof Bus.subscribe).toBe("function")
      },
    })
  })
})
