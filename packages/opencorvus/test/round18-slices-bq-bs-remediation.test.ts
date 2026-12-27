import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "../src/project/instance"
import { Server } from "../src/server/server"
import { Session } from "../src/session"
import { SessionControl } from "../src/session/control"
import { SessionInbox } from "../src/session/inbox"
import { SessionPromptOwner } from "../src/session/prompt/owner"
import { Recurrence, InvalidAutomationRecurrenceError } from "../src/scheduler/recurrence"
import { McpConfigSchema } from "../src/config/mcp-schema"
import { ChannelRegistry } from "../src/channel/registry"
import { PromptProfileResolver } from "../src/expert-squad/prompt-profile-resolver"
import { writeExpertSquadPackage } from "@opencorvus-ai/sdk/expert-squad-authoring"
import { Identifier } from "../src/id/id"
import { Database } from "../src/storage/db"
import { acquireControlLeaseInTransaction } from "../src/engine/control-lease"
import { topRowCandidates } from "../src/work-ledger/candidate-query"
import { ProviderError } from "../src/provider/error"
import { DeclarativeHooks } from "../src/hooks"
import { Log } from "../src/util/log"

afterEach(async () => {
  await Instance.disposeAll()
})

function req(url: string, directory: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set("x-opencorvus-directory", directory)
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json")
  return new Request(url, { ...init, headers })
}

