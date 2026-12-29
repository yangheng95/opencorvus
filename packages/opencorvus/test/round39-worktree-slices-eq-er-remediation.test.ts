import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import z from "zod"
import { ArtifactSpace } from "@/artifact-space"
import { BrowserRuntime } from "@/browser/runtime"
import { Bus } from "@/bus"
import { exportSession } from "@/cli/execution/export"
import { AcpCommand } from "@/cli/cmd/acp"
import { Config } from "@/config/config"
import { File } from "@/file"
import { Identifier } from "@/id/id"
import { publishInteractiveArtifact } from "@/interactive-artifact/persist"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Project } from "@/project/project"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Database, NotFoundError } from "@/storage/db"
import { TeamCollabInput, TeamCollabTool } from "@/tool/team-collab"
import { formatOfficeHtmlRenderFailure } from "@/work-artifact/office-html-render"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

async function runYargsHelp(command: typeof AcpCommand, lang: "en-US" | "zh-CN"): Promise<string> {
  const prev = process.env.OPENCORVUS_LANG
  process.env.OPENCORVUS_LANG = lang
  try {
    const { default: yargs } = await import("yargs")
    const builder = typeof command.builder === "function" ? command.builder : undefined
    const parser = yargs([])
      .scriptName("opencorvus")
      .wrap(120)
      .exitProcess(false)
    if (builder) await builder(parser)
    return await parser.getHelp()
  } finally {
    if (prev === undefined) delete process.env.OPENCORVUS_LANG
    else process.env.OPENCORVUS_LANG = prev
  }
}

