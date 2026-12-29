import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { formatSessionRewindText } from "@/cli/cmd/session"
import { DeclarativeHooks } from "@/hooks"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { memoryProject } from "./fixture/memory"

describe("Round 21 Slices BY & BZ positive backend remediation contracts", () => {
  test("BY-01: CLI rewind text output surfaces partial coverage warnings, evicted counts, and uncheckpointed paths", () => {
    const previewText = formatSessionRewindText(
      {
        sessionID: "ses_demo12345678",
        targetMessageID: "msg_target123456",
        previewToken: "tok_partial_1",
        completeness: "partial",
        evictedCount: 0,
        messagesAfterTarget: 4,
        patchCount: 0,
        affectedFiles: [],
        uncheckpointedFiles: ["shell-by.txt"],
        filesReverted: false,
      },
      { apply: false, fork: false },
    )
    expect(previewText).toContain("partial rewind coverage")
    expect(previewText).toContain("shell-by.txt")
    expect(previewText).toContain("tok_partial_1")

    const applyEvictedText = formatSessionRewindText(
      {
        sessionID: "ses_demo12345678",
        targetMessageID: "msg_target123456",
        previewToken: "tok_partial_2",
        completeness: "partial",
        evictedCount: 3,
        messagesAfterTarget: 5,
        patchCount: 1,
        affectedFiles: ["by-multi.md"],
        skippedFiles: ["by-multi.md"],
        uncheckpointedFiles: ["shell-by.txt", "nested/output.log"],
        filesReverted: false,
      },
      { apply: true, fork: false },
    )
    expect(applyEvictedText).toContain("3 earlier checkpoint(s) were evicted")
    expect(applyEvictedText).toContain("shell-by.txt")
    expect(applyEvictedText).toContain("nested/output.log")
    expect(applyEvictedText).toContain("(skipped)")
  })

  test("BY-03: SessionStart hooks receive persisted fork lineage and invalid hook events report precise entry diagnostics", async () => {
    await using project = await memoryProject("r21-by03-hooks")
    const hooksDir = path.join(project.path, ".opencorvus")
    const hookLogPath = path.join(project.path, "session-start-events.jsonl")
    const recorderScript = path.join(project.path, "record-hook.mjs")
    await fs.mkdir(hooksDir, { recursive: true })
    await fs.writeFile(
      recorderScript,
      [
        'import fs from "node:fs"',
        "const chunks = []",
        'for await (const chunk of process.stdin) chunks.push(chunk)',
        'const payload = Buffer.concat(chunks).toString("utf8").trim()',
        `fs.appendFileSync(${JSON.stringify(hookLogPath)}, payload + "\\n", "utf8")`,
      ].join("\n"),
      "utf8",
    )

    // Part A: Unsupported hook event name surfaces exact invalid entry descriptor in configuration diagnostics.
    await fs.writeFile(
      path.join(hooksDir, "hooks.json"),
      JSON.stringify(
        {
          hooks: {
            SessionFork: [{ name: "unsupported-fork", command: `${JSON.stringify(process.execPath)} ${JSON.stringify(recorderScript)}` }],
          },
        },
        null,
        2,
      ),
      "utf8",
    )

    let configError: unknown
    try {
      await DeclarativeHooks.dispatchPluginLifecycle({
        name: "chat.message",
        projectDir: project.path,
        trustProjectHooks: true,
        input: { sessionID: "ses_cfgcheck" },
        output: { parts: [{ type: "text", text: "hello" }] },
      })
    } catch (error) {
      configError = error
    }
    expect(configError).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
    const blocked = configError as InstanceType<typeof DeclarativeHooks.DeclarativeHookBlockedError>
    expect(blocked.causeClass).toBe("configuration")
    expect(blocked.reason).toContain("SessionFork[*]")

    // Part B: Valid SessionStart hook receives start_kind="fresh" vs start_kind="fork" with persisted fork lineage.
    await fs.writeFile(
      path.join(hooksDir, "hooks.json"),
      JSON.stringify(
        {
          hooks: {
            SessionStart: [
              {
                name: "record-start",
                command: `${JSON.stringify(process.execPath)} ${JSON.stringify(recorderScript)}`,
              },
            ],
          },
        },
        null,
        2,
      ),
      "utf8",
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "assistant", title: "BY-03 root" })
        const userMsgID = Identifier.ascending("message")
        await Session.persistMessage({
          info: Message.User.parse({
            id: userMsgID,
            sessionID: root.id,
            role: "user",
            author: "user",
            agent: "chat",
            model: { providerID: "mock", modelID: "mock-model" },
            time: { created: Date.now() },
          }),
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: root.id,
              messageID: userMsgID,
              type: "text",
              kind: "user_content",
              source: "user",
              text: "Seed message before fork",
            },
          ],
        })

        // Dispatch SessionStart directly with the exact persisted shapes produced by Session.create and Session.fork.
        const forked = await Session.fork({ sessionID: root.id, throughMessageID: userMsgID })
        expect(forked.metadata?.fork?.sourceSessionID).toBe(root.id)

        await DeclarativeHooks.dispatchPluginLifecycle({
          name: "session.start",
          projectDir: project.path,
          trustProjectHooks: true,
          input: {
            sessionID: root.id,
            startKind: "fresh",
          },
          output: {},
        })
        await DeclarativeHooks.dispatchPluginLifecycle({
          name: "session.start",
          projectDir: project.path,
          trustProjectHooks: true,
          input: {
            sessionID: forked.id,
            startKind: "fork",
            fork: {
              sourceSessionID: forked.metadata!.fork!.sourceSessionID,
              boundaryMode: forked.metadata!.fork!.boundaryMode,
              forkPointMessageID: forked.metadata!.fork!.forkPointMessageID,
              isolation: forked.metadata!.fork!.isolation,
            },
          },
          output: {},
        })

        const rawLines = (await fs.readFile(hookLogPath, "utf8")).trim().split(/\r?\n/).filter(Boolean)
        const events = rawLines.map((line) => JSON.parse(line) as Record<string, unknown>)
        const freshEvent = events.find((e) => e.session_id === root.id && e.start_kind === "fresh")
        const forkEvent = events.find((e) => e.session_id === forked.id && e.start_kind === "fork")
        expect(freshEvent?.event).toBe("SessionStart")
        expect(forkEvent?.event).toBe("SessionStart")
        expect(forkEvent?.fork).toEqual({
          source_session_id: root.id,
          boundary_mode: "through_message",
          fork_point_message_id: userMsgID,
          isolation: "shared",
        })
      },
    })
  })
})