describe("Round 18 (Slices BQ–BS + BT-08) backend root-cause contract tests", () => {
  test("BQ-01: cancelPendingUnleased durably cancels unleased manual_summarize controls and preserves leased controls", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "BQ-01 compaction control" })
        const unleased = SessionControl.create({
          sessionID: session.id,
          kind: "manual_summarize",
          payload: { source_user_message_id: Identifier.ascending("message") },
        })
        const leased = SessionControl.create({
          sessionID: session.id,
          kind: "manual_summarize",
          payload: { source_user_message_id: Identifier.ascending("message") },
        })
        Database.immediateTransaction((db) => {
          acquireControlLeaseInTransaction(db, {
            target: "session_control",
            targetID: leased.id,
            ownerOccurrenceID: "occ-leased-test",
            now: Date.now(),
            leaseMilliseconds: 30_000,
          })
        })

        const settled = SessionControl.cancelPendingUnleased({
          sessionID: session.id,
          kinds: ["manual_summarize"],
          error: "CompactionCancelledError: session aborted",
          payload: {
            error_name: "CompactionCancelledError",
            error_reason: "cancelled",
            error_message: "session aborted",
            error_data: { sessionID: session.id, message: "session aborted", source: "session.abort" },
          },
        })

        expect(settled.map((row) => row.id)).toEqual([unleased.id])
        const reloadedUnleased = SessionControl.get(unleased.id)
        const reloadedLeased = SessionControl.get(leased.id)
        expect(reloadedUnleased?.status).toBe("failed")
        expect(reloadedUnleased?.payload.error_reason).toBe("cancelled")
        expect((reloadedUnleased?.payload.error_data as { controlID?: string })?.controlID).toBe(unleased.id)
        expect(reloadedLeased?.status).toBe("pending")
      },
    })
  })

  test("BQ-02: PATCH /config validates newly authored project model even when OPENCORVUS_CONFIG_CONTENT overrides model", async () => {
    const previousInline = process.env.OPENCORVUS_CONFIG_CONTENT
    await using tmp = await tmpdir({ git: true })
    const inlineCatalog = {
      model: "bqinline/valid-model",
      provider: {
        bqinline: {
          npm: "@ai-sdk/openai-compatible",
          name: "BQ Inline",
          options: { baseURL: "http://127.0.0.1:18461/v1", apiKey: "bq-test-key" },
          models: {
            "valid-model": {
              id: "valid-model",
              name: "Valid Model",
              limit: { context: 64000, output: 4096 },
              modalities: { input: ["text"], output: ["text"] },
            },
          },
        },
      },
    }
    process.env.OPENCORVUS_CONFIG_CONTENT = JSON.stringify(inlineCatalog)
    try {
      const app = Server.App()
      const res = await app.fetch(
        req("http://localhost/config", tmp.path, {
          method: "PATCH",
          body: JSON.stringify({ model: "bqinline/missing-model" }),
        }),
      )
      expect(res.status).toBe(400)
      const body = (await res.json()) as { name?: string; data?: { providerID?: string; modelID?: string } }
      expect(body.name).toBe("ProviderModelNotFoundError")
      expect(body.data?.providerID).toBe("bqinline")
      expect(body.data?.modelID).toBe("missing-model")
    } finally {
      if (previousInline === undefined) delete process.env.OPENCORVUS_CONFIG_CONTENT
      else process.env.OPENCORVUS_CONFIG_CONTENT = previousInline
    }
  })

  test("BQ-03: inbox returnClaim projects structured lastFailure on parked views", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "BQ-03 parked failure" })
        const enqueued = SessionInbox.enqueue(
          {
            sessionID: session.id,
            agent: "coding",
            parts: [{ type: "text", text: "Hello parked failure" }],
          },
          { wakeup: false },
        )
        const acquired = SessionPromptOwner.acquire({
          sessionID: session.id,
          projectID: session.projectID,
          directory: session.directory,
        })
        expect(acquired.acquired).toBe(true)
        if (!acquired.acquired) throw new Error("expected prompt owner acquisition")
        try {
          const claimed = SessionInbox.claim({
            sessionID: session.id,
            target: "next_turn",
            ownerGeneration: acquired.authority.generation,
          })
          expect(claimed?.claim.items.map((item) => item.id)).toEqual([enqueued.item.id])

          const returned = SessionInbox.returnClaim({
            sessionID: session.id,
            claimID: claimed!.claim.claimID,
            reason: "failed_before_admission",
            activeExecution: false,
            failure: {
              name: "MissingModelConfigError",
              message: "No model configured for agent coding",
            },
          })
          expect(returned?.parked).toBe(true)
          expect(returned?.lastFailure).toEqual({
            reason: "failed_before_admission",
            name: "MissingModelConfigError",
            message: "No model configured for agent coding",
          })
        } finally {
          SessionPromptOwner.release(acquired.authority)
        }

        const reread = SessionInbox.view(session.id)
        expect(reread.parked).toBe(true)
        expect(reread.lastFailure?.name).toBe("MissingModelConfigError")
      },
    })
  })

  test("BQ-04 & BQ-05: summarize preserves SessionInboxEditUnsupportedError on archived sessions and public question/message ingress enforces canonical IDs", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    const createdRes = await app.fetch(req("http://localhost/session", tmp.path, { method: "POST", body: JSON.stringify({ kind: "assistant", title: "BQ-04/05" }) }))
    expect(createdRes.status).toBe(200)
    const created = (await createdRes.json()) as { id: string }

    const badQuestion = await app.fetch(
      req("http://localhost/question/que/reply", tmp.path, {
        method: "POST",
        body: JSON.stringify({ answers: [["yes"]] }),
      }),
    )
    expect(badQuestion.status).toBe(400)

    const badMessageID = await app.fetch(
      req(`http://localhost/session/${created.id}/message`, tmp.path, {
        method: "POST",
        body: JSON.stringify({ messageID: "msg", parts: [{ type: "text", text: "short id" }] }),
      }),
    )
    expect(badMessageID.status).toBe(400)

    const archivedRes = await app.fetch(
      req(`http://localhost/session/${created.id}`, tmp.path, {
        method: "PATCH",
        body: JSON.stringify({ time: { archived: Date.now() } }),
      }),
    )
    expect(archivedRes.status).toBe(200)

    const summarizeArchived = await app.fetch(
      req(`http://localhost/session/${created.id}/summarize`, tmp.path, {
        method: "POST",
        body: JSON.stringify({ providerID: "openai", modelID: "gpt-5.5" }),
      }),
    )
    expect(summarizeArchived.status).toBe(400)
    const archivedBody = (await summarizeArchived.json()) as { name?: string; data?: { sessionID?: string } }
    expect(archivedBody.name).toBe("SessionInboxEditUnsupportedError")
    expect(archivedBody.data?.sessionID).toBe(created.id)
  })

  test("BR-03: Recurrence rejects duplicate TZID and TZID combined with Z suffix on RDATE and EXDATE", () => {
    expect(() =>
      Recurrence.parse("DTSTART:20290101T000000Z\nRRULE:FREQ=DAILY\nRDATE;TZID=Asia/Shanghai:20281230T090000Z"),
    ).toThrow(InvalidAutomationRecurrenceError)

    expect(() =>
      Recurrence.parse(
        "DTSTART:20290101T000000Z\nRRULE:FREQ=DAILY\nRDATE;TZID=Asia/Shanghai;tzid=America/New_York:20281230T090000",
      ),
    ).toThrow(InvalidAutomationRecurrenceError)

    expect(() =>
      Recurrence.parse("DTSTART:20290101T000000Z\nRRULE:FREQ=DAILY\nEXDATE;TZID=Asia/Shanghai:20290101T080000Z"),
    ).toThrow(InvalidAutomationRecurrenceError)

    const valid = Recurrence.parse(
      "DTSTART:20290101T000000Z\nRRULE:FREQ=DAILY\nRDATE;TZID=Asia/Shanghai:20281230T090000",
    )
    expect(valid.normalized).toContain("RDATE:20281230T010000Z")
  })

  test("BR-04: Work-ledger candidate query matches directory symlink aliases identically to the canonical directory", async () => {
    await using tmp = await tmpdir({ git: true })
    const aliasPath = `${tmp.path}-alias`
    await fs.symlink(tmp.path, aliasPath, process.platform === "win32" ? "junction" : "dir")
    try {
      const app = Server.App()
      const chatRes = await app.fetch(req("http://localhost/coding/chat/session", tmp.path, { method: "POST", body: JSON.stringify({}) }))
      expect(chatRes.status).toBe(201)
      const chatBody = (await chatRes.json()) as { session: { id: string } }
      const createdID = chatBody.session.id
      const directRows = topRowCandidates({ directory: tmp.path, limit: 20 })
      const aliasRows = topRowCandidates({ directory: aliasPath, limit: 20 })
      expect(directRows.some((row) => row.id === createdID)).toBe(true)
      expect(aliasRows.map((row) => row.rowKey)).toEqual(directRows.map((row) => row.rowKey))
    } finally {
      await fs.rm(aliasPath, { recursive: true, force: true })
    }
  })

  test("BR-05, BR-07, BR-08 & BS-06: duplicate JSON keys in PATCH /config, strict PATCH /project/current, and MCP credential header validation", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()

    const dupConfig = await app.fetch(
      req("http://localhost/config", tmp.path, {
        method: "PATCH",
        body: '{"channel":{"slack":{"enabled":true},"slack":{"enabled":false}}}',
      }),
    )
    expect(dupConfig.status).toBe(400)
    const dupBody = (await dupConfig.json()) as { data?: { message?: string } }
    expect(dupBody.data?.message).toContain("channel.slack")

    const extraProjectField = await app.fetch(
      req("http://localhost/project/current", tmp.path, {
        method: "PATCH",
        body: JSON.stringify({ name: "Renamed", icon: { color: "red" } }),
      }),
    )
    expect(extraProjectField.status).toBe(400)

    const mcpIssues = McpConfigSchema.validateMcpDefinitionIssues("hdr", {
      type: "remote",
      url: "http://127.0.0.1:18463/mock",
      transport: "sse",
      enabled: false,
      oauth: false,
      credential: { type: "header", name: "Invalid Field" },
    })
    expect(mcpIssues).toEqual([
      { path: ["credential", "name"], message: 'Invalid header name: "Invalid Field".' },
    ])

    const validMcpIssues = McpConfigSchema.validateMcpDefinitionIssues("hdr", {
      type: "remote",
      url: "http://127.0.0.1:18463/mock",
      transport: "sse",
      enabled: false,
      oauth: false,
      credential: { type: "header", name: "X-Custom-Token" },
    })
    expect(validMcpIssues).toEqual([])
  })

  test("BS-02: failed declarative hook warning logs omit raw credential-shaped stderr", async () => {
    await using tmp = await tmpdir({ git: true })
    const hookScript = path.join(tmp.path, "emit-secret.mjs")
    const stderrPayload = "password=R18_SECRET_PASS api_key=R18_SECRET_KEY\n"
    await fs.writeFile(
      hookScript,
      `process.stderr.write(${JSON.stringify(stderrPayload)}); process.exit(1);\n`,
      "utf8",
    )

    await Log.init({ print: false, dev: true, level: "WARN" })
    const result = await DeclarativeHooks.dispatchPluginLifecycle({
      name: "tool.execute.before",
      projectDir: tmp.path,
      trustedProjects: [tmp.path],
      inlineHooks: {
        PreToolUse: [
          {
            name: "r18-diag-hook",
            matcher: "diag",
            command: `node ${JSON.stringify(hookScript)}`,
          },
        ],
      },
      input: { tool: "diag" },
      output: { args: {} },
    })
    await Log.flush()
    expect(result.feedback).toEqual([])
    expect(ProviderError.redactSensitiveProviderText("api_key=R18_SECRET_KEY")).toContain("<redacted>")
    const logLines = (await Log.read({ lines: 80 })).lines
    const hookWarnLine = logLines.findLast((line) => line.includes("declarative hook exited non-zero") && line.includes("r18-diag-hook"))
    expect(hookWarnLine).toBeDefined()
    const parsedWarn = JSON.parse(hookWarnLine!) as { data?: Record<string, unknown> }
    const fields = parsedWarn.data ?? {}
    expect(fields.exitCode).toBe(1)
    expect(fields.hasStderr).toBe(true)
    expect(fields.stderrBytes).toBe(Buffer.byteLength(stderrPayload.trim(), "utf8"))
    expect(fields.stderrTruncated).toBe(false)
    expect(Object.keys(fields).sort()).toEqual([
      "async",
      "event",
      "exitCode",
      "hasStderr",
      "hookName",
      "source",
      "stderrBytes",
      "stderrTruncated",
    ])
  })

  test("BS-03, BS-04 & BS-05: squad uninstall cleans skill_mounts, incompatible replacement returns 409, and invalid session skill_mounts returns 400", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    const skillDir = path.join(tmp.path, ".opencorvus", "skill", "r18-skill")
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(
      path.join(skillDir, "SKILL.md"),
      "---\nname: r18-skill\ndescription: Round 18 test skill\n---\nSkill body\n",
      "utf8",
    )

    // Author squad v1 with worker `r18-worker` and v2 renaming it to `r18-worker-v2`
    const v1Dir = path.join(tmp.path, "..", `squad-v1-${Date.now()}`)
    const v2Dir = path.join(tmp.path, "..", `squad-v2-${Date.now()}`)
    try {
      await writeExpertSquadPackage({
        directory: v1Dir,
        definition: {
          manifest: {
            schema_version: 2,
            namespace: "r18-local",
            id: "r18-squad",
            label: "R18 Squad",
            version: "2026.12.28.1",
            description: "Round 18 test squad v1",
            product_pillars: ["code"],
            readme: "README.md",
            selector: {
              summary: "R18 squad",
              selection_guidance: "R18 test only",
              instructions: "selector.md",
            },
            capability_sets: {},
            capability_projection: {
              scheduler: { base_role: "orchestrator", capability_refs: [] },
              agents: {
                "r18-worker": {
                  base_role: "build",
                  capability_refs: [],
                  label: "R18 Worker",
                  description: "Worker v1",
                  prompt: "agents/r18-worker/system.md",
                },
              },
              virtual_workflows: {},
            },
          },
          files: {
            "README.md": "# R18 v1\n",
            "selector.md": "# Selector\n",
            "agents/r18-worker/system.md": "Worker v1 prompt\n",
          },
        },
      })
      await writeExpertSquadPackage({
        directory: v2Dir,
        definition: {
          manifest: {
            schema_version: 2,
            namespace: "r18-local",
            id: "r18-squad",
            label: "R18 Squad",
            version: "2026.12.28.2",
            description: "Round 18 test squad v2",
            product_pillars: ["code"],
            readme: "README.md",
            selector: {
              summary: "R18 squad",
              selection_guidance: "R18 test only",
              instructions: "selector.md",
            },
            capability_sets: {},
            capability_projection: {
              scheduler: { base_role: "orchestrator", capability_refs: [] },
              agents: {
                "r18-worker-v2": {
                  base_role: "build",
                  capability_refs: [],
                  label: "R18 Worker V2",
                  description: "Worker v2",
                  prompt: "agents/r18-worker-v2/system.md",
                },
              },
              virtual_workflows: {},
            },
          },
          files: {
            "README.md": "# R18 v2\n",
            "selector.md": "# Selector\n",
            "agents/r18-worker-v2/system.md": "Worker v2 prompt\n",
          },
        },
      })

      // Install v1 into project scope
      const installRes = await app.fetch(
        req("http://localhost/expert-squad/import-folder", tmp.path, {
          method: "POST",
          body: JSON.stringify({ sourceDirectory: v1Dir, installationScope: "project" }),
        }),
      )
      expect(installRes.status).toBe(200)
      const installed = (await installRes.json()) as { after: { packageDigest: string } }

      // Create root session & test BS-05: invalid skill_mounts at session scope returns 400 (not 500)
      const sessionRes = await app.fetch(
        req("http://localhost/session", tmp.path, { method: "POST", body: JSON.stringify({ kind: "assistant", title: "BS-03/04/05 root" }) }),
      )
      expect(sessionRes.status).toBe(200)
      const session = (await sessionRes.json()) as { id: string }

      const invalidSessionMount = await app.fetch(
        req("http://localhost/skill/mount", tmp.path, {
          method: "PATCH",
          body: JSON.stringify({
            scope: "session",
            sessionID: session.id,
            expertSquadID: "base",
            agentID: "orchestrator",
            defaultSkillRef: "default/skill/r18-missing",
            override: true,
          }),
        }),
      )
      expect(invalidSessionMount.status).toBe(400)

      const invalidSessionOverlay = await app.fetch(
        req(`http://localhost/session/${session.id}/config`, tmp.path, {
          method: "PATCH",
          body: JSON.stringify({
            skill_mounts: { base: { orchestrator: { "default/skill/r18-missing": true } } },
          }),
        }),
      )
      expect(invalidSessionOverlay.status).toBe(400)
      const overlayErr = (await invalidSessionOverlay.json()) as { name?: string }
      expect(overlayErr.name).toBe("SkillMountReferenceError")

      // Activate r18-squad & mount r18-skill onto r18-worker at BOTH project and session scopes
      expect(
        (
          await app.fetch(
            req("http://localhost/config", tmp.path, {
              method: "PATCH",
              body: JSON.stringify({ prompt_profile: { active: "r18-squad" } }),
            }),
          )
        ).status,
      ).toBe(200)
      expect(
        (
          await app.fetch(
            req(`http://localhost/session/${session.id}/config`, tmp.path, {
              method: "PATCH",
              body: JSON.stringify({ prompt_profile: { active: "r18-squad" } }),
            }),
          )
        ).status,
      ).toBe(200)
      expect(
        (
          await app.fetch(
            req("http://localhost/skill/mount", tmp.path, {
              method: "PATCH",
              body: JSON.stringify({
                scope: "project",
                expertSquadID: "r18-squad",
                agentID: "r18-worker",
                defaultSkillRef: "default/skill/r18-skill",
                override: true,
              }),
            }),
          )
        ).status,
      ).toBe(200)
      expect(
        (
          await app.fetch(
            req("http://localhost/skill/mount", tmp.path, {
              method: "PATCH",
              body: JSON.stringify({
                scope: "session",
                sessionID: session.id,
                expertSquadID: "r18-squad",
                agentID: "r18-worker",
                defaultSkillRef: "default/skill/r18-skill",
                override: true,
              }),
            }),
          )
        ).status,
      ).toBe(200)

      // BS-04: digest-pinned upgrade renaming r18-worker -> r18-worker-v2 must fail 409 before moving bytes
      const incompatibleUpgrade = await app.fetch(
        req("http://localhost/expert-squad/import-folder", tmp.path, {
          method: "POST",
          body: JSON.stringify({
            sourceDirectory: v2Dir,
            installationScope: "project",
            expectedCurrentPackageDigest: installed.after.packageDigest,
          }),
        }),
      )
      expect(incompatibleUpgrade.status).toBe(409)
      const conflictBody = (await incompatibleUpgrade.json()) as {
        name?: string
        data?: { conflicts?: Array<{ scope: string; agentID: string }> }
      }
      expect(conflictBody.name).toBe("ExpertSquadReplacementSkillMountConflictError")
      expect(conflictBody.data?.conflicts?.some((item) => item.scope === "project" && item.agentID === "r18-worker")).toBe(true)
      expect(conflictBody.data?.conflicts?.some((item) => item.scope === "session" && item.agentID === "r18-worker")).toBe(true)

      // BS-03: uninstall cleans dangling skill_mounts at both project & session scopes so subsequent config writes succeed
      const uninstallRes = await app.fetch(
        req("http://localhost/expert-squad/uninstall", tmp.path, {
          method: "POST",
          body: JSON.stringify({
            id: "r18-squad",
            installationScope: "project",
            replacementID: "base",
          }),
        }),
      )
      expect(uninstallRes.status).toBe(200)

      const unrelatedProjectPatch = await app.fetch(
        req("http://localhost/config", tmp.path, {
          method: "PATCH",
          body: JSON.stringify({ username: "R18-After-Uninstall" }),
        }),
      )
      expect(unrelatedProjectPatch.status).toBe(200)

      const sessionCfgAfter = await app.fetch(req(`http://localhost/session/${session.id}/config`, tmp.path))
      expect(sessionCfgAfter.status).toBe(200)
      const sessionCfgBody = (await sessionCfgAfter.json()) as { config: { skill_mounts?: Record<string, unknown> } }
      expect(Object.keys(sessionCfgBody.config.skill_mounts ?? {})).toEqual([])
    } finally {
      await fs.rm(v1Dir, { recursive: true, force: true })
      await fs.rm(v2Dir, { recursive: true, force: true })
    }
  })

  test("BT-08 backend: ChannelRegistry.list exposes structured runtime_reason on every channel entry", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const list = await ChannelRegistry.list()
        expect(list.length).toBeGreaterThan(0)
        for (const item of list) {
          expect(ChannelRegistry.RuntimeReason.safeParse(item.runtime_reason).success).toBe(true)
        }
      },
    })
  })
})
