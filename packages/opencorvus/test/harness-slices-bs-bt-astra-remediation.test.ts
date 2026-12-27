import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Hono } from "hono"
import { Command } from "@/command"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import {
  panelActionSchemaForAgent,
  panelActionSetForActor,
  panelCapabilities,
} from "@/panel/capability"
import { serverErrorResponse } from "@/server/error-handler"
import { Server } from "@/server/server"
import { GatewayRoutes } from "@/server/routes/gateway"
import { PanelRoutes } from "@/server/routes/panel"
import { Session } from "@/session"
import { SessionExecutionRoutes } from "@/server/routes/session/execution"
import {
  AUTOMATION_HAS_MORE_HEADER,
  AUTOMATION_NEXT_CURSOR_HEADER,
} from "@/server/routes/global-automations"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const tempDirs: string[] = []

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

function controlApp() {
  return new Hono()
    .onError(serverErrorResponse)
    .route("/gateway", GatewayRoutes())
    .route("/panel", PanelRoutes())
    .route("/session", SessionExecutionRoutes())
}

describe("Round 18 Slices BS & BT positive remediation contracts", () => {
  test("BS-01: panel_ui create_task requires productPillar in both discovery schema and runtime validation", async () => {
    const project = await memoryProject("r18-bs01")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = controlApp()
        const capsRes = await app.request("/panel/capabilities?surface=gateway")
        expect(capsRes.status).toBe(200)
        const capsBody = (await capsRes.json()) as {
          surface: string
          actions: Array<{
            action: string
            actors: string[]
            schema: { required?: string[] }
          }>
        }
        expect(capsBody.surface).toBe("gateway")
        const createTask = capsBody.actions.find((item) => item.action === "create_task")
        expect(createTask).toBeDefined()
        expect(createTask?.schema.required).toContain("productPillar")

        const gatewayMissingPillar = await app.request("/gateway/control/action", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "create_task",
            directory: project.path,
            title: "Missing Pillar Gateway",
            request: "Verify missing productPillar returns 400",
          }),
        })
        expect(gatewayMissingPillar.status).toBe(400)

        const directPanelParse = panelActionSchemaForAgent("panel_ui").safeParse({
          action: "create_task",
          directory: project.path,
          title: "Missing Pillar Panel",
          request: "Verify panel_ui schema requires productPillar",
        })
        expect(directPanelParse.success).toBe(false)
      },
    })
  })

  test("BS-02: broken project command override shadows builtin and surfaces 400 CommandInvalidDefinitionError until fixed or removed", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-bs02-"))
    tempDirs.push(dir)
    const commandsDir = path.join(dir, ".opencorvus", "commands")
    await fs.mkdir(commandsDir, { recursive: true })
    const reviewFile = path.join(commandsDir, "review.md")
    const validCustomFile = path.join(commandsDir, "custom-ok.md")
    await fs.writeFile(reviewFile, "---\ndescription: [unterminated\n---\nBroken override body\n", "utf8")
    await fs.writeFile(validCustomFile, "---\ndescription: Valid custom\n---\nCustom body $ARGUMENTS\n", "utf8")

    await Instance.provide({
      directory: dir,
      fn: async () => {
        const list = await Command.list()
        const validCustom = list.find((item) => item.name === "custom-ok")
        expect(validCustom?.source).toBe("command")
        expect(validCustom?.builtin).toBeUndefined()
        const initBuiltin = list.find((item) => item.name === Command.Default.INIT)
        expect(initBuiltin?.source).toBe("command")
        expect(initBuiltin?.builtin).toBe(true)

        let caught: unknown
        try {
          await Command.get(Command.Default.REVIEW)
        } catch (error) {
          caught = error
        }
        expect(Command.InvalidDefinitionError.isInstance(caught)).toBe(true)
        if (Command.InvalidDefinitionError.isInstance(caught)) {
          expect(caught.data.command).toBe(Command.Default.REVIEW)
          expect(caught.data.file).toBe(reviewFile)
          expect(caught.data.message.length).toBeGreaterThan(0)
        }

        const session = await Session.createNext({ kind: "assistant", directory: dir, title: "BS-02 Broken Command" })
        const app = controlApp()
        const execRes = await app.request(`/session/${session.id}/command`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            messageID: Identifier.ascending("message"),
            command: Command.Default.REVIEW,
            arguments: "",
          }),
        })
        expect(execRes.status).toBe(400)
        const execBody = (await execRes.json()) as {
          name: string
          data: { command: string; file: string; message: string }
        }
        expect(execBody.name).toBe("CommandInvalidDefinitionError")
        expect(execBody.data.command).toBe(Command.Default.REVIEW)
        expect(execBody.data.file).toBe(reviewFile)
      },
    })

    // Repairing the project command activates the custom override.
    await Instance.disposeAll()
    await fs.writeFile(reviewFile, "---\ndescription: Custom review override\n---\nCustom review template $ARGUMENTS\n", "utf8")
    await Instance.provide({
      directory: dir,
      fn: async () => {
        const fixed = await Command.get(Command.Default.REVIEW)
        expect(fixed?.source).toBe("command")
        expect(await fixed?.template).toBe("Custom review template $ARGUMENTS")
      },
    })

    // Removing the project override cleanly restores the built-in command.
    await Instance.disposeAll()
    await fs.rm(reviewFile)
    await Instance.provide({
      directory: dir,
      fn: async () => {
        const restored = await Command.get(Command.Default.REVIEW)
        expect(restored?.source).toBe("command")
        expect(restored?.builtin).toBe(true)
      },
    })
  })

  test("BS-03: panel capability catalog exposes authoritative actors aligned with runtime actor action sets", async () => {
    const project = await memoryProject("r18-bs03")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = controlApp()
        const res = await app.request("/panel/capabilities?surface=panel")
        expect(res.status).toBe(200)
        const body = (await res.json()) as {
          surface: string
          actions: Array<{ action: string; actors: string[] }>
        }
        expect(body.surface).toBe("panel")
        const byAction = new Map(body.actions.map((item) => [item.action, item.actors]))

        for (const missionOnly of [
          "read_task_artifact",
          "read_task_message",
          "read_task_dispatch_evidence",
          "complete_mission",
          "block_mission",
          "extend_task_acceptance",
          "resume_task",
        ]) {
          expect(byAction.get(missionOnly)).toEqual(["mission"])
          expect(panelActionSetForActor("mission").has(missionOnly)).toBe(true)
        }

        const sidebarRes = await app.request("/panel/capabilities?surface=right-sidebar")
        expect(sidebarRes.status).toBe(200)
        const sidebarBody = (await sidebarRes.json()) as {
          surface: string
          actions: Array<{ action: string; actors: string[] }>
        }
        const sidebarByAction = new Map(sidebarBody.actions.map((item) => [item.action, item.actors]))

        for (const sidebarOnly of ["wake_mission", "wake_work"]) {
          expect(sidebarByAction.get(sidebarOnly)).toEqual(["right_sidebar_conversation"])
          expect(panelActionSetForActor("right_sidebar_conversation").has(sidebarOnly)).toBe(true)
        }

        expect(byAction.get("create_task")).toEqual(["panel_ui", "control_agent", "mission"])
        expect(sidebarByAction.get("create_task")).toEqual([
          "panel_ui",
          "control_agent",
          "mission",
          "right_sidebar_conversation",
        ])
        expect(panelCapabilities("panel").actions.every((item) => item.actors.length > 0)).toBe(true)
      },
    })
  })

  test("BS-04: CORS exposes automation pagination headers on cross-origin requests", async () => {
    const app = Server.App()
    const res = await app.request("/global/automations", {
      method: "GET",
      headers: {
        origin: "http://localhost:5173",
      },
    })
    expect(res.status).toBe(200)
    const exposed = (res.headers.get("access-control-expose-headers") ?? "")
      .toLowerCase()
      .split(",")
      .map((item) => item.trim())
    expect(exposed).toContain(AUTOMATION_HAS_MORE_HEADER.toLowerCase())
    expect(exposed).toContain(AUTOMATION_NEXT_CURSOR_HEADER.toLowerCase())
  })

  test("BS-06: OpenAPI RSI rollback route documents exact active targetActivationID noop vs new revision semantics", async () => {
    const spec = (await Server.openapi()) as {
      paths?: Record<string, { post?: { description?: string } }>
    }
    const description = spec.paths?.["/gateway/rsi/rollback"]?.post?.description ?? ""
    expect(description).toContain("currently active activation ID")
    expect(description).toContain("noop")
    expect(description).toContain("no_changes")
    expect(description).toContain("factory")
    expect(description).toContain("new activation revision")
  })
})
