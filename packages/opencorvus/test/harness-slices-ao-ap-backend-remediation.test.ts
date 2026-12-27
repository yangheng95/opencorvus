import { describe, expect, test } from "bun:test"
import { RequestError, type AgentSideConnection } from "@agentclientprotocol/sdk"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { ACP, ACP_SUPPORTED_PROMPT_BLOCK_TYPES } from "@/acp/agent"
import { acpPromptResponse } from "@/acp/prompt-response"
import { mapAcpInvalidParamsError } from "@/acp/session"
import { ControlMessage } from "@/control/message"
import { PanelMessageStreamEvent } from "@/control/message-schema"
import {
  ExpertSquadCatalogInspectionQuerySchema,
  ExpertSquadSettingsDetailQuerySchema,
} from "@/expert-squad/catalog"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { GenomeManifestSchema, RsiDomainError, VerifierSpecSchema } from "@/rsi/types"
import { workspaceArtifacts } from "@/rsi/verifiers/workspace"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { NotFoundError } from "@/storage/db"
import { createTask } from "./fixture/conversation-artifact"
import { tmpdir } from "./fixture/fixture"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"

function catchError(fn: () => unknown): unknown {
  try {
    fn()
    return undefined
  } catch (error) {
    return error
  }
}

describe("Slices AO-AP backend remediation contracts (AO-01..AO-07, AP-07 provenance)", () => {
  test("AO-01/AO-04/AO-05: panel & gateway validate project-scoped taskID/sessionID, succeed for valid local Task without nesting under Task lineage, and publish accurate OpenAPI contracts", async () => {
    await using alpha = await tmpdir({ git: true })
    await using beta = await tmpdir({ git: true })
    const model = { providerID: "ao-panel-test", modelID: "fast-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })

    try {
      await configurePermissionProject(alpha.path, model, provider.apiURL)
      await configurePermissionProject(beta.path, model, provider.apiURL)

      const app = Server.App()

      // 1. OpenAPI contract checks (AO-04, AO-05)
      const docRes = await app.request("/doc")
      expect(docRes.status).toBe(200)
      const doc = (await docRes.json()) as {
        paths: Record<string, Record<string, { description?: string; responses?: Record<string, unknown> }>>
      }
      const panelMsgOp = doc.paths["/panel/message"]?.post
      const panelStreamOp = doc.paths["/panel/message/stream"]?.post
      const gatewayControlOp = doc.paths["/gateway/control/message"]?.post
      expect(panelMsgOp?.responses?.["404"]).toBeDefined()
      expect(panelStreamOp?.responses?.["404"]).toBeDefined()
      expect(gatewayControlOp?.responses?.["404"]).toBeDefined()
      expect(panelStreamOp?.description).toContain("start, tool, done")
      expect(panelStreamOp?.description).toContain("GET /event")

      // Create a real Task inside alpha
      const alphaTaskID = (await createTask(alpha.path, "AO Alpha Task")).taskID

      // 2. Missing taskID rejects with 404 before creating any session or calling provider
      const missingTaskRes = await app.request("/panel/message", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-opencorvus-directory": alpha.path,
        },
        body: JSON.stringify({
          surface: "panel",
          taskID: "tsk_missing_ao01",
          model: `${model.providerID}/${model.modelID}`,
          allow_create: false,
          text: "Reply AO_MISSING.",
        }),
      })
      expect(missingTaskRes.status).toBe(404)
      expect(await missingTaskRes.json()).toMatchObject({
        name: "NotFoundError",
        data: { message: "Task not found: tsk_missing_ao01" },
      })

      // 3. Cross-project taskID on /panel/message, /panel/message/stream, and /gateway/control/message rejects with 404
      const crossProjectPanel = await app.request("/panel/message", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-opencorvus-directory": beta.path,
        },
        body: JSON.stringify({
          surface: "panel",
          taskID: alphaTaskID,
          model: `${model.providerID}/${model.modelID}`,
          allow_create: false,
          text: "Reply AO_CROSS.",
        }),
      })
      expect(crossProjectPanel.status).toBe(404)

      const crossProjectStream = await app.request("/panel/message/stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-opencorvus-directory": beta.path,
        },
        body: JSON.stringify({
          surface: "panel",
          taskID: alphaTaskID,
          model: `${model.providerID}/${model.modelID}`,
          allow_create: false,
          text: "Reply AO_CROSS_STREAM.",
        }),
      })
      expect(crossProjectStream.status).toBe(404)

      const crossProjectGateway = await app.request("/gateway/control/message", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-opencorvus-directory": beta.path,
        },
        body: JSON.stringify({
          taskID: alphaTaskID,
          model: `${model.providerID}/${model.modelID}`,
          allow_create: false,
          text: "Reply AO_GATEWAY_CROSS.",
        }),
      })
      expect(crossProjectGateway.status).toBe(404)

      // Missing sessionID rejects with 404 pre-admission on both panel endpoints
      const missingSessionRes = await app.request("/panel/message/stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-opencorvus-directory": alpha.path,
        },
        body: JSON.stringify({
          surface: "panel",
          sessionID: "ses_missing_ao05",
          model: `${model.providerID}/${model.modelID}`,
          allow_create: false,
          text: "Reply AO_MISSING_SESSION.",
        }),
      })
      expect(missingSessionRes.status).toBe(404)

      // 4. Valid local taskID succeeds on POST /panel/message and POST /panel/message/stream
      const validPanelRes = await app.request("/panel/message", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-opencorvus-directory": alpha.path,
        },
        body: JSON.stringify({
          surface: "panel",
          taskID: alphaTaskID,
          model: `${model.providerID}/${model.modelID}`,
          allow_create: false,
          text: "Reply AO_BIND_OK.",
        }),
      })
      expect(validPanelRes.status).toBe(200)
      const validBody = (await validPanelRes.json()) as {
        kind: string
        control_session_id: string
        message_id: string
      }
      expect(validBody.kind).toBe("panel_response")
      expect(validBody.control_session_id).toStartWith("ses_")
      expect(validBody.message_id).toStartWith("msg_")

      // Verify the created control session is standalone (not nested under Task root lineage)
      const controlSession = await Instance.provide({
        directory: alpha.path,
        fn: () => Session.getInProject({ sessionID: validBody.control_session_id, projectID: Instance.project.id }),
      })
      expect(controlSession.parentID).toBeUndefined()

      // Verify streaming variant also completes cleanly with start + done frames
      const validStreamRes = await app.request("/panel/message/stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-opencorvus-directory": alpha.path,
        },
        body: JSON.stringify({
          surface: "panel",
          taskID: alphaTaskID,
          model: `${model.providerID}/${model.modelID}`,
          allow_create: false,
          text: "Reply AO_STREAM_BIND_OK.",
        }),
      })
      expect(validStreamRes.status).toBe(200)
      const frames = (await validStreamRes.text())
        .trim()
        .split("\n\n")
        .filter(Boolean)
        .map((frame) => PanelMessageStreamEvent.parse(JSON.parse(frame.replace(/^data:\s*/, ""))))
      expect(frames[0]).toEqual({ type: "start" })
      expect(frames.at(-1)?.type).toBe("done")
      expect(provider.promptRequests()).toHaveLength(2)

      // Direct ControlMessage.assertPublicSessionAuthority contract
      await Instance.provide({
        directory: beta.path,
        fn: async () => {
          await expect(
            ControlMessage.assertPublicSessionAuthority({
              surface: "panel",
              taskID: alphaTaskID,
              text: "Check authority",
            }),
          ).rejects.toBeInstanceOf(NotFoundError)
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 60_000)

  test("AO-02/AO-03: ACP rejects unsupported prompt blocks with -32602 and maps HTTP 400 validation errors to -32602", async () => {
    const promptCalls: unknown[] = []
    const sessionID = Identifier.ascending("session")
    const fakeSdk = {
      session: {
        prompt: async (args: unknown) => {
          promptCalls.push(args)
          return { data: undefined, error: undefined }
        },
        get: async () => ({
          data: { id: sessionID, directory: process.cwd(), kind: "assistant", title: "ACP AO-02" },
          error: undefined,
        }),
        messages: async () => ({ data: [], error: undefined }),
      },
      agent: {
        list: async () => ({
          data: [{ name: "coding", mode: "primary", hidden: false }],
          error: undefined,
        }),
      },
      config: {
        get: async () => ({ data: { default_agent: "coding" }, error: undefined }),
      },
    } as unknown as OpenCorvusClient
    const fakeConnection = {
      signal: new AbortController().signal,
      sessionUpdate: async () => {},
    } as unknown as AgentSideConnection

    const factory = await ACP.init({ sdk: fakeSdk })
    const agent = factory.create(fakeConnection, { sdk: fakeSdk })

    // Seed session state directly through private sessionManager commit
    const internalAgent = agent as unknown as {
      sessionManager: {
        commit: (state: {
          id: string
          cwd: string
          mcpServers: []
          createdAt: Date
          model: { providerID: string; modelID: string }
          modeId: string
        }) => void
      }
    }
    internalAgent.sessionManager.commit({
      id: sessionID,
      cwd: process.cwd(),
      mcpServers: [],
      createdAt: new Date(),
      model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
      modeId: "coding",
    })

    // Mixed text + unsupported audio block must fail with -32602 before any SDK prompt submission
    let caught: unknown
    try {
      await agent.prompt({
        sessionId: sessionID,
        prompt: [
          { type: "text", text: "Reply AO_MIXED" },
          { type: "audio", data: "AA==", mimeType: "audio/wav" },
        ],
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(RequestError)
    expect(caught).toMatchObject({
      code: -32602,
      data: {
        sessionID,
        index: 1,
        type: "audio",
        supportedTypes: ACP_SUPPORTED_PROMPT_BLOCK_TYPES,
      },
    })

    // Structured Hono/Zod HTTP 400 validation failure maps to -32602 Invalid params
    const validationBody = {
      data: { message: "Request validation failed" },
      error: [
        {
          code: "custom",
          path: ["parts"],
          message: "Message parts must include non-whitespace text or a file part.",
        },
      ],
      success: false,
    }
    const mapped = mapAcpInvalidParamsError(validationBody, { sessionID }, 400)
    expect(mapped).toBeInstanceOf(RequestError)
    expect(mapped?.code).toBe(-32602)
    expect(mapped?.message).toContain("Message parts must include non-whitespace text or a file part.")

    const responseErr = catchError(() =>
      acpPromptResponse({
        sessionID,
        inputMessageID: "msg_ao03",
        response: { error: validationBody, response: { status: 400 } },
      }),
    )
    expect(responseErr).toBeInstanceOf(RequestError)
    expect(responseErr).toMatchObject({
      code: -32602,
      data: { sessionID, inputMessageID: "msg_ao03", error: validationBody },
    })

    // Non-validation 409 execution busy remains -32603
    const busyErr = catchError(() =>
      acpPromptResponse({
        sessionID,
        inputMessageID: "msg_ao03_busy",
        response: {
          error: { name: "PublicSessionExecutionBusyError", data: { message: "Session is busy" } },
          response: { status: 409 },
        },
      }),
    )
    expect(busyErr).toMatchObject({ code: -32603 })
  })

  test("AO-06: Expert Squad inspect & settings/detail document conditional namespace rule in schema and OpenAPI", async () => {
    expect(
      ExpertSquadCatalogInspectionQuerySchema.parse({
        id: "ao-squad",
        installationScope: "project",
        namespace: "ao-local",
      }),
    ).toEqual({
      id: "ao-squad",
      installationScope: "project",
      namespace: "ao-local",
    })
    expect(
      ExpertSquadSettingsDetailQuerySchema.parse({
        id: "ao-squad",
        installationScope: "built_in",
      }),
    ).toEqual({
      id: "ao-squad",
      installationScope: "built_in",
    })

    const missingNs = ExpertSquadSettingsDetailQuerySchema.safeParse({
      id: "ao-squad",
      installationScope: "project",
    })
    expect(missingNs.success).toBe(false)
    if (!missingNs.success) {
      expect(missingNs.error.issues[0]?.path).toEqual(["namespace"])
    }

    const app = Server.App()
    const doc = (await (await app.request("/doc")).json()) as {
      paths: Record<
        string,
        Record<string, { description?: string; parameters?: Array<{ name: string; description?: string }> }>
      >
    }
    for (const routePath of ["/expert-squad/inspect", "/expert-squad/settings/detail"]) {
      const op = doc.paths[routePath]?.get
      expect(op?.description).toContain("namespace")
      expect(op?.description).toContain("installationScope")
      const nsParam = op?.parameters?.find((p) => p.name === "namespace")
      const scopeParam = op?.parameters?.find((p) => p.name === "installationScope")
      expect(nsParam?.description).toContain('"project" or "global"')
      expect(scopeParam?.description).toContain("namespace")
    }
  })

  test("AO-07 & AP-07 provenance: RSI workspace verifier documents JSON/tree/delivery formats, reports exact failing index, and manifest carries version_notes_source", () => {
    const workspaceBranch = VerifierSpecSchema.options.find(
      (opt): opt is Extract<typeof opt, { shape: { kind: { value: "workspace" } } }> =>
        opt.shape.kind.value === "workspace",
    )
    expect(workspaceBranch?.description).toContain("replaySources.initialTree")
    expect(workspaceBranch?.description).toContain("replaySources.delivery")
    expect(workspaceBranch?.shape.expectedArtifactRefs.description).toContain("JSON-serialized")
    expect(workspaceBranch?.shape.failureRef.description).toContain("replaySources.initialTree")
    expect(workspaceBranch?.shape.successRef.description).toContain("replaySources.delivery")

    // Valid serialized artifact parses cleanly
    const parsed = workspaceArtifacts({
      kind: "workspace",
      checkerID: "artifact-content",
      checkerRevision: "1",
      expectedArtifactRefs: [JSON.stringify({ path: "notes/out.txt", format: "text", content: "OK\n" })],
      failureRef: "0".repeat(40),
      successRef: "msg_delivery_1",
    })
    expect(parsed).toEqual([{ path: "notes/out.txt", format: "text", content: "OK\n" }])

    // Non-JSON entry reports exact expectedArtifactRefs[0] diagnostic while preserving code="invalid_oracle"
    const jsonErr = catchError(() =>
      workspaceArtifacts({
        kind: "workspace",
        checkerID: "artifact-content",
        checkerRevision: "1",
        expectedArtifactRefs: ["notes/out.txt"],
        failureRef: "0".repeat(40),
        successRef: "msg_delivery_1",
      }),
    )
    expect(jsonErr).toBeInstanceOf(RsiDomainError)
    expect((jsonErr as RsiDomainError).code).toBe("invalid_oracle")
    expect((jsonErr as RsiDomainError).status).toBe(422)
    expect((jsonErr as RsiDomainError).message).toContain("expectedArtifactRefs[0]")
    expect((jsonErr as RsiDomainError).message).toContain("JSON string")

    // Schema-invalid entry reports exact expectedArtifactRefs[1] diagnostic
    const schemaErr = catchError(() =>
      workspaceArtifacts({
        kind: "workspace",
        checkerID: "artifact-content",
        checkerRevision: "1",
        expectedArtifactRefs: [
          JSON.stringify({ path: "ok.txt", format: "text", content: "ok" }),
          JSON.stringify({ path: "../escape.txt", format: "text", content: "bad" }),
        ],
        failureRef: "0".repeat(40),
        successRef: "msg_delivery_1",
      }),
    )
    expect(schemaErr).toBeInstanceOf(RsiDomainError)
    expect((schemaErr as RsiDomainError).code).toBe("invalid_oracle")
    expect((schemaErr as RsiDomainError).message).toContain("expectedArtifactRefs[1]")

    // GenomeManifestSchema accepts explicit and generated version_notes_source
    const manifest = GenomeManifestSchema.parse({
      schema_version: 1,
      scope: "project",
      tier: 1,
      origin: "manual",
      title: "Refine meta/policy.json",
      hypothesis: "Refine meta/policy.json",
      version_notes: "Refine meta/policy.json\n[meta] added meta/policy.json",
      version_notes_source: "generated",
      parent_commits: [],
      changed_assets: [{ kind: "meta", key: "meta/policy.json", action: "added", bytesDelta: 12 }],
      created_at: Date.now(),
    })
    expect(manifest.version_notes_source).toBe("generated")
  })
})
