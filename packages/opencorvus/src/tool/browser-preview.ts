import { verifiedPreviewListener } from "@/browser-preview/live-origins"
import { sleepAbortable } from "@/util/abort"
import z from "zod"
import { persistBrowserPreviewTarget } from "@/browser-preview/persist"
import { deriveBrowserPreviewUrlsFromDevServerCommand } from "@/browser-preview/dev-server-command"
import { extractBrowserPreviewUrlsFromText } from "@/browser-preview/extract"
import { browserPreviewPortError, waitForBrowserPreviewUrlReachable } from "@/browser-preview/liveness"
import { browserPreviewTaskEvidenceRoot } from "@/browser-preview/task-evidence-root"
import { missingBrowserPreviewTarget, resolveBrowserPreviewTarget } from "@/browser-preview/target"
import { canonicalBrowserPreviewUrl } from "@/browser-preview/url-identity"
import { BrowserPreviewViewport, normalizeBrowserPreviewViewports } from "@/browser-preview/viewport"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { BashTool, resolveShellWorkdir } from "./bash"
import { BrowserPreviewToolID } from "./browser-preview-tool-ids"
import { Tool } from "./tool"
import { taskExecutionID } from "./execution-files"

const DEFAULT_PREVIEW_SERVICE_DESCRIPTION = "Start browser preview service"
const DEFAULT_PREVIEW_TARGET_STARTUP_WAIT_MS = 45_000
const PREVIEW_TARGET_DISCOVERY_INTERVAL_MS = 250
const PREVIEW_TARGET_PROBE_SLICE_MS = 1_000

type BrowserPreviewStartupCandidateSource = "explicit" | "process-output" | "command"
type BrowserPreviewStartupCandidate = {
  source: BrowserPreviewStartupCandidateSource
  url: string
  reachable?: boolean
  persistedTargetID?: string
  skipReason?: string
}

export const BrowserPreviewToolParameters = z.object({
  command: z
    .string()
    .min(1)
    .describe(
      "Frontend dev/preview/serve command to keep running in the background, for example `npm run dev -- --host 127.0.0.1 --port 5173`.",
    ),
  workdir: z
    .string()
    .describe("Working directory for the service command. Defaults to the current session directory.")
    .optional(),
  url: z
    .string()
    .min(1)
    .describe(
      "Optional explicit preview URL (Uniform Resource Locator) to save after the service starts, for commands that do not print a local URL.",
    )
    .optional(),
  viewports: BrowserPreviewViewport.array()
    .min(1)
    .describe(
      "Task-scoped preview viewport dimensions to persist with the target. These must come from source evidence or the current deliverable requirements, not global presets.",
    ),
  timeout: z.number().describe("Optional startup readiness wait in milliseconds before this tool returns.").optional(),
  leaseTimeout: z
    .number()
    .describe(
      "Optional runtime limit in milliseconds. Omit for no automatic timeout. Task checkpoints, cancellation and shutdown still stop the service.",
    )
    .optional(),
  description: z.string().describe("Optional concise label for the service startup command.").optional(),
})
export type BrowserPreviewToolParameters = z.infer<typeof BrowserPreviewToolParameters>

const BrowserPreviewToolDescription =
  "Start a temporary frontend preview for the current Task and save its URL for the Preview panel. Task checkpoints stop supervised processes, including this service. A saved URL records a target, not a deployment or a guarantee of availability after completion. Only this tool infers preview URLs from startup output."

const BrowserPreviewToolStaticDefinition = {
  description: BrowserPreviewToolDescription,
  parameters: BrowserPreviewToolParameters,
} as const

