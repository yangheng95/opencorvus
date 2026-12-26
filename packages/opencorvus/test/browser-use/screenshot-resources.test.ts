import { PNG } from "pngjs"
import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { BrowserObserveParamsSchema } from "@/browser-use/protocol"
import { BrowserRuntimeHost } from "@/browser-use/runtime-host"
import { BrowserUseService } from "@/browser-use/service"
import { parseBrowserScreenshotMetadata, resolveBrowserScreenshotAttachment } from "@/browser-use/screenshot"
import { prepareBuildEvidence } from "@/build/agent"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { publishFrontendResearchArtifactResources } from "@/research/frontend-research-resources"
import { ResearchEvidenceRefSchema } from "@/research/schema"
import { Session } from "@/session"
import { readTaskArtifactRef } from "@/task-artifact/store"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "../fixture/engine-git"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

const png = PNG.sync.write(new PNG({ width: 1, height: 1, fill: true }))
const url = "http://127.0.0.1:4173/catalog"

async function observe() {
  const host = new class extends BrowserRuntimeHost {
    override async request() {
      return {
        session_id: "bs_research", tab_id: "tab", url, title: "Catalog", active: true,
        text_status: "read", text: "Products", truncated: false,
        screenshot: { dataBase64: png.toString("base64"), mimeType: "image/png", width: 1, height: 1, url },
      }
    }
  }()
  host.registerSessionOwnership("bs_research", "owner", "session:owner", { mode: "isolated" })
  try {
    return await new BrowserUseService(host).observe("owner",
      BrowserObserveParamsSchema.parse({ session_id: "bs_research", mode: "text", screenshot: true }))
  } finally {
    await host.dispose()
  }
}

async function record(sessionID: string, metadata: Record<string, unknown>[]) {
  const now = Date.now()
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "worker",
    time: { created: now }, model: { providerID: "local", modelID: "test" },
  })
  const message = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID, role: "assistant", author: "worker", agent: "worker",
    modelID: "test", providerID: "local", parentID: user.id, time: { created: now },
    path: { cwd: Instance.directory, root: Instance.directory }, cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  for (const [index, item] of metadata.entries()) {
    await Session.updatePart({
      id: Identifier.ascending("part"), sessionID, messageID: message.id,
      type: "tool", tool: "browser_observe", callID: "observe_" + index,
      state: {
        status: "completed", title: "Observe", input: {}, metadata: item,
        output: "Catalog", time: { start: now, end: now + 1 },
      },
    })
  }
  if (message.role !== "assistant") throw new Error("Expected screenshot assistant")
  await Session.updateMessage({ ...message, time: { created: now, completed: now + 2 }, finish: "stop" })
}

test("Browser Use metadata survives Session persistence, frontend research publication and build retry", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Research" }, prepareDirectoryTaskBinding)
    const session = await Session.create({ kind: "frontend-research", title: "Catalog" })
    const result = await observe()
    const shot = parseBrowserScreenshotMetadata(result.metadata)!
    expect(shot).toMatchObject({
      mime: "image/png", attachmentUrl: result.attachments![0]!.url, bytes: png.length,
      width: 1, height: 1, url, title: "Catalog", fullPage: false,
    })
    await record(session.id, [{ browser: { url } }, result.metadata, result.metadata])
    const root = ProjectRuntimePaths.taskRoot(project.path, taskID)
    await fs.mkdir(root, { recursive: true })
    const bundle = {
      full_markdown_path: path.join(root, "research.md"),
      evidence_json_path: path.join(root, "evidence.json"),
      citation_map_path: path.join(root, "citations.json"),
    }
    for (const file of Object.values(bundle)) await fs.writeFile(file, "{}")
    const brief = { bundle, evidence_index: [ResearchEvidenceRefSchema.parse({
      id: "E1", kind: "web", pointer: shot.attachmentUrl, title: "Catalog", retrieved_at: new Date().toISOString(),
      reliability: "primary", excerpt: "Products",
    })] }
    const publish = () => publishFrontendResearchArtifactResources({
      projectID, projectDirectory: project.path, taskID, sessionID: session.id, brief,
    })
    const { visualEvidence, publication, authority } = await publish()
    if (!shot.sha) throw new Error("Expected screenshot digest")
    expect(visualEvidence).toEqual([{
      resource_index: 3, attachment_url: shot.attachmentUrl, evidence_ids: ["E1"],
      page_url: url, page_title: "Catalog",
      screenshot: { mime_type: "image/png", width: 1, height: 1, sha256: shot.sha },
    }])
    const ref = publication.artifacts[visualEvidence[0]!.resource_index]!
    expect(Buffer.from(await readTaskArtifactRef({ ...authority, ref }))).toEqual(Buffer.from(png))
    const build = await Session.create({ kind: "build", title: "Build retry" })
    await record(build.id, [result.metadata])
    const retry = { projectID, worktreeDir: project.path, ownsWorktree: true, retrySessionID: build.id, attachmentRefs: [shot.attachmentUrl] }
    const staged = await prepareBuildEvidence(retry)
    expect(await fs.readFile(staged.staged[0]!.absPath)).toEqual(png)
    await record(session.id, [{ browser: { screenshot: { ...shot, mime: "text/plain" } } }])
    await expect(publish()).rejects.toMatchObject({ data: { code: "BROWSER_SCREENSHOT_METADATA_INVALID" } })
    await record(build.id, [{ browser: { screenshot: { ...shot, width: 2 } } }])
    await expect(prepareBuildEvidence(retry)).rejects.toMatchObject({ data: { code: "BROWSER_SCREENSHOT_ATTACHMENT_INVALID" } })
    await expect(resolveBrowserScreenshotAttachment("another-project", shot)).rejects.toMatchObject({
      data: { code: "BROWSER_SCREENSHOT_ATTACHMENT_INVALID" },
    })
  } })
})
