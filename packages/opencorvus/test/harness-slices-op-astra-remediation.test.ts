import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "../src/bus"
import { Config } from "../src/config/config"
import { Instance } from "../src/project/instance"
import { Server } from "../src/server/server"
import { Vcs } from "../src/project/vcs"
import { Command } from "../src/command"
import { ConversationCapability } from "../src/conversation/capability"
import { SkillManager } from "../src/skill/manager"
import { PermissionAuthority } from "../src/permission/authority"
import { Session } from "../src/session"
import { tmpdir } from "./fixture/fixture"

async function cleanupInstances() {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
}

async function setupGit(cwd: string, args: string[]) {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${stderr || stdout}`)
  }
  return stdout
}

async function initGitProjectWithHello(dir: string) {
  await fs.writeFile(path.join(dir, "hello.txt"), "hello world\n")
  await setupGit(dir, ["add", "hello.txt"])
  await setupGit(dir, ["commit", "-m", "add hello"])
}

describe("Harness Slices O–P Backend Remediation Contracts", () => {
  test("O-01: PATCH /config rejects persisting redaction placeholder <redacted> into channel secrets while preserving stored disk values", async () => {
    try {
      await using dir = await tmpdir({ git: true })

    const app = Server.App()
    const q = `directory=${encodeURIComponent(dir.path)}`

    const seed = await app.request(`/config?${q}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channel: {
          feishu: {
            enabled: false,
            appId: "O-DUMMY-0",
            appSecret: "O-DUMMY-1",
            verificationToken: "O-DUMMY-2",
            webhookPath: "/o-first",
          },
        },
      }),
    })
    expect(seed.status).toBe(200)

    const readRes = await app.request(`/config?${q}`)
    expect(readRes.status).toBe(200)
    const readJson = (await readRes.json()) as { channel: { feishu: Record<string, unknown> } }
    expect(readJson.channel.feishu.appSecret).toBe("<redacted>")

    // Replaying the masked object with webhookPath changed must return 400 and leave disk secrets intact
    const replayRes = await app.request(`/config?${q}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channel: {
          feishu: {
            ...readJson.channel.feishu,
            webhookPath: "/o-final",
          },
        },
      }),
    })
    expect(replayRes.status).toBe(400)
    const diskText = await fs.readFile(path.join(dir.path, ".opencorvus", "opencorvus.jsonc"), "utf8")
    expect(diskText).toContain("O-DUMMY-1")
    expect(diskText).toContain("O-DUMMY-2")
      expect(diskText).toContain("/o-first")
    } finally {
      await cleanupInstances()
    }
  }, 180_000)

  test("O-02, O-10, and P-10: stash handles staged renames cleanly, remote-free push returns 412 no_remote, and branch switch reports structured blockingPaths", async () => {
    try {
      await using dir = await tmpdir({ git: true })
      await initGitProjectWithHello(dir.path)
      const defaultBranch = (await setupGit(dir.path, ["branch", "--show-current"])).trim()

      await setupGit(dir.path, ["checkout", "-b", "feature/demo"])
      await fs.writeFile(path.join(dir.path, "hello.txt"), "feature branch content\n")
      await setupGit(dir.path, ["add", "hello.txt"])
      await setupGit(dir.path, ["commit", "-m", "feature edit"])
      await setupGit(dir.path, ["checkout", defaultBranch])

      // O-02: staged rename + untracked source file + internal runtime lease file
      await setupGit(dir.path, ["mv", "hello.txt", "renamed.txt"])
      await fs.writeFile(path.join(dir.path, "extra.txt"), "untracked source\n")
      await fs.mkdir(path.join(dir.path, ".opencorvus", ".r"), { recursive: true })
      await fs.writeFile(path.join(dir.path, ".opencorvus", ".r", "lease.lock"), "active-lease")

      await Instance.provide({
        directory: dir.path,
        fn: async () => {
          const afterStash = await Vcs.stashPush({ message: "rename-safe", includeUntracked: true })
          expect(afterStash.clean).toBe(true)
          const list = await Vcs.stashes()
          expect(list).toHaveLength(1)
          expect(list[0]?.message).toContain("rename-safe")

          // Internal runtime lease file was preserved on disk untouched
          const lease = await fs.readFile(path.join(dir.path, ".opencorvus", ".r", "lease.lock"), "utf8")
          expect(lease).toBe("active-lease")

          // O-10: push without any configured remote throws typed VcsPrerequisiteError(no_remote)
          await expect(Vcs.push(defaultBranch)).rejects.toMatchObject({
            name: "VcsPrerequisiteError",
            data: { reason: "no_remote" },
          })

          // P-10: switching branch with local conflicting edit returns structured blockingPaths
          await fs.writeFile(path.join(dir.path, "hello.txt"), "conflicting local edit\n")
          await expect(Vcs.switchBranch("feature/demo")).rejects.toMatchObject({
            name: "VcsPrerequisiteError",
            data: {
              reason: "local_changes_conflict",
              blockingPaths: ["hello.txt"],
            },
          })
        },
      })
    } finally {
      await cleanupInstances()
    }
  }, 180_000)

  test("O-03, O-05, and O-06: command catalog quarantines malformed frontmatter, excludes duplicate names deterministically, and skips blank templates", async () => {
    try {
      await using dir = await tmpdir({ git: true })

    const cmdDir = path.join(dir.path, ".opencorvus", "command")
    const cmdsDir = path.join(dir.path, ".opencorvus", "commands")
    await fs.mkdir(cmdDir, { recursive: true })
    await fs.mkdir(cmdsDir, { recursive: true })

    await fs.writeFile(path.join(cmdDir, "greet.md"), "---\ndescription: Valid greet\n---\nHello $ARGUMENTS\n")
    await fs.writeFile(path.join(cmdDir, "bad.md"), "---\ndescription: [bad\n---\nBROKEN\n")
    await fs.writeFile(path.join(cmdDir, "blank.md"), "---\ndescription: Blank\n---\n   \n\t\n")
    await fs.writeFile(path.join(cmdDir, "dupe.md"), "---\ndescription: Dupe one\n---\nSingular $ARGUMENTS\n")
    await fs.writeFile(path.join(cmdsDir, "dupe.md"), "---\ndescription: Dupe two\n---\nPlural $ARGUMENTS\n")

    const app = Server.App()
    const q = `directory=${encodeURIComponent(dir.path)}`

    // Unrelated /config and /command stay healthy despite bad.md
    const cfgRes = await app.request(`/config?${q}`)
    expect(cfgRes.status).toBe(200)

    const cmdRes = await app.request(`/command?${q}`)
    expect(cmdRes.status).toBe(200)
    const commands = (await cmdRes.json()) as Array<{ name: string; template?: string }>
    const names = commands.map((item) => item.name)
    expect(names).toContain("greet")
    expect(commands.find((item) => item.name === "greet")?.template).toBe("Hello $ARGUMENTS")

    // Verify O-03 (ambiguous duplicate excluded), O-05 (bad quarantined), and O-06 (blank excluded)
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        const loaded = await Command.list()
        expect(loaded.map((c) => c.name).filter((n) => ["greet", "bad", "blank", "dupe"].includes(n))).toEqual([
          "greet",
        ])
      },
    })
    } finally {
      await cleanupInstances()
    }
  }, 180_000)

  test("O-04, O-07, and O-08: externally deleted skill does not break capabilities/unrelated config, skill errors return 400, and policy validates SkillNameSchema", async () => {
    try {
      await using dir = await tmpdir({ git: true })

    const skillDir = path.join(dir.path, ".opencorvus", "skills", "slice-note")
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(
      path.join(skillDir, "SKILL.md"),
      "---\nname: slice-note\ndescription: Temporary test skill\n---\nBody content\n",
    )

    const app = Server.App()
    const q = `directory=${encodeURIComponent(dir.path)}`

    // Assign slice-note explicitly to chat
    const assignRes = await app.request(`/chat/capability?${q}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "skill", ref: "slice-note", state: "enabled" }),
    })
    expect(assignRes.status).toBe(200)

    // Externally delete the skill directory on disk
    await fs.rm(skillDir, { recursive: true, force: true })

    // O-04: Both capability views AND unrelated PATCH /config remain 200
    const chatCap = await app.request(`/chat/capability?${q}`)
    expect(chatCap.status).toBe(200)
    const workCap = await app.request(`/work/capability?${q}`)
    expect(workCap.status).toBe(200)
    const unrelatedPatch = await app.request(`/config?${q}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ permission_mode: "ask" }),
    })
    expect(unrelatedPatch.status).toBe(200)

    // Assigning a BRAND-NEW uninstalled skill is still strictly rejected with 400
    const badAssign = await app.request(`/chat/capability?${q}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "skill", ref: "never-installed-skill", state: "enabled" }),
    })
    expect(badAssign.status).toBe(400)

    // O-07: Missing default skill batch mount and missing skill update return typed 400 (not 500)
    const batchMissing = await app.request(`/skill/mount/batch?${q}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultSkillRef: "default/skill/slice-never", override: true }),
    })
    expect(batchMissing.status).toBe(400)
    expect(await batchMissing.json()).toMatchObject({ name: "SkillSelectionError", data: { reason: "not_installed" } })

    const updateMissing = await app.request(`/skill/update?${q}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "slice-never", source: "builtin" }),
    })
    expect(updateMissing.status).toBe(400)
    expect(await updateMissing.json()).toMatchObject({ name: "SkillSelectionError", data: { reason: "not_installed" } })

    // O-08: Skill policy rejects whitespace and path-separator skill names via canonical SkillNameSchema
    const badPolicySpace = await app.request(`/skill/policy?${q}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "  ", action: "deny" }),
    })
    expect(badPolicySpace.status).toBe(400)

    const badPolicySlash = await app.request(`/skill/policy?${q}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "bad/name", action: "deny" }),
    })
    expect(badPolicySlash.status).toBe(400)

    // Verify clean contract export
    expect(SkillManager.SelectionError).toBeDefined()
    expect(ConversationCapability.InvalidAssignmentError).toBeDefined()
    } finally {
      await cleanupInstances()
    }
  }, 180_000)

  test("O-09: late permission reply after session cancellation projects cancelled outcomeStatus and outcomeReason", async () => {
    try {
      await using dir = await tmpdir({ git: true })

      await Instance.provide({
        directory: dir.path,
        fn: async () => {
          await Config.updateProjectPatch({ permission_mode: "ask" })
          const session = await Session.create({ title: "Perm Cancel Session", kind: "assistant" })
          const asked = Promise.withResolvers<string>()
          const stop = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
            if (properties.sessionID === session.id) asked.resolve(properties.id)
          })
          try {
            const execution = PermissionAuthority.authorizeAndExecute(
              {
                projectID: Instance.project.id,
                sessionID: session.id,
                messageID: "msg_cancel_1",
                toolCallID: "call_cancel_1",
                providerKind: "builtin",
                providerID: "builtin",
                toolName: "webfetch",
                args: { url: "https://example.test/cancel" },
              },
              async () => ({ ok: true }),
            ).catch((error) => error)
            const requestID = await asked.promise
            const cancelledCount = await PermissionAuthority.cancelPendingForSession(
              session.id,
              "session aborted",
              "session.abort",
            )
            expect(cancelledCount).toBe(1)
            const rejected = await execution
            expect(rejected).toBeInstanceOf(PermissionAuthority.RejectedError)

            const resolution = await PermissionAuthority.reply({
              requestID,
              decision: "deny",
              actorID: "test-operator",
              autoReply: false,
              message: "late operator click",
            })
            expect(resolution.decision).toBe("deny")
            expect(resolution.outcomeStatus).toBe("cancelled")
            expect(resolution.outcomeReason).toBe("session aborted")
          } finally {
            stop()
          }
        },
      })
    } finally {
      await cleanupInstances()
    }
  }, 180_000)
})
