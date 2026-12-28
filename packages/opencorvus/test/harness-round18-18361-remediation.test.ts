import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { STREAM_INSTANCE_QUERY_KEY } from "@opencorvus-ai/transport-protocol"
import { Config } from "../src/config/config"
import { McpConfigSchema } from "../src/config/mcp-schema"
import { MCP } from "../src/mcp"
import { MissionSkillCatalog } from "../src/mission-skill/catalog"
import { GlobalUserMemory } from "../src/memory/global-user-memory"
import { PermissionAuthority } from "../src/permission/authority"
import { removeProvider } from "../src/provider/removal"
import { Instance } from "../src/project/instance"
import { HarnessOpSchema } from "../src/runtime/harness-protocol"
import { Server } from "../src/server/server"
import { ConfigRoutes } from "../src/server/routes/config"
import { ExpertSquadRoutes } from "../src/server/routes/expert-squad"
import { GlobalMemoryRoutes } from "../src/server/routes/global-memory"
import { McpRoutes } from "../src/server/routes/mcp"
import { SessionEventRoutes } from "../src/server/routes/session/events"
import { SessionConversationRoutes } from "../src/server/routes/session/conversation"
import { TaskEventStreamRoutes } from "../src/server/routes/task-event-stream"
import { globalConversationRoutes } from "../src/server/routes/global-conversations"
import { Session } from "../src/session"
import { tmpdir } from "./fixture/fixture"

