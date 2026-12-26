import { afterEach, describe, expect, test } from "bun:test"
import path from "node:path"
import os from "node:os"
import fs from "node:fs/promises"
import { execFileSync } from "node:child_process"
import { Auth } from "@/auth"
import { GlobalBus, type GlobalEvent } from "@/bus/global"
import { ChannelAttachment } from "@/channel/attachment"
import { ChannelSupervisor } from "@/channel/supervisor"
import { Config } from "@/config/config"
import { ConfigCandidateValidationError } from "@/config/candidate-error"
import { ConversationCapability } from "@/conversation/capability"
import { CreateTaskInput } from "@/engine/model-task"
import { ExpertSquadConfigurationStore } from "@/expert-squad/configuration"
import { ExpertSquadPackageLocations } from "@/expert-squad/locations"
import { validateDirectory as validateExpertSquadDirectory } from "@/expert-squad/manager/public"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { ExpertSquadRegistry } from "@/expert-squad/registry"
import { writeExpertSquadPackage } from "@opencorvus-ai/sdk/expert-squad-authoring"
import { Global } from "@/global"
import { ConfigureInput } from "@/mcp/config-mutation"
import { ConfigInvalidError as McpConfigInvalidError } from "@/mcp/contracts"
import { MCP } from "@/mcp"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Vcs } from "@/project/vcs"
import { publicProvider, type Info as ProviderInfo } from "@/provider/provider-declarations"
import { removeProvider } from "@/provider/removal"
import { Pty } from "@/pty"
import { httpQueryLimit } from "@/server/query-schema"
import { setServerUrl } from "@/server/runtime-url"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { SkillManager } from "@/skill/manager"
import { Skill } from "@/skill/skill"
import { Database, eq } from "@/storage/db"
import { publishSessionDeletionInTransaction } from "@/task-api/retention-boundaries"
import { listWorkLedger } from "@/work-ledger/projection"
import { Worktree } from "@/worktree"
import { captureManagedRemovalPlan, removeManagedProjectWorktreeDirectory } from "@/worktree/removal"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}

async function initGitRepo(dir: string) {
  git(dir, "init", "-b", "main")
  git(dir, "config", "user.email", "round5@opencorvus.local")
  git(dir, "config", "user.name", "Round5 Test")
  await fs.writeFile(path.join(dir, "README.md"), "# Round 5\n", "utf8")
  git(dir, "add", "README.md")
  git(dir, "commit", "-m", "initial")
}