export const BrowserPreviewTool = Tool.define(BrowserPreviewToolID, async (initCtx) => {
  const bash = await BashTool.init(initCtx)

  return {
    description: BrowserPreviewToolStaticDefinition.description,
    parameters: BrowserPreviewToolStaticDefinition.parameters,
    async execute(params: BrowserPreviewToolParameters, ctx: Tool.Context) {
      const taskID = taskExecutionID(ctx, "browser_preview")
      const workdir = resolveShellWorkdir(params.workdir)
      const viewports = normalizeBrowserPreviewViewports(params.viewports)

      const explicitUrl = canonicalBrowserPreviewUrl(params.url)
      if (params.url && !explicitUrl) {
        throw new Error(`Invalid browser preview URL: ${params.url}`)
      }
      const portError = explicitUrl && browserPreviewPortError(explicitUrl)
      if (portError) throw new Error(portError)

      const startup = await bash.execute(
        {
          command: params.command,
          workdir,
          timeout: params.timeout,
          leaseTimeout: params.leaseTimeout,
          description: params.description ?? DEFAULT_PREVIEW_SERVICE_DESCRIPTION,
          background: true,
        },
        { ...ctx, extra: { ...ctx.extra, bashDisableDefaultLease: true } },
      )

      const { process_id: processID, pid, refused, exit, background } = startup.metadata
      const lifetime = { maxLeaseMs: params.leaseTimeout ?? null, endsAtTaskCheckpoint: true }
      let explicitUrlPersisted = false
      const startupCandidates: BrowserPreviewStartupCandidate[] = []
      const supervised = () => (processID ? BackgroundProcessRegistry.find(ctx.sessionID, processID) : undefined)
      const isRunning = () => {
        const entry = supervised()
        return (
          !refused &&
          background &&
          typeof pid === "number" &&
          pid > 0 &&
          exit === null &&
          !startup.metadata.termination &&
          entry?.pid === pid &&
          entry.status === "running" &&
          !entry.stopping
        )
      }
      const failedStartup = () => {
        const entry = supervised()
        const failure = {
          code: "preview_startup_failed" as const,
          status: refused
            ? "refused"
            : entry?.stopping
              ? "stopping"
              : (entry?.status ?? (exit !== null ? "exited" : "unavailable")),
          refused,
          exitCode: exit ?? entry?.exitCode ?? null,
          termination: startup.metadata.termination ?? entry?.termination ?? null,
        }
        return {
          title: "Preview service startup failed",
          output: JSON.stringify(
            {
              kind: "browser_preview_service",
              taskID,
              command: params.command,
              pid,
              process_id: processID,
              failure,
              startupCandidates,
              explicitUrlPersisted,
              diagnostics: [startup.output],
            },
            null,
            2,
          ),
          metadata: {
            command: params.command,
            output: startup.metadata.output,
            pid,
            process_id: processID,
            background,
            lifetime,
            listener: undefined,
            targetStatus: "failed" as const,
            targetID: undefined,
            targetUrl: undefined,
            explicitUrlPersisted,
            startupCandidates,
            failure,
            startupTargets: startupCandidates.flatMap((item) =>
              item.persistedTargetID ? [item.persistedTargetID] : [],
            ),
          },
        }
      }
      if (!isRunning()) return failedStartup()
      const inspectProcess = () =>
        processID ? BackgroundProcessRegistry.peekOutput(ctx.sessionID, processID) : undefined
      const targetStartupWaitMs = params.timeout ?? DEFAULT_PREVIEW_TARGET_STARTUP_WAIT_MS
      if (explicitUrl) {
        const reachable = await waitForBrowserPreviewUrlReachable(explicitUrl, {
          signal: ctx.abort,
          timeoutMs: targetStartupWaitMs,
          isRunning,
          taskID,
          cwd: workdir,
        })
        if (!isRunning()) return failedStartup()
        if (reachable) {
          const persisted = await persistBrowserPreviewTarget({
            signal: ctx.abort,
            taskID,
            url: explicitUrl,
            viewports,
          })
          explicitUrlPersisted = true
          startupCandidates.push({
            source: "explicit",
            url: explicitUrl,
            reachable,
            persistedTargetID: persisted.id,
          })
        } else {
          startupCandidates.push({
            source: "explicit",
            url: explicitUrl,
            reachable,
            skipReason: "explicit preview URL was not reachable",
          })
        }
      }
      if (!explicitUrl) {
        startupCandidates.push(
          ...(await waitForProcessOutputPreviewTargets({
            signal: ctx.abort,
            taskID,
            inspectProcess,
            isRunning,
            timeoutMs: targetStartupWaitMs,
            viewports,
            cwd: workdir,
          })),
        )
      } else {
        for (const url of extractBrowserPreviewUrlsFromText(inspectProcess()?.output ?? "")) {
          startupCandidates.push({
            source: "process-output",
            url,
            skipReason: "explicit preview URL owns target selection",
          })
        }
      }
      if (!isRunning()) return failedStartup()
      for (const url of deriveBrowserPreviewUrlsFromDevServerCommand(params.command)) {
        const reason = browserPreviewPortError(url)
        const reachable =
          !reason &&
          (await waitForBrowserPreviewUrlReachable(url, { taskID, cwd: workdir, signal: ctx.abort, isRunning }))
        startupCandidates.push({
          source: "command",
          url,
          reachable,
          skipReason: reason ?? "command-derived URL is diagnostic only; pass url to persist it",
        })
      }

      if (!isRunning()) return failedStartup()
      const startupTargets = startupCandidates
        .filter((item) => item.persistedTargetID)
        .map((item) => ({ id: item.persistedTargetID!, url: item.url, source: item.source }))
      const noStartupTargetDiagnostic = "No browser_preview_target was persisted for this service startup."
      const projectRoot = browserPreviewTaskEvidenceRoot(taskID)
      const target =
        startupTargets.length > 0
          ? await resolveBrowserPreviewTarget({
              signal: ctx.abort,
              projectRoot,
              taskID,
            })
          : missingBrowserPreviewTarget({
              projectRoot,
              taskID,
              diagnostics: [noStartupTargetDiagnostic],
            })
      if (!isRunning()) return failedStartup()
      const listener = target.status === "ready" && target.url && pid && startupTargets.some(item =>
        item.id === target.id && new URL(item.url).origin === new URL(target.url!).origin)
        ? verifiedPreviewListener(pid, target.url)
        : undefined
      const payload = {
        kind: "browser_preview_service",
        taskID,
        command: params.command,
        pid,
        process_id: processID,
        lifetime,
        background,
        target: {
          id: target.id,
          status: target.status,
          url: target.url,
          source: target.source,
        },
        explicitUrlPersisted,
        startupCandidates,
        startupTargets,
        diagnostics: [
          ...target.diagnostics,
          ...(startupTargets.length === 0 && !target.diagnostics.includes(noStartupTargetDiagnostic)
            ? [noStartupTargetDiagnostic]
            : []),
          "The saved target can outlive the process. A Task checkpoint stops the service even when the runtime limit is disabled.",
        ],
      }

      return {
        title: target.status === "ready" ? "Preview service started" : "Preview service starting",
        output: JSON.stringify(payload, null, 2),
        metadata: {
          command: params.command,
          output: startup.metadata.output,
          pid: payload.pid,
          listener,
          background: payload.background,
          process_id: payload.process_id,
          lifetime: payload.lifetime,
          targetID: target.id,
          targetUrl: target.url,
          targetStatus: target.status,
          explicitUrlPersisted,
          startupTargets: startupTargets.map((item) => item.id),
          startupCandidates,
        },
      }
    },
  }
})

