import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Hono } from "hono"
import { PackageUpdateClient } from "@/package-update/client"
import { Instance } from "@/project/instance"
import { serverErrorResponse } from "@/server/error-handler"
import { SkillRoutes } from "@/server/routes/skill"
import { memoryProject } from "./fixture/memory"

const app = new Hono().route("/skill", SkillRoutes()).onError(serverErrorResponse)
let project: Awaited<ReturnType<typeof memoryProject>>

beforeAll(async () => {
  project = await memoryProject()
})

afterAll(async () => {
  await project[Symbol.asyncDispose]()
})

describe.serial("PackageUpdateClient and POST /skill/update error contracts (R5-03)", () => {
  test("PackageUpdateClient.fetchArchive throws NotConfiguredError when package_updates.server_url is unset", async () => {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const error = await PackageUpdateClient.fetchArchive({
          kind: "skill",
          identity: "r5-unconfigured",
        }).catch((err: unknown) => err)
        expect(error).toBeInstanceOf(PackageUpdateClient.NotConfiguredError)
        if (error instanceof PackageUpdateClient.NotConfiguredError) {
          expect(error.toObject()).toEqual({
            name: "PackageUpdateServerNotConfiguredError",
            data: {
              message:
                "Package update server is not configured. Set package_updates.server_url in OpenCorvus configuration.",
            },
          })
        }
      },
    })
  })

  test("POST /skill/update returns HTTP 400 PackageUpdateServerNotConfiguredError for writable local skills without server_url", async () => {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const skillName = `r5-update-check-${crypto.randomUUID().slice(0, 8)}`
        const skillDir = path.join(project.path, "local-skill-src")
        await mkdir(skillDir, { recursive: true })
        await writeFile(
          path.join(skillDir, "SKILL.md"),
          `---\nname: ${skillName}\ndescription: Writable local skill for server-update contract check.\n---\n\n# Local Skill\n`,
        )
        const installResponse = await app.request("/skill/install", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "path", value: skillDir, policy: "allow" }),
        })
        expect(installResponse.status).toBe(200)

        const updateResponse = await app.request("/skill/update", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: skillName, source: "server" }),
        })
        expect(updateResponse.status).toBe(400)
        expect(await updateResponse.json()).toEqual({
          name: "PackageUpdateServerNotConfiguredError",
          data: {
            message:
              "Package update server is not configured. Set package_updates.server_url in OpenCorvus configuration.",
          },
        })
      },
    })
  })
})
