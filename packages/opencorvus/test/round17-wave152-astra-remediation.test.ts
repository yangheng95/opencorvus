import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { $ } from "bun"
import { tmpdir } from "./fixture/fixture"
import { Bus } from "../src/bus"
import { Config } from "../src/config/config"
import { Global } from "../src/global"
import { Identifier } from "../src/id/id"
import { PermissionAuthority } from "../src/permission/authority"
import { hasUndecidedStandalonePermissionWait } from "../src/permission/authority-continuations"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { SessionInbox } from "../src/session/inbox"
import { SessionInboxRunner } from "../src/session/inbox-runner"
import { Message } from "../src/session/message"
import { MessageStore } from "../src/session/message-store"
import { createPermissionContinuationRunner } from "../src/session/permission-continuation"
import { SessionPromptOwner } from "../src/session/prompt/owner"
import { SessionPromptState } from "../src/session/prompt/state"
import { SkillManager } from "../src/skill/manager"
import { hostGit } from "../src/util/git"
import { stageGitSourceEntries, trackActiveFormatterTempPath } from "../src/util/git-source-stage"

afterEach(async () => {
  await SessionPromptState.retireIdleStandbyPrompts()
  await Instance.disposeAll()
})

async function seedUnfinishedPermissionTurn(sessionID: string, directory: string, callID: string) {
  const userID = Identifier.ascending("message")
  await Session.updateMessage({
    id: userID,
    sessionID,
    role: "user",
    author: "user",
    time: { created: Date.now() },
    agent: "coding",
    model: { providerID: "test", modelID: "test-model" },
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: userID,
    type: "text",
    text: "write fixture",
  })
  const assistantID = Identifier.ascending("message")
  const now = Date.now()
  await Session.updateMessage({
    id: assistantID,
    sessionID,
    role: "assistant",
    author: "coding",
    parentID: userID,
    time: { created: now },
    modelID: "test-model",
    providerID: "test",
    mode: "coding",
    agent: "coding",
    path: { cwd: directory, root: directory },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "tool-calls",
  })
  const toolPartID = Identifier.ascending("part")
  await Session.updatePart({
    id: toolPartID,
    sessionID,
    messageID: assistantID,
    type: "tool",
    callID,
    tool: "write",
    state: {
      status: "running",
      input: { filePath: "target.txt", content: "hello\n" },
      time: { start: now + 5 },
    },
  })
  let resolveAsked!: (req: PermissionAuthority.Request) => void
  const asked = new Promise<PermissionAuthority.Request>((resolve) => {
    resolveAsked = resolve
  })
  const stopAsked = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
    if (properties.sessionID === sessionID && properties.toolCallID === callID) resolveAsked(properties)
  })
  const pendingExecution = PermissionAuthority.authorizeAndExecute(
    {
      projectID: Instance.project.id,
      sessionID,
      messageID: assistantID,
      toolCallID: callID,
      providerKind: "builtin",
      providerID: "builtin",
      toolName: "write",
      args: { filePath: "target.txt", content: "hello\n" },
    },
    async () => undefined,
  ).catch((error) => error)
  const request = await asked
  stopAsked()
  return { userID, assistantID, toolPartID, request, pendingExecution }
}

