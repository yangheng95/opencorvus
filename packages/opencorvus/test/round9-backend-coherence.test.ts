import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { executionLifecycleOrderKey } from "../src/session/status"
import { Identifier } from "../src/id/id"
import { ensureMissionSession } from "../src/mission/session"
import { missionRecord } from "../src/mission/projection"
import { persistEstablishedTask } from "./fixture/engine-task"
import { prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { EngineService } from "../src/task-api"
import { ProtocolStore } from "../src/protocol/store"
import { File } from "../src/file"
import { AttachmentStore } from "../src/storage/attachment-store"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"

afterAll(resetMemoryDatabase)

const model = { providerID: "deepseek", modelID: "deepseek-flash" }
const packageRoot = path.resolve(import.meta.dir, "..")

function isolatedCli() {
  const base = currentTestChildEnvironment({ NO_COLOR: "1" })
  const root = mkdtempSync(path.join(base.OPENCORVUS_TEST_PROCESS_ROOT!, "r9-cli-"))
  const env = { ...base, OPENCORVUS_HOME: root }
  function run(args: string[], cwd: string) {
    const child = Bun.spawnSync(
      [
        process.execPath,
        "--tsconfig-override=" + path.join(packageRoot, "tsconfig.json"),
        path.join(packageRoot, "src/index.ts"),
        ...args,
      ],
      {
        cwd,
        env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: 30_000,
      },
    )
    return {
      exit: child.exitCode,
      stdout: child.stdout.toString(),
      stderr: child.stderr.toString(),
    }
  }
  return { root, run }
}

describe("Round 9 backend coherence contracts (R9-01, R9-04, R9-05)", () => {
  test("R9-01: operator-stopped Mission and child Task project latestTurnStopped=true and latestTurnFailed=false in attention lane, distinct from execution failure", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const mission = await ensureMissionSession({
          missionID: "r9-mission-stop",
          defaultCwd: project.path,
          productPillar: "code",
          heldExpertSquadIDs: ["base"],
        })
        let now = Date.now()

        async function recordTurn(
          sessionID: string,
          outcome: "ok" | "stopped" | "failed",
        ) {
          const parentID = Identifier.ascending("message")
          const agent = sessionID === mission.id ? "mission" : "coding"
          await Session.updateMessage({
            sessionID,
            role: "user",
            id: parentID,
            author: "user",
            agent,
            time: { created: ++now },
            model,
          })
          await Session.updateMessage({
            sessionID,
            id: Identifier.ascending("message"),
            parentID,
            acceptedInputMessageIDs: [parentID],
            role: "assistant",
            agent,
            author: agent,
            ...model,
            time: { created: ++now, completed: ++now },
            finish: outcome === "ok" ? "stop" : "error",
            error:
              outcome === "stopped"
                ? { name: "MessageAbortedError", data: { message: "Operator stopped Mission" } }
                : outcome === "failed"
                  ? { name: "UnknownError", data: { message: "Model execution failed" } }
                  : undefined,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          })
        }

        // Create and settle a healthy child task so Mission enters review first
        const taskID = Identifier.ascending("task")
        const childSession = Session.prepareRootNext({ kind: "root", directory: project.path, title: "Inspect metrics" })
        const projectID = Instance.project.id
        const packageRevision = {
          scope: "built_in" as const,
          projectID: null,
          namespace: "builtin",
          id: "base",
          version: "2026.08.06.1",
          packageDigest: "b".repeat(64),
        }
        persistEstablishedTask({
          taskID,
          rootSession: childSession,
          now,
          projectID,
          title: "Inspect metrics",
          request: "Check p95 latency",
          productPillar: "code",
          source: "mission",
          metadata: { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } },
          packageRevision,
          executionCapsuleBinding: await prepareDirectoryTaskBinding({
            taskID,
            projectID,
            rootDirectory: project.path,
            mode: "native",
            packageRevisionSHA256: packageRevision.packageDigest,
            timeCreated: now,
          }),
        })
        const childOrchestrator = await Session.createNext({
          directory: project.path,
          parentID: childSession.id,
          kind: "orchestrator",
          title: "Agent: Inspect metrics",
        })
        async function recordChildOccurrence(outcome: "ok" | "stopped" | "failed") {
          const inputID = Identifier.ascending("message")
          await Session.updateMessage({
            sessionID: childOrchestrator.id,
            role: "user",
            id: inputID,
            author: "orchestrator",
            agent: "orchestrator",
            time: { created: ++now },
            model,
          })
          await ProtocolStore.appendEvent({
            kind: "event",
            type: "agent.execution.lifecycle",
            aggregate: "task",
            aggregate_id: taskID,
            task_id: null,
            session_id: childOrchestrator.id,
            source: "r9-test",
            emitted_at: ++now,
            order_key: executionLifecycleOrderKey(childOrchestrator.id, inputID),
            payload: {
              inputMessageID: inputID,
              status: {
                type: "terminal",
                reason: outcome === "ok" ? "completed" : outcome === "stopped" ? "aborted" : "error",
                ...(outcome === "stopped"
                  ? { error: "Operator stopped Task" }
                  : outcome === "failed"
                    ? { error: "Model execution failed" }
                    : {}),
              },
            },
          })
        }
        await recordChildOccurrence("ok")
        await EngineService.cancelTask(taskID, {
          origin: {
            actor: "user",
            source: "task.cancel",
            requestID: taskID + ":idle",
            surface: "api",
            reason: "Settle child task",
          },
        })
        await recordTurn(mission.id, "ok")
        expect(missionRecord(mission)).toMatchObject({
          boardLane: "review",
          latestTurnFailed: false,
          latestTurnStopped: false,
          tasks: [{ id: taskID, latestTurnFailed: false, latestTurnStopped: false, activityStatus: "inactive" }],
        })

        // Operator stops second turn on Mission -> attention lane, latestTurnStopped=true, latestTurnFailed=false
        await recordTurn(mission.id, "stopped")
        expect(missionRecord(mission)).toMatchObject({
          boardLane: "attention",
          latestTurnFailed: false,
          latestTurnStopped: true,
          tasks: [{ id: taskID, latestTurnFailed: false, latestTurnStopped: false }],
        })

        // Subsequent clean Mission turn clears stopped flag back to review
        await recordTurn(mission.id, "ok")
        expect(missionRecord(mission)).toMatchObject({
          boardLane: "review",
          latestTurnFailed: false,
          latestTurnStopped: false,
        })

        // Child task aborted -> attention lane with child latestTurnStopped=true and latestTurnFailed=false
        await recordChildOccurrence("stopped")
        expect(missionRecord(mission)).toMatchObject({
          boardLane: "attention",
          latestTurnFailed: false,
          latestTurnStopped: false,
          tasks: [{ id: taskID, latestTurnFailed: false, latestTurnStopped: true, activityStatus: "inactive" }],
        })

        // Real execution failure on Mission -> attention lane with latestTurnFailed=true, latestTurnStopped=false
        await recordTurn(mission.id, "failed")
        expect(missionRecord(mission)).toMatchObject({
          boardLane: "attention",
          latestTurnFailed: true,
          latestTurnStopped: false,
        })
      },
    })
  }, 60_000)

  test("R9-04: project and attachment .svg files read as UTF-8 XML text with image/svg+xml MIME and support editable writeText while .svgz remains base64 binary image", async () => {
    await using project = await memoryProject("r9-svg-text-contract")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const svgPath = "docs/diagram.svg"
        const originalSvg = [
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 60">',
          '  <rect width="200" height="60" rx="8" fill="#1e293b"/>',
          '  <text x="20" y="36" fill="#ffffff">Ingest</text>',
          '  <text x="110" y="36" fill="#ffffff">Engine</text>',
          "</svg>",
          "",
        ].join("\n")
        await fs.mkdir(path.join(project.path, "docs"), { recursive: true })
        await fs.writeFile(path.join(project.path, svgPath), originalSvg, "utf8")

        const loaded = await File.read(svgPath, { includeDiff: false })
        expect(loaded).toEqual({
          type: "text",
          content: originalSvg,
          mimeType: "image/svg+xml",
          revision: expect.any(String),
          resourceID: expect.any(String),
        })

        const updatedSvg = originalSvg.replace("Engine", "Relay")
        const saved = await File.writeText(svgPath, updatedSvg, loaded.revision!)
        expect(saved).toEqual({
          type: "text",
          content: updatedSvg,
          mimeType: "image/svg+xml",
          revision: expect.any(String),
          resourceID: loaded.resourceID,
        })
        expect(await fs.readFile(path.join(project.path, svgPath), "utf8")).toBe(updatedSvg)

        // Attachment SVG also exposes canonical text content with image/svg+xml
        const reference = await AttachmentStore.write(
          Instance.project.id,
          Buffer.from(originalSvg, "utf8"),
          "image/svg+xml",
          "vector.svg",
        )
        const located = AttachmentStore.nameFromUrl(reference.url)!
        const absolute = AttachmentStore.resolveAbsolute(located.projectID, located.name)!
        expect(await File.readSource(absolute)).toEqual({
          type: "text",
          content: originalSvg,
          mimeType: "image/svg+xml",
        })

        // Compressed .svgz stays base64 encoded binary image
        const svgzBytes = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00])
        await fs.writeFile(path.join(project.path, "docs/compressed.svgz"), svgzBytes)
        const loadedSvgz = await File.read("docs/compressed.svgz", { includeDiff: false })
        expect(loadedSvgz).toEqual({
          type: "text",
          content: svgzBytes.toString("base64"),
          encoding: "base64",
          mimeType: "image/svg+xml",
        })
      },
    })
  }, 30_000)

  test("R9-05: CLI models distinguishes known disconnected, disabled, and nonexistent providers", () => {
    const { root, run } = isolatedCli()
    const workspace = mkdtempSync(path.join(path.dirname(root), "r9-models-"))

    // Known provider in catalog without credentials -> explicit not connected message with catalog model count
    const disconnected = run(["models", "mistral"], workspace)
    expect(disconnected.exit, disconnected.stderr).toBe(1)
    expect(disconnected.stderr).toMatch(/Provider is not connected: mistral \(\d+ catalog models? available/)

    // Nonexistent provider ID -> explicit Provider not found
    const nonexistent = run(["models", "r9-unknown-provider"], workspace)
    expect(nonexistent.exit, nonexistent.stderr).toBe(1)
    expect(nonexistent.stderr).toContain("Provider not found: r9-unknown-provider")

    // Provider disabled by project config -> explicit Provider is disabled
    mkdirSync(path.join(workspace, ".opencorvus"), { recursive: true })
    writeFileSync(
      path.join(workspace, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify({ disabled_providers: ["mistral"] }, null, 2),
      "utf8",
    )
    const disabled = run(["models", "mistral"], workspace)
    expect(disabled.exit, disabled.stderr).toBe(1)
    expect(disabled.stderr).toContain("Provider is disabled: mistral")
  }, 60_000)
})
