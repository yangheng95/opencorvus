import { afterAll, afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import sharp from "sharp"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { validateVegaPublication } from "@/interactive-artifact/vega-publication"
import { missionBoardProjection } from "@/mission/board"
import { createMissionDraft } from "@/mission/session"
import { Instance } from "@/project/instance"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Vcs } from "@/project/vcs"
import { ModelsDev } from "@/provider/models"
import { ProviderOAuthFlowStore } from "@/provider/oauth-flow-store"
import { Provider } from "@/provider/provider"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { windowsShellInteropEnv } from "@/shell/environment"
import { WINDOWS_POSIX_UTF8 } from "@/shell/persistent-worker"
import { SkillManager } from "@/skill/manager"
import { SkillMount } from "@/skill/mounts"
import { AttachmentStore } from "@/storage/attachment-store"
import { TerminalProfile } from "@/system-terminal/profile"
import { hostGit } from "@/util/git"
import { Worktree } from "@/worktree"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const authFile = path.join(Global.Path.data, "auth.json")
const oauthFlowsFile = path.join(Global.Path.data, "provider-oauth-flows.json")

async function runGit(directory: string, args: string[]) {
  const result = await hostGit(args, { cwd: directory })
  expect(result.exitCode).toBe(0)
  return result.stdout.toString("utf8")
}

afterEach(async () => {
  await Instance.disposeAll()
  await Config.state.resetAll()
  await Provider.resetAll()
  await fs.rm(authFile, { force: true }).catch(() => undefined)
  await fs.rm(oauthFlowsFile, { force: true }).catch(() => undefined)
  await resetMemoryDatabase()
})

