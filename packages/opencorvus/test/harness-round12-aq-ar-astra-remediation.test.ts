import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ZipWriter, BlobWriter, TextReader } from "@zip.js/zip.js"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { ContinuousGoalCreate, ContinuousGoalUpdate } from "@/continuous-goal/schema"
import { ExpertSquadConfigurationStore } from "@/expert-squad/configuration"
import { readArchiveFiles } from "@/expert-squad/package-archive-input"
import { Global } from "@/global"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { MissionSkillRoots } from "@/mission-skill/roots"
import { Instance } from "@/project/instance"
import { runOutsideInstanceContext } from "@/project/instance-leases"
import { Project } from "@/project/project"
import { ProviderAccountUsage } from "@/provider/account-usage"
import { operationProjection } from "@/provider/provider-catalog"
import { discoverProviderModels, testProviderConnection } from "@/provider/operations"
import { removeProvider } from "@/provider/removal"
import { Pty } from "@/pty"
import { resolveNetworkOptions } from "@/cli/network"
import { AppDocumentation } from "@/server/routes/documentation"
import { assertEmptyJsonBody } from "@/server/routes/squad-route-operations"
import { Server } from "@/server/server"
import { rightSidebarConversationMetadata } from "@/chat/identity"
import { Session } from "@/session"
import { SessionArchiveTimestamp } from "@/session/archive-target"
import { SystemTerminal } from "@/system-terminal"
import { AutomationService } from "@/scheduler/automation-service"
import { executionTargets } from "@/scheduler/automation/targets"
import { Database, eq } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { AttachmentDownloadFilenameSchema } from "@opencorvus-ai/transport-protocol"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import pkg from "../package.json"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 12 Astra Slices AQ & AR backend contract remediation", () => {
  test("AQ-01/AQ-05/AQ-06: prototype keys return structured errors, removal rejects reserved keys, and Auth validates external/wellknown", async () => {
    const emptyConfig = Config.Info.parse({})
    for (const key of ["toString", "constructor", "__proto__"]) {
      const usage = await ProviderAccountUsage.read(key, emptyConfig)
      expect(usage.ok).toBe(false)
      if (!usage.ok) expect(usage.error.code).toBe("PROVIDER_USAGE_UNSUPPORTED")

      const projected = await operationProjection(key, { config: emptyConfig, global: true })
      expect(projected.code).toBe("provider_unavailable")

      const tested = await testProviderConnection(key, undefined, {
        global: true,
        config: async () => emptyConfig,
      })
      expect(tested.status).toBe(400)
      expect(tested.body.code).toBe("provider_unavailable")

      const discovered = await discoverProviderModels(
        { api: "http://127.0.0.1:1/v1", providerID: key },
        { global: true, config: async () => Config.Info.parse({ provider: { openai: {} } }) },
      )
      expect(discovered.status).toBe(200)
      expect(discovered.body.ok).toBe(false)
    }

    await expect(removeProvider({ providerID: "__proto__", scope: "global" })).rejects.toMatchObject({
      name: "AuthInvalidProviderKeyError",
    })

    expect(Auth.External.safeParse({ type: "external", methodID: "   " }).success).toBe(false)
    expect(Auth.External.safeParse({ type: "external", methodID: "sso-main" }).success).toBe(true)
    expect(Auth.WellKnown.safeParse({ type: "wellknown", key: "", token: "tok" }).success).toBe(false)
    expect(Auth.WellKnown.safeParse({ type: "wellknown", key: "<redacted>", token: "tok" }).success).toBe(false)
    expect(Auth.WellKnown.safeParse({ type: "wellknown", key: "k", token: "<redacted>" }).success).toBe(false)
    expect(Auth.WellKnown.safeParse({ type: "wellknown", key: "k", token: "valid-token" }).success).toBe(true)
  })

  test("AQ-02/AQ-08/AQ-09/AQ-12: squad configuration remove purges secrets, archive rejects invalid base64 & symlinks, empty-body check rejects non-JSON", async () => {
    const identity = {
      installationScope: "project" as const,
      projectID: "prj_round12_aq02",
      namespace: "audit",
      id: "aq02-squad",
    }
    const schema = {
      fields: [
        {
          key: "api_token",
          label: "API Token",
          type: "secret" as const,
          required: false,
        },
      ],
    }
    await ExpertSquadConfigurationStore.update({
      identity,
      configuration: schema,
      updates: { api_token: "secret-aq02-token" },
    })
    const before = await ExpertSquadConfigurationStore.inspect({ identity, configuration: schema })
    expect(before.fields[0]?.configured).toBe(true)

    expect(await ExpertSquadConfigurationStore.remove(identity)).toBe(true)
    expect(await ExpertSquadConfigurationStore.remove(identity)).toBe(false)
    const after = await ExpertSquadConfigurationStore.inspect({ identity, configuration: schema })
    expect(after.fields[0]?.configured).toBe(false)

    await expect(
      readArchiveFiles({
        archiveBase64: "!!!not-valid-base64$$$",
        filename: "bad.zip",
        installationScope: "project",
        projectDirectory: process.cwd(),
      }),
    ).rejects.toThrow("invalid base64 characters")

    const writer = new ZipWriter(new BlobWriter("application/zip"))
    await writer.add("audit/sym-squad/README.md", new TextReader("../../../../README.md"), {
      externalFileAttributes: 0xa1ff0000,
    })
    const zipBlob = await writer.close()
    const zipBase64 = Buffer.from(await zipBlob.arrayBuffer()).toString("base64")
    await expect(
      readArchiveFiles({
        archiveBase64: zipBase64,
        filename: "symlink.zip",
        installationScope: "project",
        projectDirectory: process.cwd(),
      }),
    ).rejects.toThrow("must not be a symbolic link")

    await expect(
      assertEmptyJsonBody(
        {
          header: () => "text/plain",
          text: async () => "bogus-non-json",
        },
        "Expert squad bundled repair",
      ),
    ).rejects.toMatchObject({
      name: "ExpertSquadPackageError",
      data: { message: "Expert squad bundled repair requires an empty body or valid empty JSON object" },
    })

    expect(AppDocumentation.info.version).toBe(pkg.version)
  })

  test("AQ-03/AQ-04/AQ-07/AQ-10/AQ-11: config env/file errors, Global.Path.config rejection, mission-skill collision, goal whitespace & attachment filename", async () => {
    await expect(
      ConfigPaths.substitute('{"username":"{env:DEFINITELY_UNSET_ROUND12_AQ03}"}', "test.jsonc", "error"),
    ).rejects.toMatchObject({
      name: "ConfigInvalidError",
    })

    const app = Server.App()
    await using project = await memoryProject()
    const envRes = await app.request(`/config?directory=${encodeURIComponent(project.path)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "{env:DEFINITELY_UNSET_ROUND12_AQ03}" }),
    })
    expect(envRes.status).toBe(400)
    const envBody = (await envRes.json()) as { data?: { message?: string } }
    expect(envBody.data?.message).toContain("DEFINITELY_UNSET_ROUND12_AQ03")

    const fileRes = await app.request(`/config?directory=${encodeURIComponent(project.path)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "{file:./missing-aq03-file.txt}" }),
    })
    expect(fileRes.status).toBe(400)
    const fileBody = (await fileRes.json()) as { data?: { message?: string } }
    expect(fileBody.data?.message).toContain("missing-aq03-file.txt")

    await fs.mkdir(Global.Path.config, { recursive: true })
    await expect(Project.inspectWorkspaceDirectory(Global.Path.config)).rejects.toMatchObject({
      name: "ProjectDirectoryIntegrityError",
      data: { reason: "reserved-internal" },
    })

    await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(path.join(project.path, ".opencorvus", "mission-skills"), "blocking file", "utf8")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await expect(MissionSkillRoots.ensure("project")).rejects.toMatchObject({
          name: "MissionSkillRootError",
          data: { reason: "directory_collision" },
        })
      },
    })

    const create = { requestID: crypto.randomUUID(), objective: "valid goal", turnBudget: 3 }
    const update = {
      requestID: crypto.randomUUID(),
      goalID: "g1",
      expectedRevision: "r1",
      status: "paused" as const,
      reason: "pause",
    }
    expect(ContinuousGoalCreate.parse(create)).toEqual(create)
    expect(ContinuousGoalUpdate.parse(update)).toEqual(update)
    const blankCreate = ContinuousGoalCreate.safeParse({ ...create, requestID: "   " })
    const blankUpdate = ContinuousGoalUpdate.safeParse({ ...update, requestID: "\t\n" })
    expect(blankCreate.error?.issues[0]?.path).toEqual(["requestID"])
    expect(blankUpdate.error?.issues[0]?.path).toEqual(["requestID"])

    expect(AttachmentDownloadFilenameSchema.safeParse("  ").success).toBe(false)
    expect(AttachmentDownloadFilenameSchema.safeParse("../../evil.txt").success).toBe(false)
    expect(AttachmentDownloadFilenameSchema.safeParse("dir\\evil.txt").success).toBe(false)
    expect(AttachmentDownloadFilenameSchema.safeParse("report-2026.pdf").success).toBe(true)
  })

  test("AR-02/AR-06/AR-08/AR-09/AR-11: Windows SystemTerminal quoting, fork title replay conflict, WorkLedger header auth, memory NUL/redacted guards, CLI port & schemas", async () => {
    const winInteractive = SystemTerminal.buildCommand({
      platform: "win32",
      cwd: "C:\\dir with space",
      terminalApp: "C:\\Windows\\System32\\cmd.exe",
    })
    expect(winInteractive.windowsVerbatimArguments).toBe(true)
    expect(winInteractive.args[3]).toMatch(/^"start "" \/D "C:\\dir with space" "cmd\.exe" "\/k""$/)

    const winCmd = SystemTerminal.buildCommand({
      platform: "win32",
      cwd: "C:\\dir with space",
      terminalApp: "C:\\Windows\\System32\\cmd.exe",
      profile: { command: "cmd.exe", args: [], icon: "terminal" },
      command: "C:\\dir with space\\tool.cmd",
      args: ["hello world"],
    })
    expect(winCmd.windowsVerbatimArguments).toBe(true)
    expect(winCmd.args.at(-1)).toBe(`""C:\\dir with space\\tool.cmd" "hello world""`)

    const winPs = SystemTerminal.buildCommand({
      platform: "win32",
      cwd: "C:\\dir with space",
      terminalApp: "C:\\Windows\\System32\\cmd.exe",
      profile: { command: "powershell.exe", args: ["-NoLogo"], icon: "powershell" },
      command: "C:\\dir with space\\tool.cmd",
      args: ['quote"here'],
    })
    expect(winPs.windowsVerbatimArguments).toBeUndefined()

    await using project = await memoryProject()
    const created = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const base = await Session.create({
          title: "Base Fork Source",
          kind: "assistant",
          metadata: rightSidebarConversationMetadata("chat"),
        })
        const first = await Session.fork({
          sessionID: base.id,
          requestID: "ar06-req-1",
          title: "Fork Title A",
        })
        const same = await Session.fork({
          sessionID: base.id,
          requestID: "ar06-req-1",
          title: "Fork Title A",
        })
        expect(same.id).toBe(first.id)
        await expect(
          Session.fork({
            sessionID: base.id,
            requestID: "ar06-req-1",
            title: "Fork Title B",
          }),
        ).rejects.toMatchObject({ name: "SessionForkReplayConflictError" })
        return base
      },
    })

    const app = Server.App()
    const selectionRes = await app.request(`/work-ledger/selection/session/${created.id}`, {
      headers: { "x-opencorvus-directory": project.path },
    })
    expect(selectionRes.status).toBe(200)
    const selectionBody = (await selectionRes.json()) as { sessionID?: string }
    expect(selectionBody.sessionID).toBe(created.id)

    expect(GlobalUserMemory.globalNoteContent.safeParse("\u0000").success).toBe(false)
    expect(GlobalUserMemory.globalDocumentContent.parse("hello world")).toBe("hello world")
    expect(GlobalUserMemory.globalDocumentContent.safeParse("hello\u0000world").success).toBe(false)
    expect(
      GlobalUserMemory.globalNoteContent.safeParse(
        "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\n-----END PRIVATE KEY-----",
      ).success,
    ).toBe(false)
    expect(GlobalUserMemory.globalNoteContent.safeParse("Prefer concise summaries").success).toBe(true)

    for (const port of [-1, 99999, 18432.5]) {
      await expect(
        resolveNetworkOptions({ port, hostname: undefined, mdns: undefined, "mdns-domain": undefined, cors: [] }),
      ).rejects.toThrow("Invalid --port value")
    }
    expect(SessionArchiveTimestamp.safeParse(-1).success).toBe(false)
    expect(SessionArchiveTimestamp.safeParse(1_700_000_000_000).success).toBe(true)
    expect(Pty.Input.parse({ data: "hi" })).toEqual({ data: "hi" })
    expect(Pty.Input.safeParse({ data: "hi", extra: 1 }).success).toBe(false)
  })

  test("AR-01/AR-04/AR-05/AR-07: parked dispose re-entry settles without deadlock, aborted provideProjectIdentity unwinds, automations reject archived/root sessions, and POST /pty preserves 409", async () => {
    await using project = await memoryProject()
    let disposePromise: Promise<void> | undefined
    await Instance.provide({
      directory: project.path,
      init: async () => {},
      fn: async () => {
        // Park a concurrent external dispose on this project entry while holding the outer serving lease.
        disposePromise = runOutsideInstanceContext(async () =>
          Instance.provide({ directory: project.path, fn: () => Instance.dispose() }),
        )
        await Bun.sleep(25)
        // Synchronous inner tryProvideActive preserves leaseContext and completes without AB-BA deadlock.
        const result = await Instance.tryProvideActive({
          directory: project.path,
          fn: () => "reentered-under-parked-dispose",
        })
        expect(result).toBe("reentered-under-parked-dispose")
      },
    })
    await disposePromise

    const controller = new AbortController()
    controller.abort(new Error("client-disconnected"))
    await expect(
      Instance.provideProjectIdentity({
        directory: project.path,
        signal: controller.signal,
        fn: () => "should-not-run",
      }),
    ).rejects.toThrow("client-disconnected")

    const { archivedID, rootID, liveID } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const archived = await Session.create({ title: "Archived Automation Target", kind: "assistant" })
        await Session.setArchived({ sessionID: archived.id, time: Date.now() })
        const root = await Session.create({ title: "Root Container Session", kind: "root" })
        const live = await Session.create({ title: "Live Session Later Archived", kind: "assistant" })
        return { archivedID: archived.id, rootID: root.id, liveID: live.id }
      },
    })

    const app = Server.App()
    const validRecurrence = "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY"
    const archivedAuto = await app.request("/global/automations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Archived Target Check",
        prompt: "ping",
        recurrence: validRecurrence,
        target: { scope: "session", sessionId: archivedID },
      }),
    })
    expect(archivedAuto.status).toBe(400)
    expect(await archivedAuto.text()).toContain("Archived sessions cannot be targeted")

    const rootAuto = await app.request("/global/automations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Root Target Check",
        prompt: "ping",
        recurrence: validRecurrence,
        target: { scope: "session", sessionId: rootID },
      }),
    })
    expect(rootAuto.status).toBe(400)
    expect(await rootAuto.text()).toContain("Root container sessions cannot be targeted")

    const createdAuto = await AutomationService.create({
      name: "Live Then Archived",
      prompt: "ping",
      recurrence: validRecurrence,
      target: { scope: "session", sessionId: liveID },
    })
    await Instance.provide({
      directory: project.path,
      fn: () => Session.setArchived({ sessionID: liveID, time: Date.now() }),
    })
    const row = Database.use((db) =>
      db
        .select()
        .from(
          // Query via AutomationService read model? Use executionTargets directly with latest row.
          // Read directly from automation table via AutomationService.get is cleaner; check targets below:
          SessionTable,
        )
        .where(eq(SessionTable.id, liveID))
        .get(),
    )
    expect(row?.time_archived).toBeGreaterThan(0)
    const targets = await executionTargets(
      {
        id: createdAuto.id,
        revision_id: createdAuto.revisionId,
        scope: "session",
        session_id: liveID,
      } as Parameters<typeof executionTargets>[0],
      "fire_round12_ar05",
    )
    expect(targets).toEqual([
      { scope: "session", projectID: null, sessionID: liveID, disposition: "target_archived" },
    ])

    const ptyUnknown = await app.request(`/pty?directory=${encodeURIComponent(project.path)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profileID: "no-such-profile-ar07" }),
    })
    expect(ptyUnknown.status).toBe(400)
    expect(((await ptyUnknown.json()) as { name?: string }).name).toBe("TerminalProfileConfigError")

    const prevDisableProject = process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG
    process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = "0"
    try {
      await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
      await fs.writeFile(path.join(project.path, ".opencorvus", "opencorvus.jsonc"), "{}\n", "utf8")
      await fs.writeFile(path.join(project.path, "opencorvus.json"), "{}\n", "utf8")
      await Instance.disposeAll()
      const ptyConflict = await app.request(`/pty?directory=${encodeURIComponent(project.path)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ profileID: "cmd" }),
      })
      expect(ptyConflict.status).toBe(409)
      const ptyConflictBody = (await ptyConflict.json()) as { name?: string }
      expect(ptyConflictBody.name).toBe("NonCanonicalConfigFileError")
    } finally {
      if (prevDisableProject === undefined) delete process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG
      else process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = prevDisableProject
    }
  })
})