async function waitForProcessOutputPreviewTargets(input: {
  signal: AbortSignal
  taskID: string
  isRunning: () => boolean
  inspectProcess: () => ReturnType<typeof BackgroundProcessRegistry.peekOutput>
  timeoutMs: number
  viewports: ReturnType<typeof normalizeBrowserPreviewViewports>
  cwd: string
}): Promise<BrowserPreviewStartupCandidate[]> {
  const candidates = new Map<string, BrowserPreviewStartupCandidate>()
  const idleTimeoutMs = Math.max(0, input.timeoutMs)
  let lastOutput = ""
  let lastActivityAt = Date.now()
  while (true) {
    input.signal.throwIfAborted()
    const current = input.inspectProcess()
    if (current?.status !== "running") break
    const currentOutput = current.output
    if (currentOutput !== lastOutput) {
      lastOutput = currentOutput
      lastActivityAt = Date.now()
    }
    let persisted = false
    for (const url of extractBrowserPreviewUrlsFromText(currentOutput)) {
      const reason = browserPreviewPortError(url)
      if (reason) {
        candidates.set(url, { source: "process-output", url, reachable: false, skipReason: reason })
        continue
      }
      const remainingMs = Math.max(1, idleTimeoutMs - (Date.now() - lastActivityAt))
      const reachable = await waitForBrowserPreviewUrlReachable(url, {
        timeoutMs: Math.min(PREVIEW_TARGET_PROBE_SLICE_MS, remainingMs),
        isRunning: input.isRunning,
        taskID: input.taskID,
        cwd: input.cwd,
        signal: input.signal,
      })
      if (!input.isRunning()) return [...candidates.values()]
      if (!reachable) {
        candidates.set(url, {
          source: "process-output",
          url,
          reachable,
          skipReason: "process output preview URL was not reachable",
        })
        continue
      }
      const target = await persistBrowserPreviewTarget({
        signal: input.signal,
        taskID: input.taskID,
        url,
        viewports: input.viewports,
      })
      candidates.set(url, {
        source: "process-output",
        url,
        reachable,
        persistedTargetID: target.id,
      })
      persisted = true
    }
    if (persisted) break
    const remainingMs = idleTimeoutMs - (Date.now() - lastActivityAt)
    if (remainingMs <= 0) break
    await sleepAbortable(Math.min(PREVIEW_TARGET_DISCOVERY_INTERVAL_MS, remainingMs), input.signal)
  }
  return [...candidates.values()]
}
