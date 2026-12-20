import {
  mintArtifactLocatorReference,
  mintArtifactReadReference,
  mintArtifactSelectionReference,
  readExactArtifact,
  selectExactArtifactSources,
  type ArtifactReadLocator,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { afterAll, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { PNG } from "pngjs"
import {
  EngineArtifactEnvelopeSchema,
  WebpageCaptureViewport,
  webpageRenderFacts,
  requireRenderableCapture,
} from "@opencorvus-ai/plugin"
import { readPngEvidence } from "@squads/frontend-replica/lib/frontend-replica/source-context/evidence-integrity"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { createTask, publishResources } from "./fixture/conversation-artifact"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import { recordEngineArtifact } from "@/engine/artifact"
import { requireEngineArtifactByLocator } from "@/engine/engine-artifact-version-facts"
import {
  artifactCatalogAuthority,
  exactEngineArtifactLocator,
  readTaskArtifact,
  verifyArtifactLocator,
} from "@/artifact-catalog"
import { createTaskArtifactStoreExecution } from "@/task-artifact/store"
import { withTaskScopedPluginToolHost } from "@/tool/plugin-tool-host"
import { ExpertSquadRegistry } from "@/expert-squad/registry"
import { readOfficeSpreadsheetCells } from "@/work-artifact/office/native-readback"
import { verifySpreadsheetNumber } from "@/work-artifact/office/spreadsheet-verification"
import { completedAppLifecycle } from "@/interactive-artifact/mcp-app-settlement"
import { BrowserRuntime } from "@/browser/runtime"
import { classifyBrowserFailure } from "@/browser/runtime/sidecar-policy"
import { parsePngDimensions } from "@/browser-use/execution"
import { browserPreviewRegionIdentityKey } from "@/browser-preview/region-schema"
import { persistBrowserPreviewTarget, persistBrowserPreviewEvidence, resolvePreviewResourceRoles } from "@/browser-preview/persist"
import { assertVisualQaEvidence } from "@/visual-qa/evidence"
import { persistVisualReview } from "@/visual-qa/persist"
import { VisualReviewSchema } from "@/visual-qa/schema"
import { createVisualQaOutputTools } from "@/visual-qa/output-tools"
import { DispatchAdapterInputSchemas } from "@/agent/dispatch-adapter-input"
import { visualQaReferenceRequirements } from "@/orchestrator/visual-qa-stage"
import { registerBaselineSpec } from "@/metrics/store"
import { executeMetrics } from "@/metrics/executor"
import { createFrontendComparison, verifyFrontendComparison } from "@/frontend-design/output/evidence"
import { createFrontendDesignOutputTools } from "@/frontend-design/output-tools"
import { createResearchOutputTools } from "@/research/output-tools"
import commerciallegalPublisher from "@squads/commercial-legal/tools/publish-commercial-legal-artifact"
import dataanalysisPublisher from "@squads/data-analysis/tools/publish-data-analysis-artifact"
import hroperationsPublisher from "@squads/hr-operations/tools/publish-hr-operations-artifact"
import omnichanneldistributionPublisher from "@squads/omnichannel-distribution/tools/publish-omnichannel-artifact"
import salesstrategyPublisher from "@squads/sales-strategy/tools/publish-sales-strategy-artifact"
import taxcompliancePublisher from "@squads/tax-compliance/tools/publish-tax-compliance-artifact"
import viralcontentPublisher from "@squads/viral-content/tools/publish-viral-content-artifact"

afterAll(resetMemoryDatabase)

function raster(width: number, height: number, color: number) {
  const png = new PNG({ width, height })
  png.data.fill(color)
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255
  return PNG.sync.write(png)
}

test("native numeric values are independent of number formats and rounded display", () => {
  const rows = [
    [123.453, "0.00"],
    [9.99, "$#,##0.00"],
    [0.15238, "0.00%"],
    [44895, "yyyy-mm-dd"],
  ] as const
  const cells = readOfficeSpreadsheetCells(
    {
      type: "sheet",
      path: "/Amounts",
      children: [
        {
          type: "row",
          children: rows.map(([value, numberformat], i) => ({
            type: "cell",
            path: `/Amounts/A${i + 1}`,
            text: ["123.45", "$9.99", "15.24%", "2022-11-30"][i]!,
            format: { type: "Number", numberformat },
          })),
        },
      ],
    },
    "Amounts",
    { A1: 123.453, A2: 9.99, A3: 0.15238, A4: 44895 },
  )
  expect(cells.map((cell) => cell.numericValue)).toEqual(rows.map(([value]) => value))
  for (const [i, [value, format]] of rows.entries()) {
    verifySpreadsheetNumber(cells[i], value, format, 1, cells[i]!.address)
    expect(() => verifySpreadsheetNumber(cells[i], value + 0.001, format, 1, cells[i]!.address)).toThrow(
      `numeric readback differs from the typed and formatted plan at sheet 1 cell A${i + 1}`,
    )
  }
})

test("replica and worker decode full raster bytes, including truncated-image errors", async () => {
  await using tmp = await memoryDirectory()
  const file = path.join(tmp.path, "capture.png")
  const bytes = raster(320, 611, 182)
  await fs.writeFile(file, bytes)
  expect(await readPngEvidence(file)).toMatchObject({ valid: true, width: 320, height: 611, bytes: bytes.length })
  expect(parsePngDimensions(bytes)).toEqual({ width: 320, height: 611 })
  for (const partial of [bytes.subarray(0, 24), bytes.subarray(0, Math.floor(bytes.length / 2))]) {
    await fs.writeFile(file, partial)
    expect((await readPngEvidence(file)).error).toStartWith("PNG raster decode failed:")
    expect(() => parsePngDimensions(partial)).toThrow("Invalid browser screenshot PNG")
  }
})

test("true-size comparison binds both images, exact crop, viewport, measurements and output bytes", async () => {
  const viewport = { width: 240, height: 180, label: "desktop" }
  const comparison = await createFrontendComparison(
    { path: "ref.png", bytes: raster(240, 180, 0) },
    { path: "visual-html-skeleton/render.png", bytes: raster(240, 180, 255) },
    viewport,
  )
  verifyFrontendComparison(comparison, comparison)
  expect(comparison.manifest).toMatchObject({
    source: { path: "ref.png", crop: { x: 0, y: 0, width: 240, height: 180 } },
    rendered: { path: "visual-html-skeleton/render.png" },
    viewport,
    comparison: { dimensionsMatch: true, totalPixels: 43200, mismatchedPixels: 43200 },
  })
  expect(() => verifyFrontendComparison(comparison, { ...comparison, bytes: Buffer.from('{"other":true}') })).toThrow(
    "comparison_manifest_mismatch",
  )
})

test("viewport boundaries, visual visibility, browser policies and preview role cardinality", () => {
  expect(WebpageCaptureViewport.parse({ width: 240, height: 180 })).toEqual({ width: 240, height: 180 })
  expect(WebpageCaptureViewport.safeParse({ width: 200, height: 300 }).error?.issues[0]).toMatchObject({
    path: ["width"],
    code: "too_small",
    minimum: 240,
  })
  expect(webpageRenderFacts({ tag: "span", attrs: [{ name: "aria-hidden", value: "true" }] })).toMatchObject({
    render: true,
    accessibilityHidden: true,
  })
  expect(webpageRenderFacts({ tag: "div", attrs: [{ name: "hidden", value: "" }] }).visuallyHidden).toBe(true)
  expect(() => requireRenderableCapture(false)).toThrow("empty_webpage_capture")
  expect(
    JSON.parse(JSON.stringify(BrowserRuntime.launchOptions({ executablePath: "chrome", headless: true }))),
  ).toMatchObject({ executablePath: "chrome", handleSIGHUP: false, handleSIGINT: false, handleSIGTERM: false })
  expect(classifyBrowserFailure("response", "https://example.org/page", 502)).toBe("http_error")
  expect(classifyBrowserFailure("requestfailed", "file:///image.png")).toBe("request_failed")
  expect(resolvePreviewResourceRoles({ manifest: 0, screenshot: 1, capture: 1 }, ["manifest", "image"])).toEqual({
    manifest: "manifest",
    screenshot: "image",
    capture: "image",
  })
  expect(() =>
    resolvePreviewResourceRoles({ manifest: 0, source_crop: 1, implementation_crop: 1 }, ["m", "p"]),
  ).toThrow("preview_resource_role_conflict")
})

test("MCP settlement preserves protocol errors and reports unavailable original receipts", () => {
  const input = { page: 1 }
  const result = { content: [], structuredContent: { reason: "denied" }, isError: true }
  expect(completedAppLifecycle(input, result)).toEqual({ status: "completed", input, result })
  expect(completedAppLifecycle(input, undefined)).toEqual({
    status: "error",
    input,
    message: "MCP_APP_RESULT_UNAVAILABLE: original protocol result unavailable",
  })
})

test("root-bound bootstrap initializes two independent cache versions", async () => {
  await using root = await memoryDirectory()
  const paths = await Promise.all(
    ["first", "second"].map((name) =>
      Global.provideRoot(path.join(root.path, name), async () => {
        await Global.bootstrap()
        return [Global.Path.root, await fs.readFile(path.join(Global.Path.cache, "version"), "utf8")]
      }),
    ),
  )
  expect(paths).toEqual(["first", "second"].map((name) => [path.join(root.path, name), "21"]))
})

test("draft statuses expose missing fields and structured evidence", async () => {
  const frontend = createFrontendDesignOutputTools({ mode: "reference_parity", taskID: "task-status" })
  const research = createResearchOutputTools()
  const status = async (value: unknown) =>
    JSON.parse(await (value as { execute(input: object): Promise<string> }).execute({}))
  expect(await status(frontend.materializeExact("inspect_frontend_result_status"))).toMatchObject({
    status: "incomplete",
    missing_fields: expect.arrayContaining(["visual_validation_evidence", "design_system"]),
    evidence: [],
  })
  expect(await status(research.materializeExact("inspect_research_result_status"))).toMatchObject({
    status: "incomplete",
    missing_fields: expect.arrayContaining(["summary", "bundle.citation_map"]),
  })
})

const publisherCases = [
  [commerciallegalPublisher, "commercial-legal/matter-charter", "commercial-legal-matter-planner"],
  [commerciallegalPublisher, "commercial-legal/authority-dossier", "commercial-legal-authority-researcher"],
  [commerciallegalPublisher, "commercial-legal/contract-analysis", "commercial-legal-contract-analyst"],
  [commerciallegalPublisher, "commercial-legal/regulatory-analysis", "commercial-legal-regulatory-analyst"],
  [commerciallegalPublisher, "commercial-legal/legal-strategy", "commercial-legal-strategy-counsel"],
  [commerciallegalPublisher, "commercial-legal/audit", "commercial-legal-fact-checker"],
  [commerciallegalPublisher, "commercial-legal/report", "commercial-legal-report-writer"],
  [dataanalysisPublisher, "data-analysis/analysis-charter", "data-analysis-planner"],
  [dataanalysisPublisher, "data-analysis/data-dossier", "data-analysis-data-steward"],
  [dataanalysisPublisher, "data-analysis/performance-analysis", "data-analysis-performance-analyst"],
  [dataanalysisPublisher, "data-analysis/segment-analysis", "data-analysis-segment-analyst"],
  [dataanalysisPublisher, "data-analysis/insight-brief", "data-analysis-insight-synthesizer"],
  [dataanalysisPublisher, "data-analysis/audit", "data-analysis-fact-checker"],
  [dataanalysisPublisher, "data-analysis/report", "data-analysis-report-writer"],
  [hroperationsPublisher, "hr-operations/operating-charter", "human-resources-operations-planner"],
  [hroperationsPublisher, "hr-operations/evidence-dossier", "human-resources-evidence-curator"],
  [hroperationsPublisher, "hr-operations/workforce-analysis", "workforce-analyst"],
  [hroperationsPublisher, "hr-operations/process-analysis", "people-process-analyst"],
  [hroperationsPublisher, "hr-operations/operating-plan-draft", "organization-operations-synthesizer"],
  [hroperationsPublisher, "hr-operations/audit", "human-resources-fact-checker"],
  [hroperationsPublisher, "hr-operations/operating-plan", "human-resources-operating-plan-writer"],
  [omnichanneldistributionPublisher, "omnichannel-distribution/campaign-brief", "distribution-brief-planner"],
  [omnichanneldistributionPublisher, "omnichannel-distribution/channel-spec-dossier", "channel-spec-researcher"],
  [omnichanneldistributionPublisher, "omnichannel-distribution/rights-compliance-matrix", "rights-compliance-analyst"],
  [omnichanneldistributionPublisher, "omnichannel-distribution/channel-pack", "channel-adaptation-producer"],
  [omnichanneldistributionPublisher, "omnichannel-distribution/measurement-plan", "distribution-measurement-planner"],
  [omnichanneldistributionPublisher, "omnichannel-distribution/distribution-plan", "distribution-plan-synthesizer"],
  [omnichanneldistributionPublisher, "omnichannel-distribution/readiness-review", "distribution-readiness-reviewer"],
  [omnichanneldistributionPublisher, "omnichannel-distribution/delivery", "omnichannel-delivery-owner"],
  [salesstrategyPublisher, "sales-strategy/research-charter", "sales-strategy-planner"],
  [salesstrategyPublisher, "sales-strategy/customer-dossier", "sales-customer-researcher"],
  [salesstrategyPublisher, "sales-strategy/opportunity-analysis", "sales-opportunity-analyst"],
  [salesstrategyPublisher, "sales-strategy/positioning-analysis", "sales-positioning-analyst"],
  [salesstrategyPublisher, "sales-strategy/strategy-brief", "sales-strategy-synthesizer"],
  [salesstrategyPublisher, "sales-strategy/audit", "sales-strategy-fact-checker"],
  [salesstrategyPublisher, "sales-strategy/playbook", "sales-playbook-writer"],
  [taxcompliancePublisher, "tax-compliance/engagement-charter", "tax-compliance-engagement-planner"],
  [taxcompliancePublisher, "tax-compliance/evidence-dossier", "tax-compliance-authority-researcher"],
  [taxcompliancePublisher, "tax-compliance/accounting-controls-analysis", "tax-compliance-accounting-controls-analyst"],
  [taxcompliancePublisher, "tax-compliance/tax-obligation-analysis", "tax-compliance-tax-obligation-analyst"],
  [taxcompliancePublisher, "tax-compliance/compliance-plan", "tax-compliance-remediation-analyst"],
  [taxcompliancePublisher, "tax-compliance/audit", "tax-compliance-fact-checker"],
  [taxcompliancePublisher, "tax-compliance/report", "tax-compliance-report-writer"],
  [viralcontentPublisher, "viral-content/campaign-brief", "viral-brief-strategist"],
  [viralcontentPublisher, "viral-content/audience-dossier", "viral-audience-researcher"],
  [viralcontentPublisher, "viral-content/trend-dossier", "viral-trend-researcher"],
  [viralcontentPublisher, "viral-content/concept-set", "viral-concept-strategist"],
  [viralcontentPublisher, "viral-content/copy-pack", "viral-copy-producer"],
  [viralcontentPublisher, "viral-content/review", "viral-content-reviewer"],
  [viralcontentPublisher, "viral-content/delivery", "viral-delivery-owner"],
] as const

for (const [publisher, artifact_type, expected] of publisherCases) {
  test(`${artifact_type} enforces its declared projected author ${expected}`, async () => {
    await expect(
      publisher.execute(
        { artifact: { artifact_type } } as never,
        { agent: "unrelated-participant", host: { files: {} } } as never,
      ),
    ).rejects.toMatchObject({
      code: "artifact_producer_mismatch",
      artifactType: artifact_type,
      expected,
      actual: "unrelated-participant",
    })
  })
}

test("catalog verification and review registration preserve multibyte text, immutable replay and UTF-8 resource order", async () => {
  await using project = await memoryDirectory()
  const { taskID, scope } = await createTask(project.path, "Resource verification")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const paths = ["a.txt", "b.txt", "Ａ.txt", "𠀀.txt"]
      const content = ["A", "é", "中", "😀"]
      const publication = await publishResources(
        scope,
        paths.map((path, i) => ({ path, mediaType: "text/plain", bytes: Buffer.from(content[i]!) })),
      )
      expect(publication.artifacts.map((ref) => ref.path)).toEqual(paths)
      const authority = artifactCatalogAuthority(taskID)
      for (const [i, ref] of publication.artifacts.entries()) {
        const locator = { source: "task_artifact_resource" as const, ref }
        await verifyArtifactLocator({ authority, locator })
        await assertVisualQaEvidence({ taskID, locator, type: "text_diff", requirePassed: true })
        const result = await readTaskArtifact({
          authority,
          read: { locator, byte_offset: 0, max_bytes: 4, delivery: "inline" },
        })
        expect(result.chunk).toMatchObject({ complete: true, text: content[i] })
      }

      const keys = ["expanded", "collapsed"].map((state_id) =>
        browserPreviewRegionIdentityKey({ viewport_id: "desktop", state_id, region_id: "header" }),
      )
      const selected = recordEngineArtifact({
        taskID,
        kind: "architect_contract_graph",
        label: "ArchitectContractGraph",
        payload: {
          producer: { kind: "architect_turn", session_id: scope.sessionID, final_message_id: scope.messageID },
          requirement_set_artifact_locator: null,
          prior_contract_graph_artifact_locator: null,
          observed_artifact_locators: [],
          source_artifact_locators: [],
          graph: { contracts: [] },
          fidelity: {
            sourceCoverage: [],
            assemblyOwners: [],
            referenceCoverage: [
              {
                id: "ref",
                surface: "header",
                goal_ids: ["goal"],
                expectation: "Preserve header states",
                reference_regions: keys.map((reference_region_key, i) => ({
                  reference_region_key,
                  source_reference_artifact: `header-${i}.png`,
                })),
              },
            ],
          },
        },
      })
      const dispatch = DispatchAdapterInputSchemas.visual_qa.parse({
        reason: "Verify exact states",
        goal_ids: ["goal"],
        reference_artifact_locator: exactEngineArtifactLocator({ taskID, artifactID: selected }),
      })
      const requirements = visualQaReferenceRequirements(
        taskID,
        dispatch.reference_artifact_locator!,
        dispatch.goal_ids,
      )
      expect(requirements).toEqual({ referenceParityRequired: true, requiredReferenceRegions: keys })
      const tools = createVisualQaOutputTools({ taskID, ...requirements })
      const parity = tools.materializeExact("set_visual_qa_reference_parity")!
      expect(
        await parity.execute!({ required: true, required_regions: keys } as never, {
          toolCallId: "parity",
          messages: [],
          context: {},
        }),
      ).toBe("OK: visual QA reference_parity set (required=true, regions=2)")
      expect((await tools.snapshotReview()).review.reference_parity.required_regions).toEqual(keys)
    },
  })
}, 90000)