describe("Round 18 (Slices BU-BX, Ports 18361-18365) Positive Contract Remediation", () => {
  test("BU-01 & BU-02: provider removal detaches paired variants and model-only agent switches atomically clear incompatible saved variants", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const setupPatch = {
          provider: {
            "bu-reason": {
              name: "BU Reason",
              npm: "@ai-sdk/openai-compatible",
              options: { baseURL: "http://127.0.0.1:18399/v1", apiKey: "test-key" },
              models: {
                chat: {
                  name: "Reason Chat",
                  reasoning: true,
                  variants: { "bu-deep": { reasoningEffort: "high" } },
                },
              },
            },
            "bu-plain": {
              name: "BU Plain",
              npm: "@ai-sdk/openai-compatible",
              options: { baseURL: "http://127.0.0.1:18398/v1", apiKey: "test-key" },
              models: {
                chat: {
                  name: "Plain Chat",
                  reasoning: false,
                },
              },
            },
          },
          agent: {
            coding: {
              model: "bu-reason/chat",
              variant: "bu-deep",
            },
          },
        }
        const setupRes = await ConfigRoutes().request("/", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(setupPatch),
        })
        expect(setupRes.status).toBe(200)

        // BU-02: explicit incompatible variant on agent.coding is still rejected with 400.
        const explicitBad = await ConfigRoutes().request("/", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agent: { coding: { model: "bu-plain/chat", variant: "bu-deep" } } }),
        })
        expect(explicitBad.status).toBe(400)

        // BU-02: model-only switch atomically clears the incompatible saved variant on agent.coding.
        const switchRes = await ConfigRoutes().request("/", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agent: { coding: { model: "bu-plain/chat" } } }),
        })
        expect(switchRes.status).toBe(200)
        const afterSwitch = await Config.get()
        expect(afterSwitch.agent?.coding?.model).toBe("bu-plain/chat")
        expect(afterSwitch.agent?.coding?.variant).toBeUndefined()

        // BU-01: restore bu-reason/chat + bu-deep, remove bu-reason -> detaches both model & variant.
        const restoreRes = await ConfigRoutes().request("/", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agent: { coding: { model: "bu-reason/chat", variant: "bu-deep" } } }),
        })
        expect(restoreRes.status).toBe(200)

        const receipt = await removeProvider({ providerID: "bu-reason", scope: "project" })
        expect(receipt.status).toBe("committed")
        expect(receipt.removedReferences).toContainEqual(["agent", "coding", "model"])
        expect(receipt.removedReferences).toContainEqual(["agent", "coding", "variant"])

        const afterRemove = await Config.get()
        expect(afterRemove.agent?.coding?.model).toBeUndefined()
        expect(afterRemove.agent?.coding?.variant).toBeUndefined()

        // Subsequent model-only switch to bu-plain/chat succeeds cleanly without orphaned variant error.
        const cleanSwitch = await ConfigRoutes().request("/", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agent: { coding: { model: "bu-plain/chat" } } }),
        })
        expect(cleanSwitch.status).toBe(200)
      },
    })
  }, 30_000)

  test("BU-03, BU-04, BV-03, BV-04: OpenAPI publishes binary channel attachment, aligned provider ID regexes, canonical squad catalog sessionID, and structural MCP constraints", async () => {
    const spec = (await Server.openapi()) as {
      paths: Record<string, Record<string, any>>
      components?: { schemas?: Record<string, any> }
    }

    // BU-03: GET /channel/attachment/{id} publishes binary format for both application/octet-stream and */*
    const channelAttContent = spec.paths["/channel/attachment/{id}"]?.get?.responses?.["200"]?.content
    expect(channelAttContent?.["application/octet-stream"]?.schema?.format).toBe("binary")
    expect(channelAttContent?.["*/*"]?.schema?.format).toBe("binary")

    // BU-04: project and global providerID path parameters publish identical minLength + nonblank pattern
    const projDelParam = spec.paths["/provider/{providerID}"]?.delete?.parameters?.find(
      (p: any) => p.name === "providerID",
    )?.schema
    const globalDelParam = spec.paths["/global/providers/{providerID}"]?.delete?.parameters?.find(
      (p: any) => p.name === "providerID",
    )?.schema
    expect(projDelParam).toEqual(globalDelParam)
    expect(projDelParam?.pattern).toBe("\\S")

    const projUsageParam = spec.paths["/provider/{providerID}/account-usage"]?.get?.parameters?.find(
      (p: any) => p.name === "providerID",
    )?.schema
    const globalUsageParam = spec.paths["/global/providers/{providerID}/account-usage"]?.get?.parameters?.find(
      (p: any) => p.name === "providerID",
    )?.schema
    expect(projUsageParam).toEqual(globalUsageParam)
    expect(projUsageParam?.pattern).toBe("\\S")

    // BV-03: /expert-squad/catalog sessionID query param publishes canonical ^ses_ pattern
    const catalogSessionParam = spec.paths["/expert-squad/catalog"]?.get?.parameters?.find(
      (p: any) => p.name === "sessionID",
    )?.schema
    expect(String(catalogSessionParam?.pattern ?? "")).toContain("^ses_")

    // BV-02 & BV-04: McpLocalConfig & McpRemoteConfig & POST /mcp publish machine-readable invariants
    const mcpLocal = spec.components?.schemas?.McpLocalConfig
    expect(mcpLocal?.properties?.command?.minItems).toBe(1)
    expect(mcpLocal?.properties?.environment?.propertyNames?.pattern).toBe("^[^\\u0000=]+$")

    const mcpRemote = spec.components?.schemas?.McpRemoteConfig
    expect(typeof mcpRemote?.properties?.url?.pattern).toBe("string")
    expect(typeof mcpRemote?.properties?.headers?.propertyNames?.pattern).toBe("string")

    const mcpPostSchema = spec.paths["/mcp"]?.post?.requestBody?.content?.["application/json"]?.schema
    expect(Array.isArray(mcpPostSchema?.anyOf)).toBe(true)
  })

  test("BU-05: CLI auth list uses singular '1 credential' and plural '2 credentials'", async () => {
    const work = await fs.mkdtemp(path.join(os.tmpdir(), "oc-r18-auth-"))
    const home = path.join(work, "home")
    await fs.mkdir(path.join(home, "data"), { recursive: true })
    const runAuthList = async () => {
      const proc = Bun.spawn([process.execPath, "run", "--conditions=source", "src/index.ts", "auth", "list"], {
        cwd: path.resolve(import.meta.dir, ".."),
        env: { ...process.env, OPENCORVUS_HOME: home, OPENCORVUS_TEST_HOME: undefined, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" },
        stdout: "pipe",
        stderr: "pipe",
      })
      const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
      return { stdout, exitCode }
    }
    try {
      await Bun.write(
        path.join(home, "data", "auth.json"),
        JSON.stringify({
          "demo-one": { generation: "00000000-0000-4000-8000-000000000001", info: { type: "api", key: "k1" } },
        }),
      )
      const one = await runAuthList()
      expect(one.exitCode).toBe(0)
      expect(one.stdout).toMatch(/\b1 credential\b/)

      await Bun.write(
        path.join(home, "data", "auth.json"),
        JSON.stringify({
          "demo-one": { generation: "00000000-0000-4000-8000-000000000001", info: { type: "api", key: "k1" } },
          "demo-two": { generation: "00000000-0000-4000-8000-000000000002", info: { type: "api", key: "k2" } },
        }),
      )
      const two = await runAuthList()
      expect(two.exitCode).toBe(0)
      expect(two.stdout).toContain("2 credentials")
    } finally {
      await fs.rm(work, { recursive: true, force: true })
    }
  }, 30_000)

  test("BV-01, BV-02, BV-03: Mission Skill rejects invalid UTF-8 with issue, MCP rejects '=' in env keys, and squad catalog rejects invalid sessionID with 400", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        // BV-01: malformed UTF-8 in project mission skill emits invalid_mission_skill while valid skill loads
        const root = path.join(tmp.path, ".opencorvus", "mission-skills")
        await fs.mkdir(path.join(root, "bv-bad-utf8"), { recursive: true })
        await fs.mkdir(path.join(root, "bv-good"), { recursive: true })
        await fs.writeFile(
          path.join(root, "bv-bad-utf8", "SKILL.md"),
          Buffer.concat([Buffer.from("---\nname: bv-bad-utf8\ndescription: BV "), Buffer.from([0xff]), Buffer.from(" check\n---\nHello\n")]),
        )
        await fs.writeFile(
          path.join(root, "bv-good", "SKILL.md"),
          "---\nname: bv-good\ndescription: 中文技能\n---\nHello\n",
          "utf8",
        )
        const catalog = await MissionSkillCatalog.summaries({ refresh: true })
        expect(catalog.mission_skills.some((s) => s.name === "bv-good")).toBe(true)
        expect(catalog.issues.some((i) => i.kind === "invalid_mission_skill" && i.path.includes("bv-bad-utf8"))).toBe(true)

        // BV-02: local MCP environment key containing '=' is rejected by schema and HTTP route
        expect(
          McpConfigSchema.McpLocal.safeParse({
            type: "local",
            command: ["node", "server.js"],
            environment: { "BV_TEST=LABEL": "demo" },
          }).success,
        ).toBe(false)
        expect(
          McpConfigSchema.McpLocal.safeParse({
            type: "local",
            command: ["node", "server.js"],
            environment: { BV_TEST_LABEL: "demo" },
          }).success,
        ).toBe(true)

        const badMcpRes = await McpRoutes().request("/", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "envcheck",
            config: {
              type: "local",
              command: ["node", "server.js"],
              environment: { "BV_TEST=LABEL": "demo" },
              enabled: false,
            },
          }),
        })
        expect(badMcpRes.status).toBe(400)

        // BV-03: /expert-squad/catalog rejects non-canonical sessionID with 400
        const badCatalogRes = await ExpertSquadRoutes().request("/catalog?sessionID=wrong")
        expect(badCatalogRes.status).toBe(400)
      },
    })
  }, 30_000)

  test("BW-01: global conversation creation rejects unpaired surrogate requestID with 400 and admits valid U+FFFD requestID with 201", async () => {
    const routes = globalConversationRoutes()
    const badRes = await routes.request("/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"requestID":"str-\\ud800"}',
    })
    expect(badRes.status).toBe(400)

    const validRes = await routes.request("/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestID: `str-\ufffd-${Date.now()}` }),
    })
    expect(validRes.status).toBe(201)
    const created = (await validRes.json()) as { session?: { id?: string } }
    expect(created.session?.id?.startsWith("ses_")).toBe(true)
  }, 30_000)

  test("BW-02 & BW-06: idle harness SSE flushes opening headers immediately and strict replay/hydration queries reject mistyped cursors while accepting transport stream instance", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "root", title: "BW SSE Test" })

        // BW-02: idle following harness stream flushes initial SSE comment immediately
        const abort = new AbortController()
        const streamRes = await SessionEventRoutes().request(
          `/${session.id}/harness/stream?follow=true&${STREAM_INSTANCE_QUERY_KEY}=11111111-2222-4333-8444-555555555555`,
          { headers: { accept: "text/event-stream" }, signal: abort.signal },
        )
        expect(streamRes.status).toBe(200)
        const reader = streamRes.body!.getReader()
        const firstChunk = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("idle harness stream did not flush")), 3000)),
        ])
        abort.abort()
        await reader.cancel().catch(() => {})
        expect(new TextDecoder().decode(firstChunk.value)).toContain(": connected")

        // BW-06: mistyped cursors return 400 unrecognized_keys across stream and conversation routes
        const wrongHarnessCursor = await SessionEventRoutes().request(`/${session.id}/harness/stream?after=1&follow=false`, {
          headers: { accept: "text/event-stream" },
        })
        expect(wrongHarnessCursor.status).toBe(400)

        const wrongSessionEventsKey = await SessionEventRoutes().request(`/${session.id}/events?foo=bar`, {
          headers: { accept: "text/event-stream" },
        })
        expect(wrongSessionEventsKey.status).toBe(400)

        const wrongTaskCursor = await TaskEventStreamRoutes().request("/task/tsk_g00Vf33Cq400VNaxwvuU/events?afterSeq=1", {
          headers: { accept: "text/event-stream" },
        })
        expect(wrongTaskCursor.status).toBe(400)

        const wrongTailLimit = await SessionConversationRoutes().request(`/${session.id}/conversation?tailLimit=1`)
        expect(wrongTailLimit.status).toBe(400)
      },
    })
  }, 30_000)

  test("BW-03, BW-05, BW-08: global user memory paginates and searches beyond 100 notes, aligns note length/blank schema, and permission reply rejects blank actorID", async () => {
    // BW-05: PermissionAuthority.Reply & HarnessCommandSchema reject whitespace-only actorID and normalize valid actorID
    expect(
      PermissionAuthority.Reply.safeParse({
        requestID: "per_test123",
        decision: "deny",
        actorID: "   ",
      }).success,
    ).toBe(false)
    const parsedReply = PermissionAuthority.Reply.parse({
      requestID: "per_test123",
      decision: "deny",
      actorID: "  operator-a  ",
    })
    expect(parsedReply.actorID).toBe("operator-a")
    expect(
      HarnessOpSchema.safeParse({
        type: "permission_reply",
        requestID: "per_test123",
        decision: "deny",
        actorID: "   ",
      }).success,
    ).toBe(false)

    // BW-08: padded >4000-char note and blank note are rejected with 400
    const memRoutes = GlobalMemoryRoutes()
    const blankNote = await memRoutes.request("/user-memory/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "   " }),
    })
    expect(blankNote.status).toBe(400)

    const overPaddedNote = await memRoutes.request("/user-memory/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "+" + " ".repeat(4000) }),
    })
    expect(overPaddedNote.status).toBe(400)

    // BW-03: seed 103 notes, paginate across all of them via cursor, and search for the oldest note directly
    const createdIDs: string[] = []
    try {
      const oldest = GlobalUserMemory.addNote({ content: "R18-OLDEST-PREF-MARKER 雪🌐" })
      createdIDs.push(oldest.id)
      for (let i = 0; i < 102; i++) {
        createdIDs.push(GlobalUserMemory.addNote({ content: `R18 pagination entry ${i}` }).id)
      }

      const seen = new Set<string>()
      let cursor: { timeCreated: number; noteID: string } | null = null
      let pages = 0
      do {
        const qs = new URLSearchParams({ limit: "50" })
        if (cursor) {
          qs.set("cursorTimeCreated", String(cursor.timeCreated))
          qs.set("cursorNoteID", cursor.noteID)
        }
        const pageRes = await memRoutes.request(`/user-memory?${qs.toString()}`)
        if (pageRes.status !== 200) {
          throw new Error(`GET /user-memory?${qs.toString()} failed (${pageRes.status}): ${await pageRes.text()}`)
        }
        expect(pageRes.status).toBe(200)
        const body = (await pageRes.json()) as {
          notes: Array<{ id: string }>
          notesTotal: number
          notesNextCursor: { timeCreated: number; noteID: string } | null
        }
        expect(body.notesTotal).toBeGreaterThanOrEqual(103)
        for (const n of body.notes) seen.add(n.id)
        cursor = body.notesNextCursor
        pages++
      } while (cursor && pages < 10)

      expect(seen.has(oldest.id)).toBe(true)

      const searchRes = await memRoutes.request("/user-memory?search=R18-OLDEST-PREF-MARKER")
      expect(searchRes.status).toBe(200)
      const searchBody = (await searchRes.json()) as { notes: Array<{ id: string }>; notesTotal: number }
      expect(searchBody.notesTotal).toBe(1)
      expect(searchBody.notes[0]?.id).toBe(oldest.id)
    } finally {
      for (const id of createdIDs) {
        GlobalUserMemory.removeNote(id)
      }
    }
  }, 30_000)
})
