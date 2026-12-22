import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { asSchema, tool as aiTool } from "ai"
import z from "zod"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Memory } from "@/memory"
import { MemoryInjection } from "@/memory/injection"
import { Instance } from "@/project/instance"
import { ProviderTransform } from "@/provider/transform"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { Session } from "@/session"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionPrompt } from "@/session/prompt"
import { InstructionPrompt } from "@/session/instruction"
import { LLM } from "@/session/llm"
import {
  createSubagentWorktree,
  inspectSubagentWorktree,
  removeSubagentWorktree,
} from "@/session/subagent-worktree"
import { MemoryTool } from "@/tool/memory"
import { ReadTool } from "@/tool/read"
import { conversationAuthority } from "./fixture/conversation-authority"
import { controlledProviderDefinition, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { Tool } from "@/tool/tool"
import { Filesystem } from "@/util/filesystem"
import { hostGit } from "@/util/git"
import { withTimeout } from "@/util/await-with-timeout"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

describe("Harness Round 7: Sandbox Redirect Guard, Instruction/Memory LRU & Single-Flight, Worktree Streaming/Settlement, MemoryTool & LLM Bounds", () => {
  test("R7-1a: InstructionPrompt.sessionSystem enforces Sandbox egress policy, redirect hop validation, and remote byte limit", async () => {
    await using project = await memoryProject("r7-instruction-sandbox")
    const server = http.createServer((req, res) => {
      if (req.url === "/redirect-blocked") {
        res.writeHead(302, { location: "http://blocked.invalid/rules.md" })
        res.end()
        return
      }
      if (req.url === "/oversized") {
        res.writeHead(200, { "content-type": "text/plain" })
        res.end("A".repeat(InstructionPrompt.MAX_REMOTE_INSTRUCTION_BYTES + 1024))
        return
      }
      res.writeHead(200, { "content-type": "text/plain" })
      res.end("SAFE_REMOTE_RULE")
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as AddressInfo).port

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Retry remote instructions" })
          // 1. Explicit allow_network: false rejects remote instruction URL via Sandbox policy.
          await Config.updateProjectPatch({
            sandbox: { mode: "workspace-write", allow_network: false },
            instructions: [`http://127.0.0.1:${port}/safe`],
          })
          await expect(InstructionPrompt.sessionSystem(session.id)).rejects.toThrow(/Sandbox network policy/i)

          // 2. Explicit allowed_domains allows 127.0.0.1 on hop 0, then blocks 302 hop to blocked.invalid.
          await Config.updateProjectPatch({
            sandbox: { mode: "workspace-write", allow_network: false, allowed_domains: ["127.0.0.1"] },
            instructions: [`http://127.0.0.1:${port}/redirect-blocked`],
          })
          await expect(InstructionPrompt.sessionSystem(session.id)).rejects.toThrow(/blocked\.invalid/i)

          // 3. Oversized response (> 256 KiB) is rejected by bounded body reader.
          await Config.updateProjectPatch({
            sandbox: { mode: "workspace-write", allow_network: false, allowed_domains: ["127.0.0.1"] },
            instructions: [`http://127.0.0.1:${port}/oversized`],
          })
          await expect(InstructionPrompt.sessionSystem(session.id)).rejects.toThrow(/exceeds .* byte limit/i)

          // 4. Allowed bounded remote instruction succeeds.
          await Config.updateProjectPatch({
            sandbox: { mode: "workspace-write", allow_network: false, allowed_domains: ["127.0.0.1"] },
            instructions: [`http://127.0.0.1:${port}/safe`],
          })
          const loaded = await InstructionPrompt.sessionSystem(session.id)
          expect(loaded.join("\n")).toContain("SAFE_REMOTE_RULE")
        },
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test("a failed instruction batch closes its active response before a clean session retry", async () => {
    await using project = await memoryDirectory()
    const streaming = Promise.withResolvers<void>()
    const closed = Promise.withResolvers<void>()
    let retry = false
    const server = http.createServer((req, res) => {
      if (retry) {
        res.end("fresh " + req.url)
        return
      }
      if (req.url === "/stream") {
        res.once("close", () => closed.resolve())
        res.write("incomplete rule")
        streaming.resolve()
        return
      }
      void streaming.promise.then(() => {
        res.writeHead(503)
        res.end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({ instructions: [base + "/stream", base + "/rules"] })
          const session = await Session.create({ kind: "assistant", title: "Interrupted instruction batch" })
          await expect(InstructionPrompt.sessionSystem(session.id)).rejects.toThrow("/rules returned HTTP 503")
          await withTimeout(closed.promise, 2_000, "Close sibling instruction response")
          retry = true
          expect(await InstructionPrompt.sessionSystem(session.id)).toEqual([
            `Instructions from: ${base}/stream\nfresh /stream`,
            `Instructions from: ${base}/rules\nfresh /rules`,
          ])
        },
      })
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test("interrupting a cold instruction request leaves the next turn its own rule snapshot", async () => {
    await using project = await memoryDirectory()
    const provider = startControlledStreamingProvider({ autoRelease: true })
    const started = Promise.withResolvers<void>()
    const ended = Promise.withResolvers<string>()
    let reads = 0
    const rules = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        if (++reads > 1) return new Response("Use the revised retention policy.")
        const timer = setTimeout(() => ended.resolve("response"), 2_000)
        request.signal.addEventListener("abort", () => {
          clearTimeout(timer)
          ended.resolve("disconnect")
        }, { once: true })
        started.resolve()
        await ended.promise
        return new Response("Use the earlier retention policy.")
      },
    })
    try {
      await Instance.provide({ directory: project.path, fn: async () => {
        const model = { providerID: "local-rules", modelID: "session-prompt-owner-model" }
        await Config.updateProjectPatch({
          instructions: [rules.url.href],
          provider: { [model.providerID]: controlledProviderDefinition(model.modelID, provider.apiURL) },
        })
        const session = await Session.create({ kind: "assistant", title: "Review retention" })
        const port = SessionHarnessDriver.open(session.id)
        const submit = (text: string) => port.submit({ type: "user_turn", agent: "chat", model, text, wait: true })
        const folder = path.join(project.path, "policies")
        await fs.mkdir(folder)
        await fs.writeFile(path.join(folder, "AGENTS.md"), "Retain invoices.")
        const pending = submit("Review the original plan.").catch(error => error)
        await Promise.race([started.promise, pending])
        // A directory observation joins the cold snapshot without starting a load of its own.
        const reader = new AbortController()
        const reason = new Error("Withdraw the directory observation")
        const page = InstructionPrompt.deliver({
          sessionID: session.id, messageID: Identifier.ascending("message"), messages: [], abort: reader.signal,
        }, [path.join(folder, "invoice.txt")], "Invoice 34").catch(error => error)
        reader.abort(reason)
        expect((await port.submit({ type: "interrupt" })).detail).toMatchObject({ interrupted: true, aborted: true })
        expect(await pending).toMatchObject({ name: "ExecutionCancellationError" })
        expect(await page).toBe(reason)
        await SessionPrompt.waitForFinish(session.id, project.path)
        await submit("Review the revised plan.")
        await SessionPrompt.release(session.id, project.path)
        const request = provider.promptRequests().at(-1)!
        expect({ ended: await ended.promise, reads }).toEqual({ ended: "disconnect", reads: 2 })
        expect(JSON.stringify(request.body)).toContain("Use the revised retention policy.")
      } })
    } finally {
      await rules.stop(true)
      await provider.server.stop(true)
    }
  }, 90_000)

  test("parallel session prefixes share a cold instruction request through capacity pressure", async () => {
    await using project = await memoryDirectory()
    const rule = path.join(project.path, "AGENTS.md")
    await fs.writeFile(rule, "FIRST_RULE")
    await Instance.provide({ directory: project.path, fn: async () => {
      const ids: string[] = []
      for (let i = 0; i < 257; i++) {
        ids.push((await Session.create({ kind: "assistant", title: "Project rules " + i })).id)
      }
      const received = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const read = Filesystem.readText
      using reads = spyOn(Filesystem, "readText").mockImplementation(async file => {
        const content = await read(file)
        if (file === rule && content === "FIRST_RULE") {
          received.resolve()
          await release.promise
        }
        return content
      })
      const first = InstructionPrompt.sessionSystem(ids[0]!)
      try {
        await Promise.race([received.promise, first])
        await fs.writeFile(rule, "NEXT_RULE")
        const siblings = ids.slice(1).map(id => InstructionPrompt.sessionSystem(id))
        const joined = InstructionPrompt.sessionSystem(ids[0]!)
        release.resolve()
        const [prefix, repeated, ...others] = await Promise.all([first, joined, ...siblings])
        expect(prefix).toEqual([`Instructions from: ${rule}\nFIRST_RULE`])
        expect(repeated).toEqual(prefix)
        expect(others).toEqual(siblings.map(() => [`Instructions from: ${rule}\nNEXT_RULE`]))
        expect(reads.mock.calls.filter(([file]) => file === rule)).toHaveLength(ids.length)
      } finally {
        release.resolve()
      }
    } })
  }, 90_000)

  test("R7-1b: InstructionPrompt.sessionSystem deduplicates concurrent cold loads, refreshes LRU recency, and drops stale loads cleared mid-flight", async () => {
    await using project = await memoryProject("r7-instruction-lru-sf")
    let version = 1
    let fetches = 0
    const slowFetch = Promise.withResolvers<() => void>()
    const server = http.createServer((_req, res) => {
      fetches += 1
      const currentVersion = version
      const send = () => {
        res.writeHead(200, { "content-type": "text/plain" })
        res.end(`REMOTE_V${currentVersion}`)
      }
      if (currentVersion === 2) {
        slowFetch.resolve(send)
        return
      }
      setTimeout(send, 20)
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as AddressInfo).port

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            instructions: [`http://127.0.0.1:${port}/rules.md`],
          })

          // 4 concurrent cold loads for the same session execute exactly 1 HTTP fetch.
          const hotSession = (await Session.create({ kind: "assistant", title: "Long-lived instruction prefix" })).id
          const parallel = await Promise.all([
            InstructionPrompt.sessionSystem(hotSession),
            InstructionPrompt.sessionSystem(hotSession),
            InstructionPrompt.sessionSystem(hotSession),
            InstructionPrompt.sessionSystem(hotSession),
          ])
          expect(fetches).toBe(1)
          for (const entry of parallel) {
            expect(entry.join("\n")).toContain("REMOTE_V1")
          }

          // Clear mid-flight: start V2 slow load, clearSession before it finishes, then request V3.
          version = 2
          InstructionPrompt.clearSession(hotSession)
          const controller = new AbortController()
          const withdrawn = InstructionPrompt.sessionSystem(hotSession, controller.signal)
          const stalePromise = InstructionPrompt.sessionSystem(hotSession)
          const releaseSlowFetch = await slowFetch.promise
          const reason = new Error("Withdraw only the first reader")
          controller.abort(reason)
          await expect(withdrawn).rejects.toBe(reason)
          InstructionPrompt.clearSession(hotSession)
          version = 3
          releaseSlowFetch()
          const staleResult = await stalePromise
          expect(staleResult.join("\n")).toContain("REMOTE_V2")

          // Because clearSession happened mid-flight, V2 was NOT cached; next call fetches V3!
          const freshResult = await InstructionPrompt.sessionSystem(hotSession)
          expect(freshResult.join("\n")).toContain("REMOTE_V3")
          const fetchesBeforeEphemerals = fetches

          // True LRU: touch hotSession periodically across 300 ephemeral sibling sessions.
          await Config.updateProjectPatch({ instructions: [] })
          for (let i = 0; i < 300; i += 1) {
            const sibling = await Session.create({ kind: "assistant", title: `Short-lived prefix ${i}` })
            await InstructionPrompt.sessionSystem(sibling.id)
            if (i % 100 === 0) {
              const hot = await InstructionPrompt.sessionSystem(hotSession)
              expect(hot.join("\n")).toContain("REMOTE_V3")
            }
          }
          const hotAfterSweep = await InstructionPrompt.sessionSystem(hotSession)
          expect(hotAfterSweep.join("\n")).toContain("REMOTE_V3")
          expect(fetches).toBe(fetchesBeforeEphemerals)
        },
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 60_000)

  test("R7-1c: parallel reads share scoped claims, and retry reloads the selected rule", async () => {
    await using project = await memoryProject("r7-instruction-resolve-cache")
    const nestedDir = path.join(project.path, "packages", "alpha")
    await fs.mkdir(nestedDir, { recursive: true })
    await fs.writeFile(path.join(project.path, "AGENTS.md"), "ROOT_INSTR\n", "utf8")
    await fs.writeFile(path.join(nestedDir, "AGENTS.md"), "ALPHA_INSTR\n", "utf8")
    await fs.writeFile(path.join(nestedDir, "a.ts"), "export const a = 1\n", "utf8")
    await fs.writeFile(path.join(nestedDir, "b.ts"), "export const b = 2\n", "utf8")
    await fs.writeFile(path.join(project.path, "root.ts"), "export const root = 0\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Parallel read claims" })
        const context = { sessionID: session.id, messageID: Identifier.ascending("message"), messages: [] }
        expect((await InstructionPrompt.sessionSystem(session.id)).join("\n")).toContain("ROOT_INSTR")
        const rootResolved = await InstructionPrompt.resolve(context, path.join(project.path, "root.ts"))

        // Parallel reads in the same step resolve nested AGENTS.md exactly once via claim deduplication.
        const [first, second] = await Promise.all([
          InstructionPrompt.resolve(context, path.join(nestedDir, "a.ts")),
          InstructionPrompt.resolve(context, path.join(nestedDir, "b.ts")),
        ])
        const combined = [...rootResolved, ...first, ...second]
        expect(combined).toHaveLength(1)
        expect(Filesystem.normalizeForCompare(combined[0]!.filepath)).toBe(
          Filesystem.normalizeForCompare(path.join(nestedDir, "AGENTS.md")),
        )

        InstructionPrompt.clear(context.messageID)
        const afterClear = await InstructionPrompt.resolve(context, path.join(nestedDir, "a.ts"))
        expect(afterClear).toHaveLength(1)
      },
    })
  })

  test("read delivers each scoped rule once across frozen config, imports and checkpoint refresh", async () => {
    await using project = await memoryProject("frozen-rule-sources")
    const folder = path.join(project.path, "library")
    const guide = path.join(folder, "AGENTS.md")
    const source = path.join(folder, "item.txt")
    const top = path.join(project.path, "AGENTS.md")
    const marker = "LIBRARY_RULE"
    await fs.mkdir(folder)
    await fs.writeFile(guide, marker)
    await fs.writeFile(source, "data for reading")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Frozen instruction sources" })
        const executionAuthority = await conversationAuthority(sessionID)
        const read = await ReadTool.init()
        async function locations() {
          const prefix = await InstructionPrompt.sessionSystem(sessionID)
          const result = await read.execute({ filePath: source }, {
            sessionID,
            messageID: Identifier.ascending("message"),
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            executionAuthority,
            executionSurface: Tool.executionSurface(["read"], []),
            metadata() {},
          })
          expect(result.output).toContain("1: data for reading")
          return [
            ...prefix.join("\n").split(marker).slice(1).map(() => "system"),
            ...result.output.split(marker).slice(1).map(() => "read"),
          ]
        }
        await Config.updateProjectPatch({ instructions: ["library/AGENTS.md"] })
        expect(await locations()).toEqual(["system"])
        await Config.updateProjectPatch({ instructions: [] })
        expect(await locations()).toEqual(["system"])

        InstructionPrompt.clearSession(sessionID)
        await InstructionPrompt.sessionSystem(sessionID)
        await Config.updateProjectPatch({ instructions: ["library/AGENTS.md"] })
        expect(await locations()).toEqual(["read"])

        InstructionPrompt.clearSession(sessionID)
        await fs.writeFile(guide, "")
        await InstructionPrompt.sessionSystem(sessionID)
        await fs.writeFile(guide, marker)
        expect(await locations()).toEqual(["read"])

        InstructionPrompt.clearSession(sessionID)
        await Config.updateProjectPatch({ instructions: [] })
        await fs.writeFile(top, "Root\n@./library/AGENTS.md\n")
        await fs.writeFile(guide, marker + "\n@../AGENTS.md\n")
        expect(await locations()).toEqual(["system"])
      },
    })
  }, 30_000)

  test.each(["./library/", "./policy.md/chapter"])(
    "instruction imports keep %s as prose alongside real files in the prefix and read result",
    async reference => {
      await using project = await memoryProject("rule-path-types")
      const folder = path.join(project.path, "library")
      const guide = path.join(folder, "AGENTS.md")
      const source = path.join(folder, "item.txt")
      const local = path.join(folder, "units.md")
      const rootText = `See @${reference} and @./policy.md, @library/../policy.md, @./policy.md`
      await fs.mkdir(folder)
      await fs.writeFile(path.join(project.path, "AGENTS.md"), rootText)
      await fs.writeFile(path.join(project.path, "policy.md"), "Report totals.\n@./AGENTS.md")
      await fs.writeFile(guide, "Example \\@sample.md. See @../policy.md, @../library/ and @./units.md, @units.md, @./units.md")
      await fs.writeFile(path.join(folder, "sample.md"), "Use months.")
      await fs.writeFile(local, "Use grams.\n@../policy.md\n@./units.md")
      await fs.writeFile(source, "25")
      await Instance.provide({ directory: project.path, fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Instruction file imports" })
        using probes = spyOn(Filesystem, "normalizePath")
        const prefix = await InstructionPrompt.sessionSystem(session.id)
        expect(prefix).toContainEqual(expect.stringContaining(rootText))
        expect(prefix).toContainEqual(expect.stringContaining("Report totals."))
        const result = await (await ReadTool.init()).execute({ filePath: source }, {
          sessionID: session.id, messageID: Identifier.ascending("message"),
          agent: "coding", abort: new AbortController().signal, messages: [],
          executionAuthority: await conversationAuthority(session.id),
          executionSurface: Tool.executionSurface(["read"], []),
          metadata() {},
        })
        expect(result.metadata).toMatchObject({ loaded: [guide, local] })
        expect(result.output).toContain("1: 25")
        expect(result.output).toContain("Use grams.")
        const policy = path.join(project.path, "policy.md")
        expect(probes.mock.calls.map(([file]) => file).filter(file => file === policy || file === local))
          .toEqual([policy, local])
      } })
    },
    30_000,
  )

  test("batched file observations walk each new directory branch in first-read order", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      const root = path.join(Instance.directory, "orders")
      const left = path.join(root, "west", "daily")
      const right = path.join(root, "east")
      const rules = [root, left, right].map(dir => path.join(dir, "AGENTS.md"))
      for (const file of rules) {
        await fs.mkdir(path.dirname(file), { recursive: true })
        await fs.writeFile(file, "Report totals for " + path.basename(path.dirname(file)))
      }
      const pages = Array.from({ length: 32 }, (_, i) => path.join(left, i + ".txt"))
      const context = {
        sessionID: Identifier.ascending("session"), messageID: Identifier.ascending("message"), messages: [],
      }
      using bounds = spyOn(Filesystem, "contains")
      const result = await InstructionPrompt.deliver(context, [
        ...pages, path.join(root, "index.txt"), path.join(right, "today.txt"), pages[0]!,
      ], "Batch")
      expect(result.metadata.loaded).toEqual(rules)
      expect(bounds.mock.calls.map(([, dir]) => dir)).toEqual([left, right])
    } })
  })

  test("parallel observations share physical rule reads and keep their own pages", async () => {
    await using project = await memoryDirectory()
    const dir = path.join(project.path, "orders")
    const other = path.join(project.path, "unruled")
    await fs.mkdir(other)
    const guide = path.join(dir, "AGENT.md")
    const shared = path.join(project.path, "shared.md")
    await fs.mkdir(dir)
    await fs.writeFile(guide, "Keep the original order.\n@../shared.md\n")
    await fs.writeFile(shared, "Count once.\n@./orders/AGENT.md\n")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Parallel scoped observations" })
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID, role: "user", author: "user",
        time: { created: Date.now() }, agent: "coding", model: { providerID: "local", modelID: "rules" },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"), sessionID, messageID: user.id,
        type: "text", kind: "user_content", text: "Inspect the order pages.",
      })
      const history = await Session.messages({ sessionID })
      expect(history[0]?.info.id).toBe(user.id)
      let scans = 0
      const messages = new Proxy(history, {
        get(target, key, receiver) {
          if (key === Symbol.iterator) scans++
          return Reflect.get(target, key, receiver)
        },
      })
      const messageID = Identifier.ascending("message")
      const context = { sessionID, messageID, messages }
      const pages = Array.from({ length: 8 }, (_, i) => `image ${i}`)
      const reads = spyOn(Filesystem, "readText")
      try {
        const plain = await InstructionPrompt.deliver(context, [path.join(other, "first.png")], "first page")
        expect(plain.output).toBe("first page")
        const results = await Promise.all(pages.map((page, i) =>
          InstructionPrompt.deliver(context, [path.join(dir, `${i}.png`)], page),
        ))
        expect(results.map(result => result.output.split("\n")[0])).toEqual(pages)
        expect(results.flatMap(result => result.metadata.loaded)).toEqual([guide, shared])
        expect(scans).toBe(1)
        expect(results.find(result => result.metadata.loaded.length)?.output).toContain("Count once.")
        expect(reads.mock.calls.map(([file]) => file).filter(file => file === guide || file === shared))
          .toEqual([guide, shared])
        InstructionPrompt.clear(messageID)
        await fs.writeFile(shared, "Use the updated rate.")
        const retry = await InstructionPrompt.deliver(context, [path.join(dir, "next.png")], "next")
        expect(retry.metadata.loaded).toEqual([guide, shared])
        expect(retry.output).toContain("Use the updated rate.")
        expect(scans).toBe(2)
      } finally {
        reads.mockRestore()
      }
    } })
  }, 30_000)

  test("withdrawing a read during a rule import leaves the same message free to deliver the rules", async () => {
    await using project = await memoryDirectory()
    const dir = path.join(project.path, "invoices")
    const filePath = path.join(dir, "order.txt")
    const guide = path.join(dir, "AGENTS.md")
    const rates = path.join(dir, "rates.md")
    await fs.mkdir(dir)
    await fs.writeFile(filePath, "Invoice 34")
    await fs.writeFile(guide, "Use the original currency.\n@./rates.md")
    await fs.writeFile(rates, "Use 132 basis points.")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant" })
      const executionAuthority = await conversationAuthority(sessionID)
      const tool = await ReadTool.init()
      const messageID = Identifier.ascending("message")
      const read = (abort: AbortSignal) => tool.execute({ filePath }, {
        sessionID, messageID, abort, agent: "coding", messages: [], executionAuthority,
        executionSurface: Tool.executionSurface(["read"], []), metadata() {},
      })
      const controller = new AbortController()
      const reason = new Error("Withdraw the invoice read")
      const readText = Filesystem.readText
      using observation = spyOn(Filesystem, "readText").mockImplementation(async (...args) => {
        const text = await readText(...args)
        if (args[0] === rates) controller.abort(reason)
        return text
      })
      const first = await read(controller.signal).catch(error => error)
      const retry = await read(new AbortController().signal)
      const following = await read(new AbortController().signal)
      expect([retry.metadata, following.metadata]).toEqual([
        expect.objectContaining({ loaded: [guide, rates] }),
        expect.objectContaining({ loaded: [] }),
      ])
      expect(retry.output).toContain("1: Invoice 34")
      expect(retry.output).toContain("Use 132 basis points.")
      expect(first).toBe(reason)
    } })
  }, 60_000)

  test("a late rule read belongs to the cleared attempt when its message retries", async () => {
    await using project = await memoryDirectory()
    const folder = path.join(project.path, "regional")
    const guide = path.join(folder, "AGENT.md")
    const files = [path.join(folder, "order.png")]
    await fs.mkdir(folder)
    await fs.writeFile(guide, "Use 137 basis points.")
    await Instance.provide({ directory: project.path, fn: async () => {
      const context = {
        sessionID: Identifier.ascending("session"), messageID: Identifier.ascending("message"), messages: [],
      }
      const previous = InstructionPrompt.deliver(context, files, "old page")
      InstructionPrompt.clear(context.messageID)
      expect((await previous).output).toContain("Use 137 basis points.")
      await fs.writeFile(guide, "Use 194 basis points.")
      const retry = await InstructionPrompt.deliver(context, files, "new page")
      expect(retry.metadata).toEqual({ loaded: [guide], instructionStart: "new page".length })
      expect(retry.output).toContain("Use 194 basis points.")
      const nested = path.join(folder, "export")
      const inner = path.join(nested, "AGENTS.md")
      await fs.mkdir(nested)
      await fs.writeFile(inner, "Export cents.")
      const later = await InstructionPrompt.deliver(context, [path.join(nested, "item.png")], "later page")
      expect(later.metadata).toEqual({ loaded: [inner], instructionStart: "later page".length })
      expect(later.output).toContain("Export cents.")
    } })
  }, 30_000)

  test("concurrent scoped reads share included files and record the delivered sources", async () => {
    await using project = await memoryProject("scoped-imports")
    const shared = path.join(project.path, "shared.md")
    await fs.writeFile(shared, "SHARED_RULE")
    const folders = ["one", "two"].map((name) => path.join(project.path, name))
    for (const dir of folders) {
      await fs.mkdir(dir)
      await fs.writeFile(path.join(dir, "AGENTS.md"), path.basename(dir) + "\n@../shared.md\n")
    }
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Concurrent imports" })
        await InstructionPrompt.sessionSystem(session.id)
        const context = { sessionID: session.id, messageID: Identifier.ascending("message"), messages: [] }
        const results = await Promise.all(folders.map((dir) =>
          InstructionPrompt.deliver(context, [path.join(dir, "item.txt")], "body"),
        ))
        expect(results.flatMap((item) => item.metadata.loaded).sort()).toEqual(
          [shared, ...folders.map((dir) => path.join(dir, "AGENTS.md"))].sort(),
        )
        expect(results.map((item) => item.output).join("\n").match(/SHARED_RULE/g)).toEqual(["SHARED_RULE"])
      },
    })
  })

  test("R7-2: MemoryInjection.sessionPromptSection uses true LRU eviction so active sessions survive >256 ephemeral siblings", async () => {
    await using project = await memoryProject("r7-memory-injection-lru")
    const ocDir = path.join(project.path, ".opencorvus")
    await fs.mkdir(ocDir, { recursive: true })
    const memoryMdPath = path.join(ocDir, "MEMORY.md")
    await fs.writeFile(memoryMdPath, "# Workspace Memory\n\n- INITIAL_FROZEN_NOTE\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const hot = await Session.create({ kind: "assistant", title: "Hot LRU session" })
        const hotSession = hot.id
        const first = await MemoryInjection.sessionPromptSection({
          projectID: Instance.project.id,
          sessionID: hotSession,
          memoryToolAvailable: true,
          workspaceRoot: project.path,
        })
        expect(first).toContain("INITIAL_FROZEN_NOTE")

        // Mutate MEMORY.md on disk; ephemeral sessions see the new note, while hotSession keeps its frozen LRU snapshot.
        await fs.writeFile(memoryMdPath, "# Workspace Memory\n\n- UPDATED_LATER_NOTE\n", "utf8")
        for (let i = 0; i < 270; i += 1) {
          const ephemeral = await Session.create({ kind: "assistant", title: `Ephemeral ${i}` })
          const sibling = await MemoryInjection.sessionPromptSection({
            projectID: Instance.project.id,
            sessionID: ephemeral.id,
            memoryToolAvailable: true,
            workspaceRoot: project.path,
          })
          expect(sibling).toContain("UPDATED_LATER_NOTE")
          if (i % 90 === 0) {
            const refreshed = await MemoryInjection.sessionPromptSection({
              projectID: Instance.project.id,
              sessionID: hotSession,
              memoryToolAvailable: true,
              workspaceRoot: project.path,
            })
            expect(refreshed).toContain("INITIAL_FROZEN_NOTE")
          }
        }
        const hotFinal = await MemoryInjection.sessionPromptSection({
          projectID: Instance.project.id,
          sessionID: hotSession,
          memoryToolAvailable: true,
          workspaceRoot: project.path,
        })
        expect(hotFinal).toContain("INITIAL_FROZEN_NOTE")
      },
    })
  })

  test("R7-3: SubagentWorktree streams hashes, previews binary/large untracked files with bounded reads, redacts diff_preview, and settles deletion cleanup", async () => {
    await using project = await memoryProject("r7-subagent-worktree")
    await fs.writeFile(path.join(project.path, "README.md"), "# Seed\n", "utf8")
    const initCommit = await hostGit(["add", "README.md"], { cwd: project.path })
    expect(initCommit.exitCode).toBe(0)
    const committed = await hostGit(
      ["-c", "user.name=Test", "-c", "user.email=test@opencorvus.local", "commit", "-m", "seed"],
      { cwd: project.path },
    )
    expect(committed.exitCode).toBe(0)

    let createdWorktreeDir: string | undefined
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const created = await createSubagentWorktree(project.path)
          createdWorktreeDir = created.worktreeDir

          // Write a tracked diff containing an inline base64 PNG data URL, a binary untracked file, and a large text untracked file.
          const fakePng = "data:image/png;base64," + "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ".repeat(4)
          await fs.writeFile(path.join(created.worktreeDir, "README.md"), `# Seed\n${fakePng}\n`, "utf8")
          const binaryBuf = Buffer.alloc(16_384, 0x41)
          binaryBuf[12] = 0x00
          await fs.writeFile(path.join(created.worktreeDir, "artifact.bin"), binaryBuf)
          await fs.writeFile(path.join(created.worktreeDir, "huge-notes.txt"), "LINE_CONTENT_1234567890\n".repeat(1200), "utf8")

          const summary = await inspectSubagentWorktree({
            worktreeIsolation: true,
            worktreeDirectory: created.worktreeDir,
            baseWorktree: created.baseWorktree,
            baseHead: created.baseHead,
            worktreeBaselineDigests: created.baselineDigests,
          })
          expect(summary).toBeDefined()
          expect(summary!.state).toBe("active")
          expect(summary!.changed_files).toEqual(["README.md", "artifact.bin", "huge-notes.txt"])
          expect(summary!.untracked_files).toEqual(["artifact.bin", "huge-notes.txt"])
          expect(summary!.diff_preview).toContain("inline_binary_omitted(kind=data_url")
          expect(summary!.diff_preview).toContain("[binary untracked file: 16384 bytes]")
          expect(summary!.diff_preview).toContain("untracked file truncated")

          // Publishing Session.Event.Deleted triggers tracked cleanup under RuntimeExecutionSettlement and removes the worktree cleanly.
          const child = await Session.create({ kind: "assistant", title: "Deleted worktree child" })
          await Session.mergeMetadata({
            sessionID: child.id,
            patch: {
              delegation: {
                worktreeIsolation: true,
                worktreeDirectory: created.worktreeDir,
                baseWorktree: created.baseWorktree,
                baseHead: created.baseHead,
                worktreeState: "active",
              },
            },
          })
          const updatedChild = await Session.get(child.id)
          const sawTrackedCleanup = new Promise<boolean>((resolve) => {
            const unsub = Bus.subscribe(Session.Event.Deleted, () => {
              // Check immediately on next microtask whether settlement recorded cleanup or already settled.
              const active = RuntimeExecutionSettlement.snapshot().some(
                (entry) =>
                  entry.kind === "detached_dispatch_pipeline" &&
                  entry.label === `subagent-worktree-cleanup:${updatedChild.id}`,
              )
              unsub()
              resolve(active)
            })
          })
          await Bus.publish(Session.Event.Deleted, { info: updatedChild })
          const trackedAtDispatch = await sawTrackedCleanup
          expect(trackedAtDispatch).toBe(true)

          // Wait for runtime settlement gate to confirm cleanup finishes cleanly before proceeding.
          using gate = RuntimeExecutionSettlement.acquireSettlementGate()
          await gate.waitForIdle(["detached_dispatch_pipeline"], 15_000)
          expect(fsSync.existsSync(created.worktreeDir)).toBe(false)
          createdWorktreeDir = undefined
        },
      })
    } finally {
      if (createdWorktreeDir && fsSync.existsSync(createdWorktreeDir)) {
        await removeSubagentWorktree(project.path, createdWorktreeDir).catch(() => undefined)
      }
    }
  }, 30_000)

  test("R7-4: MemoryTool accepts numeric strings, keeps schema compact, and redacts inline base64 on write", async () => {
    await using project = await memoryProject("r7-memory-tool")
    const tool = await MemoryTool.init()
    const schemaChars = JSON.stringify(asSchema(tool.parameters).jsonSchema).length
    expect(schemaChars).toBeLessThan(3_900)

    const parsedSearch = tool.parameters.parse({
      action: "search",
      query: "architecture",
      maxResults: "7",
      minScore: "0.25",
    })
    expect(parsedSearch).toEqual({
      action: "search",
      query: "architecture",
      maxResults: 7,
      minScore: 0.25,
    })
    const parsedHistory = tool.parameters.parse({
      action: "history_context",
      messageID: "msg_1",
      targetOffset: "-120",
      before: "1",
      after: "3",
      maxCharsPerMessage: "600",
    })
    expect(parsedHistory).toEqual({
      action: "history_context",
      messageID: "msg_1",
      targetOffset: -120,
      before: 1,
      after: 3,
      maxCharsPerMessage: 600,
    })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Memory redaction check" })
        const ctx: Tool.Context = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("part"),
          agent: "coding",
          messages: [],
          abort: new AbortController().signal,
          executionSurface: Tool.executionSurface([MemoryTool.id], []),
          extra: { projectID: Instance.project.id },
          metadata() {},
        }
        const workspaceFile = path.join(project.path, ".opencorvus", "MEMORY.md")
        await fs.mkdir(path.dirname(workspaceFile), { recursive: true })
        await fs.writeFile(workspaceFile, "# User notes\n")
        const rawPng = "data:image/png;base64," + "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ".repeat(4)
        const written = await tool.execute(
          {
            action: "write",
            title: "Build artifact note",
            content: `Observed screenshot ${rawPng} during run.`,
            kind: "note",
            key: "build-artifact-note",
          },
          ctx,
        )
        const payload = JSON.parse(written.output) as { fileId: string }
        const stored = Memory.readFileInProject({ fileId: payload.fileId, projectId: Instance.project.id })
        expect(stored).toBeDefined()
        expect(stored!.content).toContain("inline_binary_omitted(kind=data_url")
        expect(await fs.readFile(workspaceFile, "utf8")).toBe("# User notes\n")
        expect(await MemoryInjection.readWorkspaceMemoryMarkdown(project.path)).toBe("## Workspace .opencorvus/MEMORY.md\n\n# User notes")
      },
    })
  })

  test("R7-5: LLM.prepare filters unmounted prepared.activeTools safely and ProviderTransform normalizes text/x-R via text/x-r", async () => {
    const openaiModel = {
      id: "gpt-5.4",
      providerID: "openai",
      name: "GPT-5.4",
      api: { id: "gpt-5.4", npm: "@ai-sdk/openai", protocol: "openai-responses" },
      limit: { context: 200_000, input: 160_000, output: 8_192 },
      cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
      capabilities: {
        toolcall: true,
        attachment: true,
        reasoning: false,
        temperature: true,
        input: { text: true, image: true, audio: false, video: false },
        output: { text: true, image: false, audio: false, video: false },
      },
      options: {},
    } as Parameters<typeof ProviderTransform.toolResultAttachmentTransport>[0]

    expect(ProviderTransform.toolResultAttachmentTransport(openaiModel, "text/x-R")).toEqual({
      contentType: "file-data",
      adapter: "openai-responses",
    })
    expect(ProviderTransform.toolResultAttachmentTransport(openaiModel, "text/x-r")).toEqual({
      contentType: "file-data",
      adapter: "openai-responses",
    })

    // Live local OpenAI-compatible SSE server verifying prepareStep returning an unknown tool name in activeTools
    // is filtered out before RequestBudget.estimate instead of crashing on undefined tool schema.
    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) {
        // drain request body
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      })
      res.write(
        `data: ${JSON.stringify({
          id: "cmpl_r7",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: { role: "assistant", content: "SAFE_ACTIVE_TOOLS_OK" }, finish_reason: null }],
        })}\n\n`,
      )
      res.write(
        `data: ${JSON.stringify({
          id: "cmpl_r7",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 40, completion_tokens: 5, total_tokens: 45 },
        })}\n\n`,
      )
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as AddressInfo).port

    try {
      await using project = await memoryProject("r7-llm-active-tools")
      await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
      await fs.writeFile(
        path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
        JSON.stringify({
          provider: {
            "r7-local": {
              name: "R7 Local",
              npm: "@ai-sdk/openai-compatible",
              api: `http://127.0.0.1:${port}/v1`,
              options: { apiKey: "test-key", baseURL: `http://127.0.0.1:${port}/v1` },
              models: {
                fast: {
                  id: "fast",
                  name: "Fast",
                  attachment: false,
                  reasoning: false,
                  temperature: true,
                  tool_call: true,
                  limit: { context: 128_000, output: 4_096 },
                },
              },
            },
          },
        }),
        "utf8",
      )

      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const { Provider } = await import("@/provider/provider")
          const model = await Provider.getModel("r7-local", "fast")
          const session = await Session.create({ kind: "assistant", title: "R7 activeTools check" })
          const pingTool = aiTool({
            description: "Ping",
            inputSchema: z.object({ value: z.string() }),
            execute: async ({ value }) => value,
          })
          const stream = await LLM.stream({
            requestID: Identifier.ascending("message"),
            sessionID: session.id,
            model,
            agentID: "coding",
            agent: {
              name: "coding",
              options: {},
              permission: [],
            } as unknown as LLM.StreamInput["agent"],
            system: ["You are concise.", "Return the exact token."],
            systemPrecomposed: true,
            toolsPreResolved: true,
            abort: new AbortController().signal,
            messages: [{ role: "user", content: "Say SAFE_ACTIVE_TOOLS_OK" }],
            tools: { ping: pingTool },
            prepareStep: async () => ({
              activeTools: ["ping", "nonexistent_phantom_tool", "toString"],
            }),
          })
          let finalText = ""
          for await (const chunk of stream.textStream) {
            finalText += chunk
          }
          expect(finalText).toContain("SAFE_ACTIVE_TOOLS_OK")
        },
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