async function startTurn(sessionID: string, directory: string) {
  const agent = "reviewer"
  let now = Date.now()
  const parent = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "orchestrator",
    time: { created: now },
    agent,
    model: { providerID: "test", modelID: "test-model" },
  })
  const assistant = (final = false) => {
    const created = (now += 4)
    return Session.updateMessage({
      id: Identifier.ascending("message"),
      sessionID,
      role: "assistant",
      author: agent,
      agent,
      parentID: parent.id,
      time: { created, ...(final && { completed: created + 1 }) },
      ...(final && { finish: "stop" }),
      providerID: "test",
      modelID: "test-model",
      path: { cwd: directory, root: directory },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    })
  }
  async function toolCall(tool: string, input: Record<string, unknown>, output?: unknown) {
    const message = await assistant()
    if (message.role !== "assistant") throw new Error("expected assistant")
    const messageID = message.id,
      toolCallID = Identifier.ascending("tool"),
      toolPartID = Identifier.ascending("part")
    await Session.updatePart({ sessionID, messageID, id: Identifier.ascending("part"), type: "step-start" })
    await Session.updatePart({
      sessionID,
      messageID,
      id: toolPartID,
      type: "tool",
      tool,
      callID: toolCallID,
      state:
        output === undefined
          ? { status: "running", input, time: { start: now } }
          : {
              status: "completed",
              input,
              output: JSON.stringify(output),
              title: tool,
              metadata: { truncated: false },
              time: { start: now, end: now + 1 },
            },
    })
    if (output !== undefined) {
      await Session.updateMessage({ ...message, finish: "tool-calls", time: { created: now, completed: now + 2 } })
    }
    return { messageID, toolCallID, toolPartID }
  }
  async function observe(taskID: string, locator: ArtifactReadLocator) {
    const artifact_locator_ref = mintArtifactLocatorReference(),
      artifact_read_ref = mintArtifactReadReference()
    const request = { byte_offset: 0, max_bytes: 65536, delivery: "inline" as const }
    const { chunk } = await readTaskArtifact({
      authority: artifactCatalogAuthority(taskID),
      read: { ...request, locator },
    })
    await toolCall(
      "artifact_read",
      { ...request, artifact_transport_version: 2, artifact_locator_ref },
      { ...chunk, artifact_transport_version: 2, artifact_locator_ref, artifact_read_ref },
    )
    const purpose = "Source for previous analysis"
    await toolCall(
      "artifact_select",
      { artifact_transport_version: 2, artifact_read_ref, purpose },
      {
        artifact_transport_version: 2,
        selection: { locator, purpose },
        artifact_selection_ref: mintArtifactSelectionReference(),
      },
    )
  }
  return { toolCall, observe, finish: () => assistant(true) }
}

