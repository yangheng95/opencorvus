import { describe, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import yargs from "yargs"
import { PermissionAuthority as Permission } from "@/permission/authority"
import { PermissionPolicyRules } from "@/permission/policy-rules"
import { Recurrence } from "@/scheduler/recurrence"
import * as Automation from "@/scheduler/automation/commands"
import {
  AutomationFireFrontierTable,
  AutomationFireTable,
  AutomationTable,
} from "@/scheduler/automation.sql"
import { restoreScheduledAutomationFireFrontierInTransaction } from "@/scheduler/automation-fire-frontier"
import { Vcs } from "@/project/vcs"
import { File } from "@/file"
import { ExportCommand } from "@/cli/cmd/export"
import { SessionCommand } from "@/cli/cmd/session"
import { StatsCommand } from "@/cli/cmd/stats"
import { exportSession } from "@/cli/execution/export"
import { dedupe, sameConfiguredSkillPath } from "@/skill/publication-recovery"
import { resolveSource } from "@/skill/installed-inventory"
import { removeProvider } from "@/provider/removal"
import { Config } from "@/config/config"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { Database, and, eq } from "@/storage/db"
import { Server } from "@/server/server"
import { Instance } from "@/project/instance"
import { hostGit } from "@/util/git"
import { memoryProject } from "./fixture/memory"

async function runGit(cwd: string, args: string[]) {
  const result = await hostGit(args, { cwd, timeoutProfile: "default" })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`)
  }
  return result.text()
}

describe("Round 11 Astra Slices AK–AN positive contract suite", () => {
  test("AK-01: live explicit deny rule supersedes pending allow replies and extracts bash scope commands", async () => {
    const scopeBashDeny = await PermissionPolicyRules.evaluatePermissionRules(
      { deny: ["Bash(rm -rf:*)"] },
      {
        toolName: "bash",
        args: undefined,
        scope: { resource: { command: "rm -rf /tmp/demo" } },
        workspaceRoot: process.cwd(),
      },
    )
    expect(scopeBashDeny.decision).toBe("deny")
    expect(scopeBashDeny.rule).toBe("Bash(rm -rf:*)")

    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "AK-01 live deny" })
        let executed = 0
        const executionPromise = Permission.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: "msg_r11_ak01",
            toolCallID: "call_r11_ak01",
            toolPartID: "part_r11_ak01",
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "write",
            args: { filePath: path.join(project.path, "blocked.txt"), content: "should-not-write" },
          },
          async () => {
            executed += 1
            return "written"
          },
        )

        let pendingID = ""
        for (let attempt = 0; attempt < 50; attempt++) {
          const list = await Permission.list()
          const match = list.find((item) => item.sessionID === session.id)
          if (match) {
            pendingID = match.id
            break
          }
          await Bun.sleep(20)
        }
        expect(pendingID).toMatch(/^per_/)

        await Config.updateProjectPatch({
          permission_mode: "ask",
          permission_rules: { deny: ["Write(blocked.txt)"] },
        })

        const resolution = await Permission.reply({
          requestID: pendingID,
          decision: "allow_once",
          actorID: "operator",
        })
        expect(resolution.decision).toBe("deny")
        expect(resolution.outcomeReason).toContain("Write(blocked.txt)")

        await expect(executionPromise).rejects.toMatchObject({
          name: "PermissionRejectedError",
          source: "automatic",
        })
        expect(executed).toBe(0)
      },
    })
  })

  test("AK-02: restoring scheduled fire frontier preserves committed unsettled fire after target session deletion", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "AK-02 target" })
        const created = await Automation.create({
          name: "AK-02 recurring",
          prompt: "Check health",
          target: { scope: "session", sessionId: session.id },
          recurrence: "DTSTART:20310101T090000Z\nRRULE:FREQ=DAILY",
        })

        const beforeFires = Database.use((db) =>
          db
            .select()
            .from(AutomationFireTable)
            .where(
              and(
                eq(AutomationFireTable.automation_revision_id, created.revisionId),
                eq(AutomationFireTable.origin, "scheduled"),
              ),
            )
            .all(),
        )
        expect(beforeFires.length).toBe(1)
        const scheduledFire = beforeFires[0]!

        const deleteRes = await Server.App().request(
          `http://localhost/session/${session.id}?directory=${encodeURIComponent(project.path)}`,
          { method: "DELETE" },
        )
        expect(deleteRes.status).toBe(200)

        const restored = Database.immediateTransaction((db) => {
          const def = db
            .select()
            .from(AutomationTable)
            .where(eq(AutomationTable.id, created.revisionId))
            .get()
          expect(def).toBeDefined()
          return restoreScheduledAutomationFireFrontierInTransaction(db, def!)
        })
        expect(restored?.id).toBe(scheduledFire.id)

        const frontier = Database.use((db) =>
          db
            .select()
            .from(AutomationFireFrontierTable)
            .where(eq(AutomationFireFrontierTable.definition_id, created.id))
            .get(),
        )
        expect(frontier?.fire_id).toBe(scheduledFire.id)
      },
    })
  })

  test("AK-03: recurrence UNTIL rejects date-only and floating formats and accepts explicit UTC date-time", () => {
    expect(() =>
      Recurrence.parse("DTSTART:20300101T090000Z\nRRULE:FREQ=DAILY;UNTIL=20300105"),
    ).toThrow("UNTIL must be an explicit UTC date-time")

    expect(() =>
      Recurrence.parse("DTSTART:20300101T090000Z\nRRULE:FREQ=DAILY;UNTIL=20300105T090000"),
    ).toThrow("UNTIL must be an explicit UTC date-time")

    const next = Recurrence.nextRun(
      "DTSTART:20300101T090000Z\nRRULE:FREQ=DAILY;UNTIL=20300105T090000Z",
      Date.parse("2030-01-04T09:00:00Z"),
    )
    expect(next).toBe(Date.parse("2030-01-05T09:00:00Z"))

    const normalizedZoned = Recurrence.normalize(
      "DTSTART;TZID=America/New_York:20260307T023000\nRRULE:FREQ=DAILY;UNTIL=20260310T063000Z",
    )
    expect(normalizedZoned).toContain("UNTIL=20260310T063000Z")
  })

  test("AL-01 & AL-08: VCS stage enforces expectedEntries without resolveConflicts and commit distinguishes unstaged dirty tree", async () => {
    await using project = await memoryProject()
    await runGit(project.path, ["init", "-b", "main"])
    await runGit(project.path, ["config", "user.email", "r11@example.com"])
    await runGit(project.path, ["config", "user.name", "R11 Test"])
    const targetFile = path.join(project.path, "note.txt")
    await fs.writeFile(targetFile, "v1\n", "utf8")
    await runGit(project.path, ["add", "note.txt"])
    await runGit(project.path, ["commit", "-m", "initial"])

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await fs.writeFile(targetFile, "v2\n", "utf8")
        const status1 = await Vcs.status()
        const entry1 = status1.find((entry) => entry.path === "note.txt")
        expect(entry1?.revision).toBeDefined()
        expect(entry1?.entryIdentity).toBeDefined()

        await fs.writeFile(targetFile, "v3-changed-after-review\n", "utf8")
        await expect(
          Vcs.stage({
            paths: ["note.txt"],
            expectedEntries: [
              {
                path: "note.txt",
                expectedRevision: entry1!.revision,
                expectedEntryIdentity: entry1!.entryIdentity,
              },
            ],
          }),
        ).rejects.toMatchObject({
          name: "VcsReviewConflictError",
          data: { reason: "file_changed", target: "note.txt" },
        })

        // AL-08: dirty worktree with empty index + stageAll: false emits specific staged-changes prerequisite
        const currentBranch = (await Vcs.info()).branch ?? null
        await expect(
          Vcs.commit("should fail empty index", currentBranch, { stageAll: false }),
        ).rejects.toMatchObject({
          name: "VcsPrerequisiteError",
          data: {
            reason: "nothing_to_commit",
            message: "vcs commit with stageAll=false requires staged changes",
          },
        })

        // Fresh expectedEntries succeeds on ordinary stage
        const status2 = await Vcs.status()
        const entry2 = status2.find((entry) => entry.path === "note.txt")!
        const stagedInfo = await Vcs.stage({
          paths: ["note.txt"],
          expectedEntries: [
            {
              path: "note.txt",
              expectedRevision: entry2.revision,
              expectedEntryIdentity: entry2.entryIdentity,
            },
          ],
        })
        expect(stagedInfo.staged).toBe(1)
      },
    })
  })

  test("AL-02, AL-03, AL-05 & AL-07: File create lossless UTF-8, forward-slash path, whitespace diff, and case-variant Git baseline", async () => {
    await using project = await memoryProject()
    await runGit(project.path, ["init", "-b", "main"])
    await runGit(project.path, ["config", "user.email", "r11@example.com"])
    await runGit(project.path, ["config", "user.name", "R11 Test"])
    await fs.mkdir(path.join(project.path, "MixedCase"), { recursive: true })
    const notePath = path.join(project.path, "MixedCase", "Note.txt")
    await fs.writeFile(notePath, "alpha\nbeta\n", "utf8")
    await runGit(project.path, ["add", "MixedCase/Note.txt"])
    await runGit(project.path, ["commit", "-m", "add mixed case note"])

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // AL-02: reject NUL bytes and unpaired surrogates
        await expect(
          File.create({ path: "bad-nul.txt", type: "file", content: "hello\0world" }),
        ).rejects.toMatchObject({ name: "FileInvalidPathError" })
        await expect(
          File.create({ path: "bad-surr.txt", type: "file", content: "hello\uD800world" }),
        ).rejects.toMatchObject({ name: "FileInvalidPathError" })

        // AL-07: forward-slash project-relative path on nested creation
        await File.create({ path: "sub", type: "directory" })
        const created = await File.create({ path: "sub/nested.txt", type: "file", content: "ok\n" })
        expect(created.path).toBe("sub/nested.txt")

        // AL-03: whitespace-only change produces real diff hunks
        await fs.writeFile(notePath, "alpha   \nbeta\n", "utf8")
        const exactRead = await File.read("MixedCase/Note.txt")
        expect(exactRead.patch?.hunks.length).toBeGreaterThan(0)
        expect(exactRead.diff).toContain("-alpha")
        expect(exactRead.diff).toContain("+alpha   ")

        // AL-05: on case-insensitive hosts, case-variant path still resolves Git baseline diff
        if (process.platform === "win32" || process.platform === "darwin") {
          const lowerRead = await File.read("mixedcase/note.txt")
          expect(lowerRead.patch?.hunks.length).toBeGreaterThan(0)
          expect(lowerRead.diff).toContain("+alpha   ")
        }
      },
    })
  })

  test("AL-04 & AL-09: CLI duplicate --format rejection and stats builder parse-time option validation", async () => {
    const parseExport = async (argv: string[]) =>
      await yargs(argv)
        .exitProcess(false)
        .fail((msg, err) => {
          throw err ?? new Error(msg)
        })
        .command(ExportCommand)
        .parseAsync()

    await expect(
      parseExport(["export", "ses_test", "--format", "json", "--format", "text"]),
    ).rejects.toThrow("--format")

    const parseSessionList = async (argv: string[]) =>
      await yargs(argv)
        .exitProcess(false)
        .fail((msg, err) => {
          throw err ?? new Error(msg)
        })
        .command(SessionCommand)
        .parseAsync()

    await expect(
      parseSessionList(["session", "list", "--format", "table", "--format", "json"]),
    ).rejects.toThrow("--format")

    await expect(
      exportSession({} as never, "ses_test", "yaml" as never),
    ).rejects.toThrow("Invalid export format")

    const parseStats = async (argv: string[]) =>
      await yargs(argv)
        .exitProcess(false)
        .fail((msg, err) => {
          throw err ?? new Error(msg)
        })
        .command(StatsCommand)
        .parseAsync()

    await expect(parseStats(["stats", "--days", "-1"])).rejects.toThrow("--days must be a non-negative integer")
    await expect(parseStats(["stats", "--days", "abc"])).rejects.toThrow("--days must be a non-negative integer")
    await expect(parseStats(["stats", "--tools", "1.5"])).rejects.toThrow("--tools must be a non-negative integer")
    await expect(parseStats(["stats", "--models", "-2"])).rejects.toThrow("--models must be a non-negative integer")
  })

  test("AL-06: canonical local skill path identity deduplicates trailing slashes, separators, and Windows case variants", async () => {
    await using project = await memoryProject()
    const base = path.join(project.path, "MySkillDir")
    const withTrailing = `${base}${path.sep}`
    expect(sameConfiguredSkillPath(base, withTrailing)).toBe(true)
    expect(dedupe([base, withTrailing])).toEqual([base])

    await Instance.provide({
      directory: project.path,
      fn: () => {
        expect(resolveSource(withTrailing)).toBe(path.resolve(base))
      },
    })

    if (process.platform === "win32") {
      const lowerSlash = base.toLowerCase().replace(/\\/g, "/")
      expect(sameConfiguredSkillPath(base, lowerSlash)).toBe(true)
      expect(dedupe([base, lowerSlash, `${lowerSlash}/`])).toEqual([base])
    }
  })

  test("AN-01: project provider removal skips soft-deleted sessions cleanly without crashing", async () => {
    await using project = await memoryProject()
    const providerID = "r11-del-prov"
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          provider: {
            [providerID]: {
              api: "http://127.0.0.1:18160/v1",
              models: { m1: { name: "Model 1" } },
            },
          },
        })
        const session = await Session.create({ kind: "assistant", title: "Deleted session with provider overlay" })
        Database.immediateTransaction((db) => {
          db.update(SessionTable)
            .set({
              metadata: {
                configOverlay: {
                  model: `${providerID}/m1`,
                },
              },
            })
            .where(eq(SessionTable.id, session.id))
            .run()
        })
        const deleteRes = await Server.App().request(
          `http://localhost/session/${session.id}?directory=${encodeURIComponent(project.path)}`,
          { method: "DELETE" },
        )
        expect(deleteRes.status).toBe(200)

        const receipt = await removeProvider({ providerID, scope: "project" })
        expect(receipt.providerID).toBe(providerID)
        expect(receipt.config).toBe("committed")
        expect(receipt.removedReferences).toEqual([])
        expect(["committed", "committed_with_residue"]).toContain(receipt.status)
      },
    })
  })

  test("AN-02: PATCH /config rejects permission_mode changes when OPENCORVUS_DISABLE_PROJECT_CONFIG=1", async () => {
    await using project = await memoryProject()
    const prev = process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG
    try {
      process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = "1"
      const app = Server.App()
      const res = await app.request(
        `http://localhost/config?directory=${encodeURIComponent(project.path)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ permission_mode: "ask" }),
        },
      )
      expect(res.status).toBe(400)
      const body = await res.json()
      expect(JSON.stringify(body)).toContain("OPENCORVUS_DISABLE_PROJECT_CONFIG")

      const projectConfigExists = await fs
        .stat(path.join(project.path, ".opencorvus", "opencorvus.json"))
        .then(() => true)
        .catch(() => false)
      expect(projectConfigExists).toBe(false)
    } finally {
      if (prev === undefined) delete process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG
      else process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = prev
    }
  })
})