function req(url: string, init?: RequestInit) {
  return runOutsideInstanceContext(() => Server.App().request(url, init))
}

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 39 Wave 197 — Slices EQ & ER remediation contracts", () => {
  test("EQ-01: CLI JSON export and Session.importSnapshot preserve Artifact Space pin state and reject unowned pins", async () => {
    await using project = await memoryProject("r39-eq01")
    let exportedJson = ""
    let entryID = ""
    let expectedPinnedAt = 0
    let sessionID = ""

    await Instance.provide({
      directory: project.path,
      persistRegistration: true,
      fn: async () => {
        const session = await Session.create({ title: "EQ-01 Pinned Artifact Session", kind: "assistant" })
        sessionID = session.id
        const userMessageID = Identifier.ascending("message")
        const messageID = Identifier.ascending("message")
        const now = Date.now()
        await Session.updateMessage({
          id: userMessageID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "build",
          model: { providerID: "local", modelID: "stream" },
          time: { created: now },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: userMessageID,
          type: "text",
          text: "Create summary artifact",
        })
        await Session.updateMessage({
          id: messageID,
          sessionID: session.id,
          role: "assistant",
          author: "build",
          parentID: userMessageID,
          modelID: "stream",
          providerID: "local",
          mode: "build",
          agent: "build",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 1 },
        })
        const artifact = await publishInteractiveArtifact({
          sessionID: session.id,
          messageID,
          payload: {
            schemaVersion: "1",
            renderer: "document@1",
            title: "EQ-01 Summary",
            markdown: "# Summary\n\nPinned artifact.",
          },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID,
          type: "interactive-artifact",
          artifactID: artifact.id,
        })
        await Session.updateMessage({
          id: messageID,
          sessionID: session.id,
          role: "assistant",
          author: "build",
          parentID: userMessageID,
          modelID: "stream",
          providerID: "local",
          mode: "build",
          agent: "build",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 1, completed: now + 2 },
        })
        entryID = `ia:${session.id}:${artifact.id}`
        const pinned = ArtifactSpace.setPin({
          projectID: Instance.project.id,
          directory: project.path,
          entryID,
          pinned: true,
        })
        expect(pinned.pinned).toBe(true)
        expect(typeof pinned.pinnedAt).toBe("number")
        expectedPinnedAt = pinned.pinnedAt!

        const { createOpenCorvusClient } = await import("@opencorvus-ai/sdk")
        const { inProcessRunClientOptions } = await import("@/cli/cmd/run-client")
        const inProcessFetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
          runOutsideInstanceContext(() => Server.App().fetch(new Request(input, init)))) as typeof globalThis.fetch
        const sdk = createOpenCorvusClient(inProcessRunClientOptions(project.path, inProcessFetch))
        const localTarget = {
          directory: project.path,
          remote: false,
          sdk,
          at: () => localTarget,
        }
        const remoteTarget = {
          directory: project.path,
          remote: true,
          sdk,
          at: () => remoteTarget,
        }
        exportedJson = await exportSession(localTarget, session.id, "json")
        const remoteExportedJson = await exportSession(remoteTarget, session.id, "json")
        expect(JSON.parse(remoteExportedJson).artifactPins).toEqual([{ entryID, pinnedAt: expectedPinnedAt }])
      },
    })

    const parsed = JSON.parse(exportedJson) as {
      artifactPins?: Array<{ entryID: string; pinnedAt: number }>
    }
    expect(parsed.artifactPins).toEqual([{ entryID, pinnedAt: expectedPinnedAt }])

    // Reset DB to simulate fresh target OPENCORVUS_HOME and import snapshot
    await Instance.disposeAll()
    await resetMemoryDatabase()

    await Instance.provide({
      directory: project.path,
      persistRegistration: true,
      fn: async () => {
        await Session.importSnapshot(parsed as Parameters<typeof Session.importSnapshot>[0])
        const spaceItem = ArtifactSpace.get(entryID, { projectID: Instance.project.id })
        expect(spaceItem.pinned).toBe(true)
        expect(spaceItem.pinnedAt).toBe(expectedPinnedAt)

        const pinnedPage = ArtifactSpace.list({
          projectID: Instance.project.id,
          pinnedOnly: true,
        })
        expect(pinnedPage.items.map((item) => item.id)).toEqual([entryID])

        // Reject unowned pin entry cleanly with NotFoundError
        await expect(
          Session.importSnapshot({
            ...(parsed as Parameters<typeof Session.importSnapshot>[0]),
            artifactPins: [{ entryID: `ia:${sessionID}:art_missing_owner`, pinnedAt: expectedPinnedAt }],
          }),
        ).rejects.toThrow(NotFoundError)
      },
    })
  }, 60_000)

  test("EQ-02: team_collab schema is a single discriminated union enforcing per-action required fields", async () => {
    const initialized = await TeamCollabTool.init()
    expect(initialized.parameters).toBe(TeamCollabInput)
    const jsonSchema = z.toJSONSchema(TeamCollabInput) as {
      anyOf?: Array<{ properties?: Record<string, unknown>; required?: string[] }>
      oneOf?: Array<{ properties?: Record<string, unknown>; required?: string[] }>
    }
    const variants = jsonSchema.oneOf ?? jsonSchema.anyOf ?? []
    expect(variants.length).toBe(6)

    const byAction = new Map<string, string[]>()
    for (const variant of variants) {
      const actionProp = variant.properties?.action as { const?: string } | undefined
      if (actionProp?.const) byAction.set(actionProp.const, variant.required ?? [])
    }
    expect(byAction.get("send_message")).toEqual(expect.arrayContaining(["action", "to", "subject", "body"]))
    expect(byAction.get("create_item")).toEqual(expect.arrayContaining(["action", "items"]))
    expect(byAction.get("claim_item")).toEqual(expect.arrayContaining(["action", "item_id"]))
    expect(byAction.get("update_item")).toEqual(expect.arrayContaining(["action", "item_id", "status"]))

    // Schema rejects all three EQ-02 incomplete invocations before execution
    expect(
      TeamCollabInput.safeParse({ action: "send_message", to: "all", body: "Missing subject" }).success,
    ).toBe(false)
    expect(TeamCollabInput.safeParse({ action: "create_item" }).success).toBe(false)
    expect(TeamCollabInput.safeParse({ action: "update_item", item_id: "item-1" }).success).toBe(false)
    expect(
      TeamCollabInput.safeParse({ action: "send_message", to: "member", subject: "Hi", body: "Missing target" }).success,
    ).toBe(false)

    // Complete invocations parse cleanly
    expect(
      TeamCollabInput.safeParse({ action: "send_message", to: "all", subject: "Sum", body: "Verified" }).success,
    ).toBe(true)
    expect(
      TeamCollabInput.safeParse({
        action: "create_item",
        items: [{ title: "Deliver report" }],
      }).success,
    ).toBe(true)
    expect(
      TeamCollabInput.safeParse({ action: "update_item", item_id: "item-1", status: "completed" }).success,
    ).toBe(true)
  })

  test("EQ-03: shared browser launch classifier replaces redundant --user-data-dir advice with executable override guidance", () => {
    const rawChromeError = [
      "browserType.launch: Target page, context or browser has been closed",
      "Browser logs:",
      "<launching> C:/Program Files/Google/Chrome/Application/chrome.exe --remote-debugging-pipe --user-data-dir=C:/tmp/playwright_chromiumdev_profile-abc",
      "[err] DevTools remote debugging requires a non-default data directory. Specify this using --user-data-dir.",
    ].join("\n")

    const classified = BrowserRuntime.classifyBrowserLaunchFailure({
      executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
      rawDetail: rawChromeError,
      isolatedProfileSupplied: true,
    })
    expect(classified.message).toContain("C:/Program Files/Google/Chrome/Application/chrome.exe")
    expect(classified.message).toContain("dedicated profile directory")
    expect(classified.recoveryCommand).toContain("OPENCORVUS_BROWSER_EXECUTABLE")

    const formatted = formatOfficeHtmlRenderFailure({
      executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
      rawError: rawChromeError,
    })
    expect(formatted).toContain("Office HTML render failed:")
    expect(formatted).toContain("OPENCORVUS_BROWSER_EXECUTABLE")
    expect(formatted.length).toBeLessThan(450)
  })

  test("ER-01: file mutations honor route registration policy before mutating disk and isolate synchronous Bus throws", async () => {
    await using project = await memoryProject("r39-er01")
    await fs.writeFile(path.join(project.path, "test.txt"), "first version\n", "utf8")
    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }

    // 1. Existing-resource mutations (copy/move/delete) on unregistered project reject with 404 BEFORE touching disk
    const readInitial = await req("/file/content?path=test.txt", { headers })
    expect(readInitial.status).toBe(200)
    const statNode = (await readInitial.json()) as { revision: string; entryIdentity: string }

    const copyUnreg = await req("/file/item/copy", {
      method: "POST",
      headers,
      body: JSON.stringify({ path: "test.txt", newPath: "copy.txt" }),
    })
    expect(copyUnreg.status).toBe(404)
    expect((await copyUnreg.json()) as { name: string }).toMatchObject({ name: "NotFoundError" })
    expect(await fs.stat(path.join(project.path, "copy.txt")).catch(() => null)).toBeNull()

    const moveUnreg = await req("/file/item", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        path: "test.txt",
        newPath: "moved.txt",
        expectedEntryIdentity: statNode.entryIdentity,
        expectedEntryKind: "file",
      }),
    })
    expect(moveUnreg.status).toBe(404)
    expect(await fs.readFile(path.join(project.path, "test.txt"), "utf8")).toBe("first version\n")

    const delUnreg = await req(
      `/file/item?path=test.txt&expectedEntryIdentity=${encodeURIComponent(statNode.entryIdentity)}&expectedEntryKind=file`,
      { method: "DELETE", headers },
    )
    expect(delUnreg.status).toBe(404)
    expect(await fs.readFile(path.join(project.path, "test.txt"), "utf8")).toBe("first version\n")
    expect(Project.findByRegisteredDirectory(project.path)).toBeUndefined()

    // 2. Registration-eligible PATCH /file/content registers before mutating disk and returns 200 truthfully
    const readRes = await req("/file/content?path=test.txt", { headers })
    expect(readRes.status).toBe(200)
    const loaded = (await readRes.json()) as { revision: string; entryIdentity: string }

    const patchRes = await req("/file/content", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        path: "test.txt",
        content: "ER changed\n",
        expectedRevision: loaded.revision,
        expectedEntryIdentity: loaded.entryIdentity,
      }),
    })
    expect(patchRes.status).toBe(200)
    const saved = (await patchRes.json()) as { content: string; revision: string; entryIdentity: string }
    expect(saved.content).toBe("ER changed\n")
    expect(await fs.readFile(path.join(project.path, "test.txt"), "utf8")).toBe("ER changed\n")
    expect(Project.findByRegisteredDirectory(project.path)).toBeDefined()

    // 3. Now registered: copy, move, delete all succeed cleanly with HTTP 200
    const copyReg = await req("/file/item/copy", {
      method: "POST",
      headers,
      body: JSON.stringify({ path: "test.txt", newPath: "copy.txt" }),
    })
    expect(copyReg.status).toBe(200)
    const copied = (await copyReg.json()) as { node: { entryIdentity: string } }

    const moveReg = await req("/file/item", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        path: "copy.txt",
        newPath: "moved.txt",
        expectedEntryIdentity: copied.node.entryIdentity,
        expectedEntryKind: "file",
      }),
    })
    expect(moveReg.status).toBe(200)
    const moved = (await moveReg.json()) as { node: { entryIdentity: string } }

    const delReg = await req(
      `/file/item?path=moved.txt&expectedEntryIdentity=${encodeURIComponent(moved.node.entryIdentity)}&expectedEntryKind=file`,
      { method: "DELETE", headers },
    )
    expect(delReg.status).toBe(200)

    // 4. Synchronous throw from Bus.publishOwned after write never turns committed write into failure
    const originalPublishOwned = Bus.publishOwned
    try {
      ;(Bus as unknown as { publishOwned: typeof Bus.publishOwned }).publishOwned = () => {
        throw new Error("simulated synchronous bus throw")
      }
      const nextRes = await req("/file/content", {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          path: "test.txt",
          content: "ER safe post-commit\n",
          expectedRevision: saved.revision,
          expectedEntryIdentity: saved.entryIdentity,
        }),
      })
      expect(nextRes.status).toBe(200)
      expect(await fs.readFile(path.join(project.path, "test.txt"), "utf8")).toBe("ER safe post-commit\n")
    } finally {
      ;(Bus as unknown as { publishOwned: typeof Bus.publishOwned }).publishOwned = originalPublishOwned
    }
  }, 60_000)

  test("ER-02 & ER-03: first POST /skill/install on unregistered project succeeds and OpenAPI declares 400/409 config errors", async () => {
    await using project = await memoryProject("r39-er02")
    const skillDir = await fs.mkdtemp(path.join(os.tmpdir(), "r39-skill-"))
    try {
      await fs.writeFile(
        path.join(skillDir, "SKILL.md"),
        "---\nname: r39-er-receipt\ndescription: Round 39 install receipt test\n---\nHello ER.\n",
        "utf8",
      )
      const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
      const installRes = await req("/skill/install", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "path", value: skillDir, policy: "allow" }),
      })
      expect(installRes.status).toBe(200)
      expect(Project.findByRegisteredDirectory(project.path)).toBeDefined()

      const removeRes = await req("/skill/remove", {
        method: "POST",
        headers,
        body: JSON.stringify({ source: skillDir, kind: "path" }),
      })
      expect(removeRes.status).toBe(200)

      // OpenAPI contract verification for ER-03 across /skill/install, /skill/remove, /skill/policy
      const spec = (await Server.openapi()) as {
        paths: Record<string, { post?: { responses?: Record<string, unknown> } }>
      }
      for (const route of ["/skill/install", "/skill/remove", "/skill/policy"] as const) {
        const responses = spec.paths[route]?.post?.responses
        expect(responses).toBeDefined()
        const badReqText = JSON.stringify(responses?.["400"] ?? {})
        const conflictText = JSON.stringify(responses?.["409"] ?? {})
        expect(badReqText).toContain("ConfigCandidateValidationError")
        expect(conflictText).toContain("GlobalConfigCommittedReconcileError")
      }
    } finally {
      await Instance.disposeAll()
      await fs.rm(skillDir, { recursive: true, force: true })
    }
  }, 60_000)

  test("ER-04: acp --help localizes --cwd in zh-CN and en-US", async () => {
    const zhHelp = await runYargsHelp(AcpCommand, "zh-CN")
    expect(zhHelp).toContain("--cwd")
    expect(zhHelp).toContain("工作目录")

    const enHelp = await runYargsHelp(AcpCommand, "en-US")
    expect(enHelp).toContain("--cwd")
    expect(enHelp).toContain("working directory")
  })
})