test("a previous selection remains observed while each publication owns its exact predecessor set", async () => {
  await using project = await memoryDirectory()
  const { taskID, scope } = await createTask(project.path, "Publisher sources")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const pkg = await ExpertSquadRegistry.readInstalledPackageRevision(
        path.resolve(import.meta.dir, "../../../expert-squads/builtin/data-analysis"),
        { preserveSnapshot: true },
      )
      const paths = ["a.txt", "Ａ.txt", "𠀀.txt"]
      const { artifacts } = await publishResources(
        scope,
        paths.map((path, index) => ({ path, mediaType: "text/plain", bytes: Buffer.from(["中", "é", "😀"][index]!) })),
      )
      const locators = artifacts.map((ref) => ({ source: "task_artifact_resource" as const, ref }))
      const turn = await startTurn(scope.sessionID, project.path)
      await turn.observe(taskID, locators[0]!)
      for (const index of [1, 2]) {
        const part = await turn.toolCall("publish", {})
        const owner = {
          ...scope.owner,
          expertSquadID: pkg.id,
          packageRevision: {
            scope: "project" as const,
            projectID: scope.projectID,
            namespace: pkg.namespace,
            id: pkg.id,
            version: pkg.version!,
            packageDigest: pkg.packageDigest,
          },
        }
        await withTaskScopedPluginToolHost({ ...scope, ...part, owner }, async (host) => {
          const source = locators[index]!
          const exact = await readExactArtifact(host.engineArtifacts, source)
          await selectExactArtifactSources(host.engineArtifacts, [exact], "Validated evidence")
          const publication = {
            artifact_type: "data-analysis/observation",
            label: "evidence",
            schema_version: 1,
            resources: [...artifacts].reverse(),
            payload: { index },
          }
          const result = await host.engineArtifacts.publish(publication)
          await selectExactArtifactSources(host.engineArtifacts, [exact], "Validated evidence")
          const replay = await host.engineArtifacts.publish({ ...publication, resources: [...artifacts] })
          expect(replay.locator).toEqual(result.locator)
          const envelope = EngineArtifactEnvelopeSchema.parse(
            requireEngineArtifactByLocator({ taskID, locator: result.locator }).payload,
          )
          expect(envelope.resources.map((ref) => ref.path)).toEqual(paths)
          expect(envelope.observed_artifact_locators).toHaveLength(2)
          expect(envelope.observed_artifact_locators).toEqual(expect.arrayContaining([locators[0], source]))
          expect(envelope.source_artifact_locators).toEqual([source])
        })
      }
    },
  })
}, 90000)