describe("Round 17 Wave 152 — Astra Slices BQ/BR remediation contracts", () => {
  test("BQ-01: undecided standalone permission wait blocks premature inbox wake and clears once decided", async () => {
    await using tmp = await tmpdir({ git: true })
    const seeded = await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "BQ-01 standalone permission wait" })
        const turn = await seedUnfinishedPermissionTurn(session.id, tmp.path, "call_bq01_write")
        const queued = SessionInbox.enqueue({
          sessionID: session.id,
          requestID: "req_bq01_next_turn",
          lane: "next_turn",
          sourceKind: "user",
          author: "user",
          agent: "coding",
          parts: [{ type: "text", text: "queued follow-up" }],
        })
        const owner = SessionPromptOwner.current(session.id)
        if (!owner) {
          const tempAbort = SessionPromptState.start(session.id, tmp.path)
          if (tempAbort) {
            await SessionPromptState.finish(session.id, tempAbort, tmp.path)
          }
        }
        return {
          sessionID: session.id,
          assistantID: turn.assistantID,
          request: turn.request,
          pendingExecution: turn.pendingExecution,
          revision: queued.view.revision,
        }
      },
    })

    // Simulate process restart disposing live in-memory waiters while permission stays undecided.
    await Instance.disposeAll()
    expect(await seeded.pendingExecution).toBeInstanceOf(PermissionAuthority.PermissionPausedError)

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        expect(hasUndecidedStandalonePermissionWait({ sessionID: seeded.sessionID })).toBe(true)
        expect(hasUndecidedStandalonePermissionWait({ sessionID: seeded.sessionID, messageID: seeded.assistantID })).toBe(true)

        // Recovery wake must NOT drain queued inbox items ahead of the undecided permission.
        const woke = SessionInboxRunner.wakeReleased(seeded.sessionID, tmp.path, seeded.revision)
        expect(woke).toBe(false)
        expect(SessionInbox.view(seeded.sessionID).nextTurn.map((item) => item.requestID)).toEqual(["req_bq01_next_turn"])

        // Recording the decision immediately clears the undecided wait gate.
        await PermissionAuthority.reply({ requestID: seeded.request.id, decision: "deny" })
        expect(hasUndecidedStandalonePermissionWait({ sessionID: seeded.sessionID })).toBe(false)
      },
    })
  }, 30_000)

  test("BQ-02: permission continuation retires an idle standby local prompt owner and settles denial immediately", async () => {
    await using tmp = await tmpdir({ git: true })
    const seeded = await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "BQ-02 standby owner denial" })
        const turn = await seedUnfinishedPermissionTurn(session.id, tmp.path, "call_bq02_write")
        return {
          sessionID: session.id,
          assistantID: turn.assistantID,
          toolPartID: turn.toolPartID,
          request: turn.request,
          pendingExecution: turn.pendingExecution,
        }
      },
    })

    await Instance.disposeAll()
    expect(await seeded.pendingExecution).toBeInstanceOf(PermissionAuthority.PermissionPausedError)

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        // Hold a warm idle standby local prompt owner on the same session (no live tool waiter).
        const standbyAbort = SessionPromptState.start(seeded.sessionID, tmp.path)
        expect(standbyAbort).toBeDefined()
        await SessionPromptState.enterStandby(seeded.sessionID, standbyAbort!, { idle: true })
        let finishedStandby = false
        let standbyReleaseResolve!: () => void
        const standbyDone = new Promise<void>((resolve) => {
          standbyReleaseResolve = resolve
        })
        SessionPromptState.retainIdleChat(seeded.sessionID, standbyAbort!, {
          isReady: () => finishedStandby,
          finish: () => {
            if (finishedStandby) return
            finishedStandby = true
            void SessionPromptState.finish(seeded.sessionID, standbyAbort!, tmp.path).then(standbyReleaseResolve)
          },
        })
        expect(SessionPromptState.hasOwnedPromptInAnyDirectory(seeded.sessionID)).toBe(true)

        // Record denial through real PermissionAuthority.reply — it must retire the
        // idle standby local prompt owner and settle the denied tool & assistant
        // message immediately without waiting for another process restart.
        const resolution = await PermissionAuthority.reply({ requestID: seeded.request.id, decision: "deny" })
        expect(resolution.decision).toBe("deny")
        await standbyDone

        const settled = await MessageStore.get({ sessionID: seeded.sessionID, messageID: seeded.assistantID })
        expect(settled.info.role === "assistant" && typeof settled.info.time.completed === "number").toBe(true)
        const settledTool = settled.parts.find(
          (part): part is Message.ToolPart => part.type === "tool" && part.id === seeded.toolPartID,
        )
        expect(settledTool?.state.status).toBe("error")
      },
    })
  }, 30_000)

  test("BQ-03: stageGitSourceEntries skips active formatter temps, preserves user files, and retries cleanly on concurrent untracked vanish", async () => {
    await using tmp = await tmpdir({ git: true })
    const userFile = path.join(tmp.path, "note.txt")
    const userLookalike = path.join(tmp.path, ".oc-format-user-owned.txt")
    const activeFormatterTemp = path.join(tmp.path, ".oc-format-active-temp.txt")
    const transientUntracked = path.join(tmp.path, "transient-vanish.txt")

    await fs.writeFile(userFile, "v1\n")
    await $`git add note.txt && git commit -qm base`.cwd(tmp.path).quiet()
    await fs.writeFile(userLookalike, "keep user file\n")
    await fs.writeFile(activeFormatterTemp, "formatter scratch\n")
    await fs.writeFile(transientUntracked, "gone during add\n")

    const snapshotIndex = path.join(tmp.path, ".git", "bq03-snapshot-index")
    const releaseTemp = trackActiveFormatterTempPath(activeFormatterTemp)
    let injectedVanish = false
    try {
      const staged = await stageGitSourceEntries({
        cwd: tmp.path,
        trackedIndexCwd: tmp.path,
        env: { GIT_INDEX_FILE: snapshotIndex },
        run: async (args, options) => {
          // Simulate an untracked file disappearing between lstat and `git add --all`.
          if (!injectedVanish && args.includes("add") && args.includes("--all")) {
            injectedVanish = true
            await fs.rm(transientUntracked, { force: true })
          }
          return hostGit(args, options)
        },
      })
      expect(injectedVanish).toBe(true)
      expect(staged.paths).toContain("note.txt")
      const listed = (
        await hostGit(["ls-files"], { cwd: tmp.path, env: { GIT_INDEX_FILE: snapshotIndex } })
      )
        .text()
        .trim()
        .split(/\r?\n/)
        .sort()
      expect(listed).toEqual([".oc-format-user-owned.txt", "note.txt"])
    } finally {
      releaseTemp()
      await fs.rm(activeFormatterTemp, { force: true })
      await fs.rm(snapshotIndex, { force: true })
    }
  }, 30_000)

  test("BR-01: removing a project-only imported skill leaves global config untouched while global removal still updates it", async () => {
    await using tmp = await tmpdir({ git: true })
    const globalConfigPath = path.join(Global.Path.config, "opencorvus.jsonc")
    const hadGlobalBefore = await fs
      .stat(globalConfigPath)
      .then(() => true)
      .catch(() => false)
    const savedGlobalBytes = hadGlobalBefore ? await fs.readFile(globalConfigPath) : undefined

    try {
      await fs.mkdir(Global.Path.config, { recursive: true })
      const seedGlobal = JSON.stringify({ $schema: "https://opencorvus.ai/config.json", skills: { paths: [], urls: [] } }, null, 2)
      await fs.writeFile(globalConfigPath, seedGlobal, "utf8")
      const beforeStat = await fs.stat(globalConfigPath)

      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const localSkillDir = path.join(tmp.path, ".opencorvus", "skill", "br01-local")
          const localSkillFile = path.join(localSkillDir, "SKILL.md")
          await fs.mkdir(localSkillDir, { recursive: true })
          await fs.writeFile(
            localSkillFile,
            "---\nname: br01-local\ndescription: Local project skill\n---\n\n# Local\n",
            "utf8",
          )

          const removed = await SkillManager.remove({ kind: "path", source: localSkillFile })
          expect(removed).toBe(true)
          const stillExists = await fs
            .stat(localSkillDir)
            .then(() => true)
            .catch(() => false)
          expect(stillExists).toBe(false)

          // Global config mtime and exact contents must remain completely unchanged.
          const afterStat = await fs.stat(globalConfigPath)
          expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs)
          expect(await fs.readFile(globalConfigPath, "utf8")).toBe(seedGlobal)

          // Positive control: removing a globally configured skill path DOES update global config.
          const globalSkillDir = path.join(tmp.path, "external-global-skill")
          await fs.mkdir(globalSkillDir, { recursive: true })
          await fs.writeFile(
            path.join(globalSkillDir, "SKILL.md"),
            "---\nname: br01-global\ndescription: Global skill\n---\n\n# Global\n",
            "utf8",
          )
          await fs.writeFile(
            globalConfigPath,
            JSON.stringify(
              { $schema: "https://opencorvus.ai/config.json", skills: { paths: [globalSkillDir], urls: [] } },
              null,
              2,
            ),
            "utf8",
          )
          await Config.state.resetAll()

          const removedGlobal = await SkillManager.remove({ kind: "path", source: globalSkillDir })
          expect(removedGlobal).toBe(true)
          const updatedGlobal = JSON.parse(await fs.readFile(globalConfigPath, "utf8")) as {
            skills?: { paths?: string[] }
          }
          expect(updatedGlobal.skills?.paths ?? []).toEqual([])
        },
      })
    } finally {
      if (hadGlobalBefore && savedGlobalBytes !== undefined) {
        await fs.writeFile(globalConfigPath, savedGlobalBytes)
      } else {
        await fs.rm(globalConfigPath, { force: true })
      }
      await Config.state.resetAll()
    }
  }, 30_000)
})
