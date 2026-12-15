import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test.each(["mixed read", "script write", "script failure", "repeated write"] as const)(
  "compaction hands off observed file results after a %s", async mode => {
    await using project = await memoryProject()
    const model = { providerID: "local-observations", modelID: "session-prompt-owner-model" }
    const source = path.join(project.path, "source.txt")
    const saved = path.join(project.path, "saved.txt")
    await fs.writeFile(source, "first\nsecond\n")
    const names = ["saved.txt", ...Array.from({ length: 40 }, (_, i) => `note-${i}.txt`)]
    const patch = ["*** Begin Patch", ...names.map(name => `*** Add File: ${name}\n+draft`), "*** End Patch"].join("\n")
    const request = mode === "mixed read"
      ? { name: "read", arguments: { files: ["missing.txt", { filePath: "source.txt", limit: 1 }] } }
      : { name: "run_script", arguments: {
          allow_mutations: true,
          code: `${mode === "repeated write" ? `await tools.apply_patch({patchText:${JSON.stringify(patch)}})` : ""}
            await tools.write({filePath:"saved.txt",content:"recorded"})
            ${mode === "script failure" ? 'throw new Error("next operation failed")' : "return 7"}`,
        } }
    const provider = startControlledStreamingProvider({
      autoRelease: true,
      promptToolCalls: [
        { id: "inspect", ...request },
        ...(mode === "script failure" ? [{ id: "independent", name: "run_script", arguments: { code: "return 17" } }] : []),
      ],
    })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        await Config.updateProjectPatch({
          permission_mode: "full_access", snapshot: false,
          provider: { [model.providerID]: { models: { [model.modelID]: { options: { preferred_edit_tool: "apply_patch" } } } } },
        })
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "File handoff" })
        await SessionHarnessDriver.open(sessionID).submit({
          type: "user_turn", text: `Execute the ${mode} and report the result`, agent: "coding", model, wait: true,
        })
        const history = await Session.messages({ sessionID })
        const user = history.find(message => message.info.role === "user")!
        const call = history.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "inspect")
        if (mode === "mixed read") {
          expect(call).toMatchObject({ state: { status: "completed", metadata: { missingIndexes: [0] } } })
        } else if (mode === "repeated write") {
          if (call?.type === "tool" && call.state.status === "error") throw new Error(call.state.failure.message)
          expect(await fs.readFile(saved, "utf8")).toBe("recorded")
          if (call?.type !== "tool" || call.state.status !== "completed") throw new Error("Expected the write receipts")
          expect(call.state.metadata.files.map((file: { filePath: string }) => file.filePath)).toEqual(
            [...names, names[0]].map(name => path.join(project.path, name)),
          )
        } else {
          expect(await fs.readFile(saved, "utf8")).toBe("recorded")
          expect(call).toMatchObject({ state: {
            status: mode === "script failure" ? "error" : "completed",
            metadata: { files: [{ filePath: saved, type: "add" }] },
          } })
        }

        const outcome = await SessionCompaction.process({
          parentID: user.info.id, sessionID, model, auto: false, overflow: true, abort: AbortSignal.timeout(60_000),
        })
        if (outcome.status !== "completed") throw new Error(`Compaction result: ${outcome.status}`)
        const summary = (await Session.messages({ sessionID })).find(message => message.info.id === outcome.summaryMessageID)
        expect(summary?.parts.find(part => part.type === "compaction")).toMatchObject({ anchor_id: user.info.id })
        const last = provider.promptRequests().at(-1)!.body as { messages: { content: string }[] }
        const prompt = last.messages.map(message => message.content).join("\n")
        const ledger = SessionCompaction.extractDeterministicExecutionLedger({ sessionID, selectedHead: history })
        if (mode === "mixed read") {
          expect(ledger.filesRead).toEqual([{ path: "source.txt", reads: 1 }])
          expect(prompt).toContain("Paths returned by read (pages or snapshots may be partial):\n- source.txt")
        } else if (mode === "repeated write") {
          const paths = [...names.slice(2).map(name => path.join(project.path, name)), saved]
          expect(ledger.filesMutated).toEqual(paths)
          expect(prompt).toContain("Files modified or written:\n- " + paths.join("\n- "))
        } else {
          expect(ledger.filesMutated).toEqual([saved])
          expect(prompt).toContain(`Files modified or written:\n- ${saved}`)
          if (mode === "script failure") {
            const calls = history.flatMap(message => message.parts)
              .flatMap(part => part.type === "tool" ? [[part.tool, part.callID, part.state.status]] : [])
            expect(calls).toEqual([["run_script", "inspect", "error"], ["run_script", "independent", "completed"]])
            expect(ledger.unresolvedErrors[0]?.detail).toContain("next operation failed")
            expect(prompt).toContain(`- run_script (inspect): ${ledger.unresolvedErrors[0]!.detail}`)
          }
        }
      } })
    } finally {
      await provider.server.stop(true)
    }
  },
)