afterEach(async () => {
  delete process.env["OPENCORVUS_PUBLIC_URL"]
  delete process.env["OPENCORVUS_PUBLIC_URL_SECRET"]
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe.serial("Round 5 Astra real-machine remediation contracts", () => {
  test("M-01 & N-02: config reconcile receipts and publicProvider redact nested provider & channel secrets", () => {
    const rawConfig: Config.Info = {
      ...Config.Info.parse({ username: "round5-user" }),
      provider: {
        acme: {
          options: {
            apiKey: "sk-provider-top-secret-1234",
            baseURL: "https://api.acme.example/v1",
          },
          models: {
            "m-secret": {
              name: "Secret Model",
              headers: {
                Authorization: "Bearer model-header-secret-9999",
                "X-Custom-Header": "safe-value",
              },
              options: {
                apiKey: "sk-model-secret-8888",
                temperature: 0.2,
              },
            },
          },
        },
      },
      channel: {
        feishu: {
          enabled: true,
          appId: "cli_public_id",
          appSecret: "feishu-app-secret-7777",
          encryptKey: "feishu-encrypt-secret-6666",
          verificationToken: "feishu-verify-secret-5555",
          webhookPort: 99999,
        },
      },
    }

    const error = new Config.ProjectConfigCommittedReconcileError([new Error("invalid port")], rawConfig)
    const receipt = Config.committedMutationReceipt(error)
    const redacted = receipt.data.config as Record<string, unknown>
    const provider = (redacted.provider as Record<string, Record<string, unknown>>).acme!
    const providerOptions = provider.options as Record<string, unknown>
    const model = (provider.models as Record<string, Record<string, unknown>>)["m-secret"]!
    const modelHeaders = model.headers as Record<string, unknown>
    const modelOptions = model.options as Record<string, unknown>
    const feishu = (redacted.channel as Record<string, Record<string, unknown>>).feishu!

    expect({
      username: redacted.username,
      providerApiKey: providerOptions.apiKey,
      providerBaseURL: providerOptions.baseURL,
      modelAuth: modelHeaders.Authorization,
      modelCustom: modelHeaders["X-Custom-Header"],
      modelApiKey: modelOptions.apiKey,
      feishuAppId: feishu.appId,
      feishuAppSecret: feishu.appSecret,
      feishuEncryptKey: feishu.encryptKey,
      feishuVerificationToken: feishu.verificationToken,
      feishuWebhookPort: feishu.webhookPort,
    }).toEqual({
      username: "round5-user",
      providerApiKey: "<redacted>",
      providerBaseURL: "https://api.acme.example/v1",
      modelAuth: "<redacted>",
      modelCustom: "<redacted>",
      modelApiKey: "<redacted>",
      feishuAppId: "<redacted>",
      feishuAppSecret: "<redacted>",
      feishuEncryptKey: "<redacted>",
      feishuVerificationToken: "<redacted>",
      feishuWebhookPort: 99999,
    })

    const providerInfo: ProviderInfo = {
      id: "acme",
      name: "Acme",
      source: "config",
      env: [],
      key: "sk-top-secret",
      options: {
        apiKey: "sk-opt-secret",
        baseURL: "https://api.acme.example/v1",
      },
      models: {
        "m-secret": {
          id: "m-secret",
          providerID: "acme",
          api: {
            id: "m-secret",
            url: "https://api.acme.example/v1",
            npm: "@ai-sdk/openai-compatible",
            protocol: "openai-chat",
          },
          name: "Secret Model",
          capabilities: {
            temperature: true,
            reasoning: false,
            attachment: false,
            toolcall: true,
            input: { text: true, audio: false, image: false, video: false, pdf: false },
            output: { text: true, audio: false, image: false, video: false, pdf: false },
            interleaved: false,
          },
          cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
          limit: { context: 8192, output: 2048 },
          status: "active",
          options: { apiKey: "sk-nested-model-secret", baseURL: "https://api.acme.example/v1" },
          headers: { Authorization: "Bearer nested-bearer-secret", "X-Trace": "ok" },
          release_date: "2026-01-01",
        },
      },
    }

    const exposed = publicProvider(providerInfo)
    expect({
      key: exposed.key,
      optionApiKey: exposed.options.apiKey,
      modelOptionApiKey: exposed.models["m-secret"]?.options.apiKey,
      modelHeaderAuth: exposed.models["m-secret"]?.headers.Authorization,
      modelHeaderTrace: exposed.models["m-secret"]?.headers["X-Trace"],
    }).toEqual({
      key: undefined,
      optionApiKey: undefined,
      modelOptionApiKey: undefined,
      modelHeaderAuth: "<redacted>",
      modelHeaderTrace: "ok",
    })
  })

  test("M-03, M-04, M-05 & N-18: failed config peer transition recovers on next patch, restart returns 409, disabled channels isolate detail", async () => {
    setServerUrl(new URL("http://127.0.0.1:4096"))
    await using project = await memoryProject("r5-peer-recovery")
    const dir = project.path

    await Instance.provide({
      directory: dir,
      fn: async () => {
        let reconcileError: unknown
        try {
          await Config.updateProjectPatch({
            channel: {
              feishu: {
                enabled: true,
                appId: "cli_test",
                appSecret: "super-secret-value",
                webhookPort: "99999",
              },
            },
          })
        } catch (error) {
          reconcileError = error
        }
        expect(reconcileError).toBeInstanceOf(Config.ProjectConfigCommittedReconcileError)

        // M-05: Unrelated disabled channels isolate their runtime_detail instead of copying another channel's failure.
        const telegramStatus = await ChannelSupervisor.channelStatus("telegram")
        expect(telegramStatus.runtime_detail).toBe("Channel runtime disabled.")

        // M-04: POST /channel/runtime/restart returns structured 409 committedMutationReceipt with redacted secret.
        const restartResponse = await Server.App().fetch(
          new Request(`http://localhost/channel/runtime/restart?directory=${encodeURIComponent(dir)}`, {
            method: "POST",
          }),
        )
        const restartText = await restartResponse.text()
        expect({ status: restartResponse.status, body: restartResponse.status === 409 ? "ok" : restartText }).toEqual({
          status: 409,
          body: "ok",
        })
        const restartBody = JSON.parse(restartText) as {
          name: string
          data: { config: { channel?: { feishu?: { appSecret?: string } } } }
        }
        expect(restartBody.name).toBe("ProjectConfigCommittedReconcileError")
        expect(restartBody.data.config.channel?.feishu?.appSecret).toBe("<redacted>")

        // M-03 & N-18: Superseding valid patch immediately recovers instead of wedging on the obsolete failed generation.
        const recovered = await Config.updateProjectPatch({
          username: "peer-recovered-ok",
          channel: {
            feishu: {
              enabled: false,
            },
          },
        })
        expect(recovered.username).toBe("peer-recovered-ok")
        expect(recovered.channel?.feishu?.enabled).toBe(false)
      },
    })
  }, 60_000)

  test("M-06 & M-07: ChannelAttachment throws named 400 ConfigError without publicUrl and omits empty signature params without secret", async () => {
    await using project = await memoryProject("r5-channel-attach")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        delete process.env["OPENCORVUS_PUBLIC_URL"]
        delete process.env["OPENCORVUS_PUBLIC_URL_SECRET"]

        let caught: unknown
        try {
          await ChannelAttachment.create({
            filename: "note.txt",
            mime: "text/plain",
            data: Buffer.from("hello").toString("base64"),
          })
        } catch (error) {
          caught = error
        }
        expect(ChannelAttachment.ConfigError.isInstance(caught)).toBe(true)

        process.env["OPENCORVUS_PUBLIC_URL"] = "http://opencorvus.internal"
        const created = await ChannelAttachment.create({
          filename: "unsigned.txt",
          mime: "text/plain",
          data: Buffer.from("unsigned payload").toString("base64"),
        })
        const parsed = new URL(created.url)
        expect({
          origin: parsed.origin,
          pathname: parsed.pathname,
          search: parsed.search,
        }).toEqual({
          origin: "http://opencorvus.internal",
          pathname: `/channel/attachment/${created.id}`,
          search: "",
        })
      },
    })
  }, 30_000)

  test("M-08, N-04, N-06 & N-07: config validation rejects unsafe webhook URLs, padded IDs, non-HTTP URLs, and invalid token limits", async () => {
    await using project = await memoryProject("r5-config-validation")
    const invalidPatches: Array<{ label: string; patch: Config.ProjectMergePatch }> = [
      {
        label: "M-08 link-local metadata webhook",
        patch: { channel: { dingtalk: { defaultWebhook: "http://169.254.169.254/latest/meta-data" } } },
      },
      {
        label: "M-08 javascript webhook",
        patch: { channel: { dingtalk: { defaultWebhook: "javascript:alert(1)" } } },
      },
      {
        label: "N-04 padded provider ID",
        patch: { provider: { " padded-provider ": { name: "Padded" } } },
      },
      {
        label: "N-04 padded model ID",
        patch: { provider: { validp: { models: { " padded-model ": { name: "Padded" } } } } },
      },
      {
        label: "N-06 file provider api",
        patch: { provider: { badurl: { api: "file:///etc/passwd" } } },
      },
      {
        label: "N-06 javascript model baseURL",
        patch: {
          provider: {
            badmodelurl: {
              models: { m1: { name: "M1", options: { baseURL: "javascript:alert(1)" } } },
            },
          },
        },
      },
      {
        label: "N-07 output exceeds context",
        patch: {
          provider: {
            badlimit: {
              models: { m1: { name: "M1", limit: { context: 4096, output: 8192 } } },
            },
          },
        },
      },
      {
        label: "N-07 negative context limit",
        patch: {
          provider: {
            neglimit: {
              models: { m1: { name: "M1", limit: { context: -100, output: 10 } } },
            },
          },
        },
      },
    ]

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        for (const item of invalidPatches) {
          let err: unknown
          try {
            await Config.updateProjectPatch(item.patch)
          } catch (error) {
            err = error
          }
          expect({ label: item.label, isValidationError: ConfigCandidateValidationError.isInstance(err) }).toEqual({
            label: item.label,
            isValidationError: true,
          })
        }
      },
    })
  }, 60_000)

  test("M-11 & M-12: CreateTaskInput enforces non-blank request without attachments and 200-char title cap", () => {
    const base = { productPillar: "code" as const, promptProfile: "dynamic" }
    expect(CreateTaskInput.safeParse({ ...base, request: "   " }).success).toBe(false)
    expect(CreateTaskInput.safeParse({ ...base, request: "ok", title: "a".repeat(201) }).success).toBe(false)
    expect(CreateTaskInput.safeParse({ ...base, request: "ok", title: "a".repeat(200) }).success).toBe(true)
    expect(
      CreateTaskInput.safeParse({
        ...base,
        request: "   ",
        attachments: [{ mime: "text/plain", url: "/attachment/att_r5/a.txt", filename: "a.txt" }],
      }).success,
    ).toBe(true)
  })

  test("M-14 & O-05: detached managed worktree removes cleanly and Vcs.branches reports linked worktree occupancy", async () => {
    await using project = await memoryProject("r5-worktree-vcs")
    await initGitRepo(project.path)

    const linkedBranchDir = path.join(os.tmpdir(), `r5-wt-branch-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    let detachedDir = ""
    try {
      git(project.path, "worktree", "add", "-b", "wt-occupied", linkedBranchDir)

      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const managedRoot = path.join(ProjectRuntimePaths.projectRuntimeRoot(project.path), "project", "worktrees")
          await fs.mkdir(managedRoot, { recursive: true })
          detachedDir = path.join(managedRoot, `r5-wt-detach-${Date.now()}`)
          git(project.path, "worktree", "add", "--detach", detachedDir, "HEAD")

          // O-05: Vcs.branches includes worktreeDirectory for branch checked out in linked worktree.
          const branches = await Vcs.branches()
          const occupied = branches.find((entry) => entry.name === "wt-occupied")
          expect(occupied?.current).toBe(false)
          expect(path.resolve(occupied?.worktreeDirectory ?? "")).toBe(path.resolve(linkedBranchDir))

          // M-14: Registered detached-HEAD managed worktree produces a valid removal plan and removes cleanly.
          const plan = await captureManagedRemovalPlan({
            projectID: Instance.project.id,
            directory: detachedDir,
          })
          expect(plan.registration.branch).toBeUndefined()
          const outcome = await removeManagedProjectWorktreeDirectory({
            projectID: Instance.project.id,
            directory: detachedDir,
            plan,
          })
          expect(outcome.removed).toBe(true)
        },
      })
    } finally {
      git(project.path, "worktree", "remove", "--force", linkedBranchDir)
      await fs.rm(linkedBranchDir, { recursive: true, force: true }).catch(() => {})
      if (detachedDir) await fs.rm(detachedDir, { recursive: true, force: true }).catch(() => {})
    }
  }, 60_000)

  test("M-16, M-17 & M-18: squad validation leaves no orphan revisions, rejects whitespace secret, disambiguates duplicate labels", async () => {
    await using project = await memoryProject("r5-squads")

    // M-17: Whitespace-only secret rejected.
    let whitespaceErr: unknown
    try {
      await ExpertSquadConfigurationStore.update({
        identity: {
          installationScope: "project",
          projectID: "prj_r5_cfg",
          namespace: "custom",
          id: "squad-secret",
        },
        configuration: {
          fields: [{ key: "api_key", label: "API Key", type: "secret", required: true }],
        },
        updates: { api_key: "    " },
      })
    } catch (error) {
      whitespaceErr = error
    }
    expect(whitespaceErr instanceof Error && whitespaceErr.message.includes("requires a non-empty string")).toBe(true)

    // M-16: validateDirectory on invalid folder creates 0 snapshots in expert-squad-package-revisions/v1.
    const revisionsDir = path.join(Global.Path.data, "expert-squad-package-revisions", "v1")
    const beforeRevisions = await fs.readdir(revisionsDir).catch(() => [])
    const badFolder = path.join(project.path, "bad-squad")
    await fs.mkdir(badFolder, { recursive: true })
    await fs.writeFile(path.join(badFolder, "manifest.json"), "{ invalid json", "utf8")
    let validateErr: unknown
    try {
      await validateExpertSquadDirectory({ projectDirectory: project.path, sourceDirectory: badFolder })
    } catch (error) {
      validateErr = error
    }
    expect(validateErr).toBeDefined()
    const afterRevisions = await fs.readdir(revisionsDir).catch(() => [])
    expect(afterRevisions.length).toBe(beforeRevisions.length)

    // M-18: Duplicate display_label across distinct installed squad IDs disambiguates with (id).
    const writeSquad = async (id: string) => {
      const targetRoot = path.join(
        ExpertSquadPackageLocations.project(project.path).packagesRoot,
        "custom",
        id,
      )
      await writeExpertSquadPackage({
        directory: targetRoot,
        definition: {
          manifest: {
            schema_version: 2,
            namespace: "custom",
            id,
            label: "Duplicate Research Squad",
            description: "Round 5 duplicate label test",
            version: "2026.12.26.1",
            product_pillars: ["code"],
            readme: "README.md",
            selector: {
              summary: "Round 5 duplicate label fixture.",
              selection_guidance: "Use only in Round 5 test.",
              instructions: "selector.md",
            },
            capability_sets: {},
            capability_projection: {
              scheduler: { capability_refs: [], base_role: "orchestrator" },
              agents: {},
              virtual_workflows: {},
            },
          },
          files: { "README.md": `# ${id}\n`, "selector.md": `# ${id} selector\n` },
        },
      })
    }
    await writeSquad("dup-alpha")
    await writeSquad("dup-beta")
    await ExpertSquadRegistry.invalidateAvailable()

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const catalog = await PromptProfileResolver.searchCatalog({
          projectDirectory: project.path,
          query: "Duplicate Research Squad",
          limit: 20,
        })
        const alpha = catalog.entries.find((item) => item.id === "dup-alpha")
        const beta = catalog.entries.find((item) => item.id === "dup-beta")
        expect(alpha?.display_label).toBe("custom/Duplicate Research Squad (dup-alpha)")
        expect(beta?.display_label).toBe("custom/Duplicate Research Squad (dup-beta)")
      },
    })
  }, 60_000)

  test("N-01 & N-05: project provider removal preserves shared credential for other projects and clears stale session overlays", async () => {
    await using projectA = await memoryProject("r5-prov-a")
    await using projectB = await memoryProject("r5-prov-b")
    const providerID = "shared-r5-provider"
    const providerDecl = {
      name: "Shared R5 Provider",
      api: "https://api.shared-r5.example/v1",
      models: { m1: { name: "M1" } },
    }

    await Auth.set(providerID, { type: "api", key: "sk-shared-r5-secret" })

    await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        await Config.updateProjectPatch({ provider: { [providerID]: providerDecl } })
        const created = await Session.create({ title: "Session using shared provider", kind: "assistant" })
        Database.use((db) =>
          db
            .update(SessionTable)
            .set({ metadata: { configOverlay: { model: `${providerID}/m1`, variant: "high" } } })
            .where(eq(SessionTable.id, created.id))
            .run(),
        )
      },
    })

    await Instance.provide({
      directory: projectB.path,
      fn: async () => {
        await Config.updateProjectPatch({ provider: { [providerID]: providerDecl } })
      },
    })

    // Removing from Project A must NOT revoke shared credential while Project B still declares it,
    // and must clear Project A's stale session configOverlay.model.
    await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        const receiptA = await removeProvider({ providerID, scope: "project" })
        expect(receiptA.credential).toBe("absent")
        expect(receiptA.removedReferences.some((ref) => ref[0] === "session" && ref[3] === "model")).toBe(true)
        const credStillPresent = await Auth.get(providerID)
        expect(credStillPresent?.type).toBe("api")
      },
    })

    // Removing from Project B (the last owner) removes the shared credential cleanly.
    await Instance.provide({
      directory: projectB.path,
      fn: async () => {
        const receiptB = await removeProvider({ providerID, scope: "project" })
        expect(receiptB.credential).toBe("removed")
        const credAfter = await Auth.get(providerID)
        expect(credAfter).toBeUndefined()
      },
    })
  }, 60_000)

  test("N-11, N-12 & N-13: skill uninstall prunes capability refs; out-of-root symlink & invalid UTF-8 route into issues", async () => {
    await using project = await memoryProject("r5-skills")
    const skillName = "r5-removable-skill"
    const skillSourceDir = await fs.mkdtemp(path.join(os.tmpdir(), "r5-removable-skill-src-"))
    const skillDir = path.join(skillSourceDir, skillName)
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(
      path.join(skillDir, "SKILL.md"),
      `---\nname: ${skillName}\ndescription: Removable skill for Round 5\n---\nBody\n`,
      "utf8",
    )

    // N-13: Invalid UTF-8 bytes in SKILL.md -> issue, not valid skill.
    const badUtf8Dir = path.join(project.path, ".opencorvus", "skills", "r5-bad-utf8")
    await fs.mkdir(badUtf8Dir, { recursive: true })
    await fs.writeFile(path.join(badUtf8Dir, "SKILL.md"), Buffer.from([0xff, 0xfe, 0x00, 0x2d]))

    // N-12: Out-of-root symlink SKILL.md -> issue, not loaded into catalog.
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "r5-outside-skill-"))
    const outsideFile = path.join(outsideDir, "SKILL.md")
    await fs.writeFile(outsideFile, "---\nname: r5-escaped\ndescription: Outside\n---\nBody\n", "utf8")
    const escapeDir = path.join(project.path, ".opencorvus", "skills", "r5-escaped")
    await fs.mkdir(escapeDir, { recursive: true })
    let symlinkCreated = false
    try {
      await fs.symlink(outsideFile, path.join(escapeDir, "SKILL.md"), "file")
      symlinkCreated = true
    } catch {
      // Windows environments without Developer Mode / SeCreateSymbolicLinkPrivilege may skip file symlink creation.
    }

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const issues = await Skill.warnings()
          expect(issues.some((issue) => issue.path.includes("r5-bad-utf8"))).toBe(true)
          if (symlinkCreated) {
            expect(issues.some((issue) => issue.path.includes("r5-escaped"))).toBe(true)
          }

          // N-11: Install path skill, reference it in primary_assistant_capabilities, remove it, and verify subsequent PATCH /config succeeds.
          await SkillManager.install({ kind: "path", value: skillSourceDir })
          await Config.updateProjectPatch({
            primary_assistant_capabilities: {
              chat: { skills: { policy: "auto", enabled: [skillName], disabled: [] } },
              work: { skills: { policy: "auto", enabled: [], disabled: [skillName] } },
            },
          })
          await SkillManager.remove({ kind: "path", source: skillSourceDir })
          const updated = await Config.updateProjectPatch({ username: "post-skill-remove-ok" })
          expect(updated.username).toBe("post-skill-remove-ok")
          expect(updated.primary_assistant_capabilities?.chat?.skills?.enabled ?? []).toEqual([])
          expect(updated.primary_assistant_capabilities?.work?.skills?.disabled ?? []).toEqual([])
        },
      })
    } finally {
      await fs.rm(skillSourceDir, { recursive: true, force: true }).catch(() => {})
      await fs.rm(outsideDir, { recursive: true, force: true }).catch(() => {})
    }
  }, 60_000)

  test("N-14, N-15 & N-16: MCP validates whitespace names & malformed configs and throws named 400 McpConfigInvalidError on connect", async () => {
    expect(
      ConfigureInput.safeParse({
        name: " padded-mcp ",
        config: { type: "local", command: ["echo", "ok"] },
      }).success,
    ).toBe(false)
    expect(
      ConfigureInput.safeParse({
        name: "empty-cmd",
        config: { type: "local", command: [] },
      }).success,
    ).toBe(false)
    expect(
      ConfigureInput.safeParse({
        name: "bad-remote",
        config: { type: "remote", url: "javascript:alert(1)" },
      }).success,
    ).toBe(false)

    await using project = await memoryProject("r5-mcp-invalid")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          mcp: {
            broken_local: { type: "local", command: [], enabled: false },
          },
        })
        let err: unknown
        try {
          await MCP.connect("broken_local")
        } catch (error) {
          err = error
        }
        expect(McpConfigInvalidError.isInstance(err)).toBe(true)

        // Verify capability settings reflect disabled MCP cleanly without crash.
        const cap = await ConversationCapability.settings("chat")
        const brokenItem = cap.mcp.items.find((item) => item.ref === "broken_local")
        expect(brokenItem?.effective).toBe(false)
      },
    })
  }, 60_000)

  test("N-19, N-20, N-21, N-23 & O-04: session deletion emits event, search escapes LIKE/NUL, strict decimal limits, PTY size, Chinese fork search", async () => {
    // N-21: Strict decimal positive integers reject hex and scientific notation.
    expect(httpQueryLimit(100).safeParse("42")).toEqual({ success: true, data: 42 })
    expect(httpQueryLimit(100).safeParse("0x2").success).toBe(false)
    expect(httpQueryLimit(100).safeParse("1e1").success).toBe(false)

    // N-23: PTY CreateInput enforces bounded size geometry.
    expect(Pty.CreateInput.safeParse({ profileID: "default", size: { rows: 30, cols: 100 } }).success).toBe(true)
    expect(Pty.CreateInput.safeParse({ profileID: "default", size: { rows: 0, cols: -5 } }).success).toBe(false)

    await using project = await memoryProject("r5-sessions-search")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const plain = await Session.create({ title: "Alpha Plain Session", kind: "assistant" })
        const literalPct = await Session.create({ title: "100% Real Discount", kind: "assistant" })
        const literalUnder = await Session.create({ title: "snake_case_title", kind: "assistant" })
        const forked = await Session.create({
          title: "中文基线会话 (fork #1)",
          kind: "assistant",
          metadata: { conversation: { surface: "right-sidebar", experience: "chat" } },
        })

        // N-20: Literal '%' and '_' matching + NUL character containment.
        const pctMatches = [...Session.list({ search: "%" })].map((s) => s.id)
        const underMatches = [...Session.list({ search: "_" })].map((s) => s.id)
        const nulMatches = [...Session.list({ search: "Alpha\0Plain" })].map((s) => s.id)
        expect(pctMatches).toEqual([literalPct.id])
        expect(underMatches).toEqual([literalUnder.id])
        expect(nulMatches).toEqual([])

        // O-04: Chinese fork queries match canonical '(fork #1)' titles in work ledger.
        const byShortZh = await listWorkLedger({ search: "分支 #1" })
        const byFullZh = await listWorkLedger({ search: "中文基线会话（分支 #1）" })
        expect(byShortZh.rows.some((row) => row.kind === "chat" && row.sessionID === forked.id)).toBe(true)
        expect(byFullZh.rows.some((row) => row.kind === "chat" && row.sessionID === forked.id)).toBe(true)

        // N-19: Physical session deletion publishes Session.Event.Deleted on GlobalBus.
        const deletedIDs: string[] = []
        const onEvent = (event: GlobalEvent) => {
          if (event.payload.type === Session.Event.Deleted.type) {
            const info = (event.payload.properties as { info?: { id?: string } })?.info
            if (info?.id) deletedIDs.push(info.id)
          }
        }
        GlobalBus.on("event", onEvent)
        try {
          Database.transaction((db) => {
            publishSessionDeletionInTransaction(db, plain)
          })
          await Bun.sleep(50)
          expect(deletedIDs).toEqual([plain.id])
        } finally {
          GlobalBus.off("event", onEvent)
        }
      },
    })
  }, 60_000)
})