test("production review and preview receipts score directly and persist selected multibyte evidence", async () => {
  await using project = await memoryDirectory()
  const { taskID, scope } = await createTask(project.path, "Visual evidence")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const dir = ProjectRuntimePaths.taskAbsolute(project.path, taskID, "browser-preview")
      await fs.mkdir(dir, { recursive: true })
      const capture = path.join(dir, "capture.png"),
        manifestPath = path.join(dir, "manifest.json")
      const bytes = raster(240, 180, 55)
      await fs.writeFile(capture, bytes)
      await fs.writeFile(manifestPath, JSON.stringify({ viewport: "desktop", capture }))
      const target = await persistBrowserPreviewTarget({
        taskID, url: "https://preview.example.org/",
        viewports: [{ id: "desktop", labelKey: "desktop", width: 240, height: 180 }],
      })
      const artifactID = await persistBrowserPreviewEvidence({
        projectRoot: project.path,
        taskID,
        targetID: target.id,
        targetLocator: target.locator,
        viewportID: "desktop",
        operationKind: "preview-capture",
        status: "passed",
        diagnostics: [],
        manifestPath,
        summary: "Captured",
        artifactPaths: { screenshot: capture },
        capture: {
          captured: true,
          passed: true,
          path: capture,
          sha: createHash("sha256").update(bytes).digest("hex").slice(0, 16),
        },
      })
      const preview = exactEngineArtifactLocator({ taskID, artifactID })
      expect(
        await assertVisualQaEvidence({ taskID, type: "screenshot", locator: preview, requirePassed: true }),
      ).toMatchObject({ operationKind: "preview-capture", status: "passed" })
      const session = await Session.create({ kind: "visual-qa", parentID: scope.sessionID, title: "Review" })
      const turn = await startTurn(session.id, project.path)
      const publication = await publishResources(
        scope,
        ["é", "中", "😀"].map((text, i) => ({
          path: `note${i}.txt`,
          mediaType: "text/plain",
          bytes: Buffer.from(text),
        })),
      )
      for (const ref of publication.artifacts) await turn.observe(taskID, { source: "task_artifact_resource", ref })
      await turn.observe(taskID, preview)
      const judgment = { accepted: true, summary: "Reviewed capture" }
      await turn.toolCall("update_visual_qa_judgment", judgment, "Recorded")
      const final = await turn.finish()
      const reviewID = await persistVisualReview({
        taskID,
        sessionID: session.id,
        finalMessageID: final.id,
        goalIDs: [],
        completenessFindings: [],
        review: VisualReviewSchema.parse({
          ...judgment,
          evidence: [{ type: "screenshot", ref: preview, check_ids: ["header"], note: "Header" }],
        }),
      })
      const locator = exactEngineArtifactLocator({ taskID, artifactID: reviewID })
      expect(requireEngineArtifactByLocator({ taskID, locator }).payload).toMatchObject({
        source_artifact_locators: expect.arrayContaining([preview]),
      })
      const resource = publication.artifacts[0]!
      const spec = registerBaselineSpec({
        task_id: taskID,
        scope: "global",
        goal_id: null,
        description: "Visual evidence",
        name: "visual-review",
        unit: "ratio",
        direction: "higher_better",
        target: 1,
        floor: 0,
        weight: 1,
        observation_class: "quality",
        evaluator_kind: "prebuilt",
        evaluator_config: { name: "visual-feedback-verification", scorer_revision: resource.sha256 },
      })
      const execution = createTaskArtifactStoreExecution(scope)
      try {
        const measured = await executeMetrics(
          {
            task_id: taskID,
            iteration: 0,
            selected_evidence_locators: [preview],
            visual_review_artifact_locators: [locator],
          },
          {
            taskArtifacts: execution,
            evidenceReader: { read: (read) => readTaskArtifact({ authority: artifactCatalogAuthority(taskID), read }) },
            subject: {
              identity: {
                resource,
                trial_task_id: taskID,
                canonical_sha256: resource.sha256,
                result: {
                  kind: "live_observation",
                  tree_sha256: resource.snapshot.manifest_sha256,
                  time_observed: Date.now(),
                },
              },
              workspace: async () => ({ status: "available", directory: project.path }),
            },
          },
        )
        expect(measured.results).toMatchObject([{ metric_spec_id: spec.id, raw_value: 1, evidence_fresh: true }])
      } finally {
        await execution.close()
      }
    },
  })
}, 90000)