afterAll(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Real-Machine QA Phase 1 positive contract regressions", () => {
  test("R2-01: public worktree removal blocks dirty worktrees with 409 digest and removes only on exact confirmation", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const created = await Worktree.create({ name: `dirty-guard-${crypto.randomUUID().slice(0, 8)}` })
        const untrackedFile = path.join(created.directory, "uncommitted-notes.txt")
        await fs.writeFile(untrackedFile, "precious unsaved user work\n", "utf8")

        const blockedRes = await Server.App().request("/project/worktree/remove", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-directory": project.path,
          },
          body: JSON.stringify({ directory: created.directory, occurrenceID: created.occurrenceID }),
        })
        expect(blockedRes.status).toBe(409)
        const blockedBody = (await blockedRes.json()) as {
          name: string
          data: { dirtyDigest: string; dirtyPaths: string[]; truncated: boolean }
        }
        expect(blockedBody.name).toBe("WorktreeDirtyError")
        expect(blockedBody.data.dirtyPaths).toContain("uncommitted-notes.txt")
        expect(blockedBody.data.dirtyDigest).toMatch(/^[a-f0-9]{64}$/)
        expect(await fs.readFile(untrackedFile, "utf8")).toBe("precious unsaved user work\n")

        const wrongDigestRes = await Server.App().request("/experimental/worktree", {
          method: "DELETE",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-directory": project.path,
          },
          body: JSON.stringify({
            directory: created.directory,
            occurrenceID: created.occurrenceID,
            forceDirtyDigest: "0".repeat(64),
          }),
        })
        expect(wrongDigestRes.status).toBe(409)
        expect(await fs.readFile(untrackedFile, "utf8")).toBe("precious unsaved user work\n")

        const confirmedRes = await Server.App().request("/experimental/worktree", {
          method: "DELETE",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-directory": project.path,
          },
          body: JSON.stringify({
            directory: created.directory,
            occurrenceID: created.occurrenceID,
            forceDirtyDigest: blockedBody.data.dirtyDigest,
          }),
        })
        expect(confirmedRes.status).toBe(200)
        expect(await confirmedRes.json()).toEqual({ ok: true, status: "removed" })
      },
    })
  }, 60_000)

  test("F-01: opening a clean Git repository keeps working tree clean and stores Git metadata under .git/info", async () => {
    await using project = await memoryProject()
    const beforeStatus = (await runGit(project.path, ["status", "--porcelain"])).trim()
    expect(beforeStatus).toBe("")

    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        const listed = await TerminalProfile.list()
        expect(listed.defaultProfileID.length).toBeGreaterThan(0)
        expect(listed.profiles.length).toBeGreaterThan(0)
      },
    })

    const afterStatus = (await runGit(project.path, ["status", "--porcelain"])).trim()
    expect(afterStatus).toBe("")
    const excludeText = await fs.readFile(path.join(project.path, ".git", "info", "exclude"), "utf8")
    const attributesText = await fs.readFile(path.join(project.path, ".git", "info", "attributes"), "utf8")
    expect(excludeText).toContain(".opencorvus/.r/")
    expect(attributesText).toContain("*.pdf binary")
    const attrCheck = await runGit(project.path, ["check-attr", "binary", "--", "report.pdf"])
    expect(attrCheck).toContain("report.pdf: binary: set")
  }, 60_000)

  test("F-03: public execution routes reject kind=root container sessions with 409 before side effects", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "root", title: "Root container contract" })
        const promptRes = await Server.App().request(`/session/${root.id}/message`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-directory": project.path,
          },
          body: JSON.stringify({
            messageID: Identifier.ascending("message"),
            parts: [{ type: "text", text: "Attempt write on root container" }],
          }),
        })
        expect(promptRes.status).toBe(409)
        expect(await promptRes.json()).toMatchObject({
          name: "RootSessionExecutionAuthorityError",
          data: { operation: "session.prompt", sessionID: root.id },
        })

        const shellRes = await Server.App().request(`/session/${root.id}/shell`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-directory": project.path,
          },
          body: JSON.stringify({
            messageID: Identifier.ascending("message"),
            agent: "coding",
            command: "echo should-not-run",
          }),
        })
        expect(shellRes.status).toBe(409)
        expect(await shellRes.json()).toMatchObject({
          name: "RootSessionExecutionAuthorityError",
          data: { operation: "session.shell", sessionID: root.id },
        })
      },
    })
  }, 60_000)

  test("F-04: Windows Git Bash interop env preserves cmd.exe /d /c flags and nested PowerShell UTF-8 output", async () => {
    if (process.platform !== "win32") return
    const bash = "C:\\Program Files\\Git\\bin\\bash.exe"
    expect(windowsShellInteropEnv(bash, {})).toEqual({
      MSYS_NO_PATHCONV: "1",
      MSYS2_ARG_CONV_EXCL: "*",
    })
    expect(windowsShellInteropEnv(bash, { msys_no_pathconv: "0" })).toEqual({
      MSYS2_ARG_CONV_EXCL: "*",
    })
    expect(windowsShellInteropEnv("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", {})).toEqual({})

    const exists = await fs.stat(bash).then(() => true, () => false)
    if (!exists) return
    const cmdProc = Bun.spawn([bash, "-c", `${WINDOWS_POSIX_UTF8}\ncmd.exe /d /c "echo MSG-7 & exit /b 7"`], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, ...windowsShellInteropEnv(bash, {}) },
    })
    const cmdOut = await new Response(cmdProc.stdout).text()
    expect(await cmdProc.exited).toBe(7)
    expect(cmdOut).toContain("MSG-7")

    const psProc = Bun.spawn(
      [bash, "-c", `${WINDOWS_POSIX_UTF8}\npowershell.exe -NoProfile -Command "Write-Output '你好 世界'"`],
      {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, ...windowsShellInteropEnv(bash, {}) },
      },
    )
    const psOut = await new Response(psProc.stdout).text()
    expect(await psProc.exited).toBe(0)
    expect(psOut.trim()).toBe("你好 世界")
  }, 30_000)

  test("F-05: default chat model selection excludes image, video, audio, and embedding models across catalog", async () => {
    const model = (
      id: string,
      overrides: Partial<{
        textOut: boolean
        imageOut: boolean
        videoOut: boolean
        audioOut: boolean
        toolcall: boolean
      }> = {},
    ) => ({
      id,
      status: "active" as const,
      capabilities: {
        temperature: true,
        reasoning: false,
        attachment: false,
        toolcall: overrides.toolcall ?? true,
        input: { text: true, audio: false, image: false, video: false, pdf: false },
        output: {
          text: overrides.textOut ?? true,
          audio: overrides.audioOut ?? false,
          image: overrides.imageOut ?? false,
          video: overrides.videoOut ?? false,
          pdf: false,
        },
        interleaved: false,
      },
    })

    expect(
      Provider.selectDefaultChatModel([
        model("gemini-3-pro-image-preview", { imageOut: true }),
        model("gemini-3-pro"),
      ])?.id,
    ).toBe("gemini-3-pro")
    expect(
      Provider.selectDefaultChatModel([
        model("grok-imagine-video-1.5-lite", { videoOut: true }),
        model("grok-4"),
      ])?.id,
    ).toBe("grok-4")
    expect(
      Provider.selectDefaultChatModel([
        model("whisper-large-v3-turbo", { textOut: true, toolcall: false }),
        model("llama-3.3-70b-versatile"),
      ])?.id,
    ).toBe("llama-3.3-70b-versatile")
    expect(Provider.selectDefaultChatModel([model("nomic-embed-text", { textOut: false })])).toBeUndefined()

    const catalog = await ModelsDev.get()
    for (const [providerID, provider] of Object.entries(catalog)) {
      const models = Object.values(provider.models).map((entry) => ({
        id: entry.id,
        status: entry.status ?? ("active" as const),
        capabilities: {
          temperature: entry.temperature ?? true,
          reasoning: entry.reasoning ?? false,
          attachment: entry.attachment ?? false,
          toolcall: entry.tool_call ?? false,
          input: {
            text: entry.modalities?.input.includes("text") ?? true,
            audio: entry.modalities?.input.includes("audio") ?? false,
            image: entry.modalities?.input.includes("image") ?? false,
            video: entry.modalities?.input.includes("video") ?? false,
            pdf: entry.modalities?.input.includes("pdf") ?? false,
          },
          output: {
            text: entry.modalities?.output.includes("text") ?? true,
            audio: entry.modalities?.output.includes("audio") ?? false,
            image: entry.modalities?.output.includes("image") ?? false,
            video: entry.modalities?.output.includes("video") ?? false,
            pdf: entry.modalities?.output.includes("pdf") ?? false,
          },
          interleaved: false,
        },
      }))
      const picked = Provider.selectDefaultChatModel(models)
      if (!picked) continue
      expect({ providerID, id: picked.id, textOut: picked.capabilities.output.text }).toEqual({
        providerID,
        id: picked.id,
        textOut: true,
      })
      expect(picked.capabilities.output.image).toBe(false)
      expect(picked.capabilities.output.video).toBe(false)
    }
  }, 30_000)

  test("F-06: overlay-server exposes db doctor/repair and rejects unknown command --help with non-zero exit", async () => {
    const entry = path.resolve(import.meta.dir, "../src/overlay-server.ts")
    const runOverlayCli = async (args: string[]) => {
      const proc = Bun.spawn([process.execPath, "run", entry, ...args], {
        cwd: path.resolve(import.meta.dir, ".."),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      })
      const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ])
      return { exitCode, stdout, stderr }
    }

    const rootHelp = await runOverlayCli(["--help"])
    expect(rootHelp.exitCode).toBe(0)
    expect(rootHelp.stdout).toContain("db")
    expect(rootHelp.stdout).toContain("serve")
    expect(rootHelp.stdout).toContain("mcp")

    const dbHelp = await runOverlayCli(["db", "doctor", "--help"])
    expect(dbHelp.exitCode).toBe(0)
    expect(dbHelp.stdout).toContain("--json")

    const unknownHelp = await runOverlayCli(["definitely-unknown-subcommand", "--help"])
    expect(unknownHelp.exitCode).toBe(1)
    expect(unknownHelp.stderr).toContain("Unknown command: definitely-unknown-subcommand")
  }, 30_000)

  test("F-07: one schema-invalid provider entry is isolated without cascading 503 onto local modules", async () => {
    await using project = await memoryProject()
    await fs.mkdir(path.dirname(authFile), { recursive: true })
    await fs.writeFile(
      authFile,
      JSON.stringify(
        {
          deepseek: {
            generation: crypto.randomUUID(),
            info: { type: "api", key: "sk-valid-test-key" },
          },
          openai: {
            generation: crypto.randomUUID(),
            info: { type: "oauth", access: "tok-missing-refresh", expires: Date.now() + 60_000 },
          },
        },
        null,
        2,
      ),
      { encoding: "utf8", mode: 0o600 },
    )
    await Config.state.resetAll()
    await Provider.resetAll()

    const snapshot = await Auth.snapshotWithIssues()
    expect(snapshot.credentials.deepseek).toEqual({ type: "api", key: "sk-valid-test-key" })
    expect(snapshot.issues).toEqual([
      expect.objectContaining({ providerID: "openai", reason: "invalid_credential" }),
    ])

    const memoryRes = await Server.App().request("/panel/knowledge/memory", {
      headers: { "x-opencorvus-directory": project.path },
    })
    expect(memoryRes.status).toBe(200)

    const providerRes = await Server.App().request("/provider", {
      headers: { "x-opencorvus-directory": project.path },
    })
    expect(providerRes.status).toBe(200)
    const providerBody = (await providerRes.json()) as {
      connected: string[]
      issues: Array<{ phase: string; providerID?: string }>
    }
    expect(providerBody.connected).toContain("deepseek")
    expect(providerBody.issues).toContainEqual(
      expect.objectContaining({ phase: "auth.read", providerID: "openai" }),
    )
  }, 60_000)

  test("F-13: aborting Vcs.status settles cleanly without touching a closed instance cache lease", async () => {
    await using project = await memoryProject()
    const controller = new AbortController()
    controller.abort(new DOMException("Client cancelled VCS status", "AbortError"))
    const outcome = await Instance.provide({
      directory: project.path,
      fn: () => Vcs.info({ abort: controller.signal }).catch((error) => error),
    })
    expect(outcome).toBeInstanceOf(DOMException)
    expect((outcome as DOMException).name).toBe("AbortError")
  }, 30_000)

  test("F-15: openRefresh does not rewrite provider-oauth-flows.json when exchange_uncertain is unchanged", async () => {
    const providerID = "openai"
    const inputsDigest = "a".repeat(64)
    const generation = crypto.randomUUID()
    const opened = await ProviderOAuthFlowStore.openRefresh({
      providerID,
      inputsDigest,
      expectedCredentialGeneration: generation,
      ownerID: "owner-1",
      now: 1_000,
    })
    await ProviderOAuthFlowStore.uncertainExchange({
      id: opened.id,
      ownerID: "owner-1",
      error: "timeout",
      now: 2_000,
    })
    const beforeStat = await fs.stat(oauthFlowsFile, { bigint: true })
    await Bun.sleep(20)

    const err = await ProviderOAuthFlowStore.openRefresh({
      providerID,
      inputsDigest,
      expectedCredentialGeneration: generation,
      ownerID: "owner-2",
      now: 3_000,
    }).catch((cause) => cause)
    expect(ProviderOAuthFlowStore.ExchangeUncertainError.isInstance(err)).toBe(true)
    const afterStat = await fs.stat(oauthFlowsFile, { bigint: true })
    expect(afterStat.mtimeNs).toBe(beforeStat.mtimeNs)
  }, 30_000)

  test("R2-04/R2-05/R2-16/R2-18: skill policy deny enforces on mounts, project-import remove deletes & prunes mounts, malformed YAML returns 400", async () => {
    await using project = await memoryProject()
    const skillName = "qa-phase1-helper"
    const validSkill = `---\nname: ${skillName}\ndescription: QA Phase 1 skill contract\n---\n\n# Helper\nSecret token Q1\n`

    const badYamlRes = await Server.App().request("/skill/import-file", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-opencorvus-directory": project.path,
      },
      body: JSON.stringify({
        filename: "SKILL.md",
        content: "---\nname: [broken\n---\nbody\n",
      }),
    })
    expect(badYamlRes.status).toBe(400)

    const importRes = await Server.App().request("/skill/import-file", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-opencorvus-directory": project.path,
      },
      body: JSON.stringify({
        filename: "SKILL.md",
        content: validSkill,
        policy: "allow",
      }),
    })
    expect(importRes.status).toBe(200)
    const imported = (await importRes.json()) as { name: string; source: string; kind: "path" }
    expect(imported.name).toBe(skillName)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const ref = `default/skill/${skillName}`
        await SkillMount.setOverride({
          scope: "project",
          expertSquadID: "dynamic",
          agentID: "orchestrator",
          defaultSkillRef: ref,
          override: true,
        })
        await SkillManager.setPolicy({ name: skillName, action: "deny" })
        const deniedMatrix = await SkillMount.matrix({ expertSquadID: "dynamic", refresh: true })
        const relation = deniedMatrix.matrix
          .find((row) => row.agent_id === "orchestrator")
          ?.grants.find((grant) => grant.ref === ref)
        expect(relation).toMatchObject({
          effective: true,
          enabled: false,
          reason: "permission_denied",
        })

        expect(await SkillManager.remove({ source: imported.source, kind: "path" })).toBe(true)
        expect(await fs.stat(imported.source).then(() => true, () => false)).toBe(false)
        expect(await SkillManager.remove({ source: imported.source, kind: "path" })).toBe(false)

        const afterMatrix = await SkillMount.matrix({ expertSquadID: "dynamic", refresh: true })
        expect(
          afterMatrix.matrix.find((row) => row.agent_id === "orchestrator")?.grants.some((grant) => grant.ref === ref),
        ).toBe(false)
      },
    })
  }, 60_000)

  test("R2-06/R2-20: cross-project attachment read returns 403 and 0-byte or corrupt PNG upload returns 422", async () => {
    await using projectA = await memoryProject("att-project-a")
    await using projectB = await memoryProject("att-project-b")
    const validPng = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#2244aa" } })
      .png()
      .toBuffer()

    const emptyPngRes = await Server.App().request("/attachment?filename=empty.png", {
      method: "POST",
      headers: {
        "content-type": "image/png",
        "x-opencorvus-directory": projectA.path,
      },
      body: new Uint8Array(0),
    })
    expect(emptyPngRes.status).toBe(422)
    expect(await emptyPngRes.json()).toMatchObject({ name: "AttachmentInvalidImageError" })

    const fakePngRes = await Server.App().request("/attachment?filename=fake.png", {
      method: "POST",
      headers: {
        "content-type": "image/png",
        "x-opencorvus-directory": projectA.path,
      },
      body: Buffer.from("not-valid-png-bytes"),
    })
    expect(fakePngRes.status).toBe(422)
    expect(await fakePngRes.json()).toMatchObject({ name: "AttachmentInvalidImageError" })

    const uploadRes = await Server.App().request("/attachment?filename=valid.png", {
      method: "POST",
      headers: {
        "content-type": "image/png",
        "x-opencorvus-directory": projectA.path,
      },
      body: validPng,
    })
    expect(uploadRes.status).toBe(200)
    const ref = (await uploadRes.json()) as AttachmentStore.Reference

    const crossProjectRead = await Server.App().request(ref.url, {
      headers: { "x-opencorvus-directory": projectB.path },
    })
    expect(crossProjectRead.status).toBe(403)
    expect(await crossProjectRead.json()).toMatchObject({ name: "AttachmentProjectBoundaryError" })

    const crossProjectRef = await Server.App().request(`${ref.url}/reference`, {
      headers: { "x-opencorvus-directory": projectB.path },
    })
    expect(crossProjectRef.status).toBe(403)

    const sameProjectRead = await Server.App().request(ref.url, {
      headers: { "x-opencorvus-directory": projectA.path },
    })
    expect(sameProjectRead.status).toBe(200)
    expect(Buffer.from(await sameProjectRead.arrayBuffer())).toEqual(validPng)
  }, 60_000)

  test("R2-11: Mission with pending blocking interactions projects to attention lane ahead of completed", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const draft = await createMissionDraft({
          title: "Board attention priority",
          request: "Verify attention lane priority",
          productPillar: "code",
          requestID: `req-${crypto.randomUUID()}`,
          resolveExpertSquadIDs: async () => ["dynamic"],
        })
        const projected = missionBoardProjection(draft, {
          hasFailedTurn: false,
          interruptible: false,
          pendingInteractions: 1,
          taskActivityStates: [],
        })
        expect(projected.lane).toBe("attention")
        expect(projected.pendingInteractions).toBe(1)
      },
    })
  }, 30_000)

  test("R2-21 / R7-05: Vega-Lite publication rejects malformed or mismatched $schema and canonicalizes v6 schema URLs", () => {
    expect(() =>
      validateVegaPublication({
        schemaVersion: "1",
        title: "Schema validation",
        renderer: "chart@1",
        data: [{ category: "A", value: 10 }],
        spec: {
          $schema: "https://vega.github.io/schema/vega-lite/v6",
          mark: "bar",
          encoding: {
            x: { field: "category", type: "nominal" },
            y: { field: "value", type: "quantitative" },
          },
        },
      }),
    ).toThrow(/\.json/)

    expect(
      validateVegaPublication({
        schemaVersion: "1",
        title: "Schema validation",
        renderer: "chart@1",
        data: [{ category: "A", value: 10 }],
        spec: {
          $schema: "https://vega.github.io/schema/vega-lite/v6.json",
          mark: "bar",
          encoding: {
            x: { field: "category", type: "nominal" },
            y: { field: "value", type: "quantitative" },
          },
        },
      }),
    ).toMatchObject({
      spec: {
        $schema: "https://vega.github.io/schema/vega-lite/v6.json",
      },
    })
  })
})
