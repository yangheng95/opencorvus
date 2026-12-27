import { createHash } from "node:crypto"
import { homedir } from "node:os"
import path from "node:path"
import { resolveOpenCorvusRuntimePaths } from "@opencorvus-ai/util/runtime-paths"
import { base, type Serve } from "./adapters/http"
import { ChannelRuntime } from "./core"
import { registerAdapters, ADAPTER_HINT } from "./registry"
import { SlackAdapter } from "./adapters/slack"
import { TelegramAdapter } from "./adapters/telegram"
import { DiscordAdapter } from "./adapters/discord"
import { FeishuAdapter } from "./adapters/feishu"
import { WhatsappAdapter } from "./adapters/whatsapp"
import { GoogleChatAdapter } from "./adapters/googlechat"
import { MSTeamsAdapter } from "./adapters/msteams"
import { LineAdapter } from "./adapters/line"
import { MatrixAdapter } from "./adapters/matrix"
import { MattermostAdapter } from "./adapters/mattermost"
import { SignalAdapter } from "./adapters/signal"
import { WeComAdapter } from "./adapters/wecom"
import { DingTalkAdapter } from "./adapters/dingtalk"
import { applyDashscopeRuntime } from "./dashscope"
import { createConfiguredSTT } from "./stt/setup"
import { VisionPipeline } from "./vision"

export { ADAPTER_HINT }

/**
 * The one composition root of a Channel runtime.
 *
 * There used to be two: this package's own entry assembled environment,
 * providers, adapters and readiness, and OpenCorvus assembled the same thing
 * again by reaching across the workspace into this package's private `src`
 * with relative imports. Two roots meant the supported adapter set, the STT
 * and Vision wiring and the "is anything configured" answer could disagree
 * between an in-process runtime and a spawned one, and the package boundary
 * existed only on paper. Both owners call this instead, and the only thing
 * that varies between them is the environment they hand it.
 */
export type ChannelBootstrapInput = {
  /** The environment this runtime is configured from. */
  env: Record<string, string | undefined>
  /** Emitted for each human-readable step; a host that wants silence omits it. */
  /** The adapter owns startup and shutdown of each supplied listener. */
  serve?: Serve
  onDiagnostic?: (message: string) => void
}

export type ChannelBootstrap = {
  runtime: ChannelRuntime
  /** Adapter names this environment actually configured. */
  adapterNames: string[]
  /** Configuration problems that did not prevent the runtime from starting. */
  diagnostics: ReturnType<typeof registerAdapters>["diagnostics"]
  warnings: string[]
  /** The DashScope runtime this environment resolved, if any. */
  dashscope: { key?: string; baseURL?: string }
}

function matrixSyncStateFile(dataDir: string, projectDir: string | undefined, homeserver: string) {
  const key = createHash("sha256")
    .update(JSON.stringify([projectDir ?? "", base(homeserver)]))
    .digest("hex")
    .slice(0, 24)
  return path.join(dataDir, "channel-state", `matrix-${key}.json`)
}

export function monitorDiffThreshold(raw: string | undefined) {
  const value = raw?.trim() ? Number(raw) : undefined
  return value !== undefined && Number.isFinite(value) ? value : undefined
}

export async function bootstrapChannelRuntime(input: ChannelBootstrapInput): Promise<ChannelBootstrap> {
  const env = Object.freeze({ ...input.env })
  const say = input.onDiagnostic ?? (() => {})

  const paths = resolveOpenCorvusRuntimePaths({
    env: env as NodeJS.ProcessEnv,
    platform: process.platform,
    home: homedir(),
  })
  const dashscope = await applyDashscopeRuntime(paths.data)
  const serverUrl = env.OPENCORVUS_CHANNEL_SERVER_URL?.trim()
  if (serverUrl) say("Attaching to existing OpenCorvus server")

  const runtime = new ChannelRuntime({
    baseUrl: serverUrl,
    dataDirectory: paths.data,
    onDiagnostic: input.onDiagnostic,
    username: env.OPENCORVUS_SERVER_USERNAME,
    password: env.OPENCORVUS_SERVER_PASSWORD,
    directory: env.OPENCORVUS_PROJECT_DIR?.trim(),
    mirrorStdout: env.OPENCORVUS_MIRROR_STDOUT === "1",
    mirrorChannel: env.SLACK_CHANNEL_ID?.trim() || undefined,
    visionDiffThreshold: monitorDiffThreshold(env.OPENCORVUS_MONITOR_DIFF_THRESHOLD),
    debugToolInput: env.OPENCORVUS_CHANNEL_DEBUG_TOOL_INPUT,
    sharedMode: env.OPENCORVUS_SHARED_SESSION_MODE === "1",
    sharedFile: env.OPENCORVUS_SHARED_SESSION_FILE,
  })

  const sttPipeline = await createConfiguredSTT(env, paths.temporary)
  if (sttPipeline) {
    runtime.setSTT(sttPipeline)
    say(`STT provider: ${env.STT_PROVIDER}`)
  } else {
    say("STT disabled (STT_PROVIDER not set)")
  }

  if (dashscope.key) {
    const visionModel = env.OPENCORVUS_VISION_MODEL
    if (visionModel) {
      runtime.setVision(
        new VisionPipeline({
          apiKey: dashscope.key,
          baseURL: dashscope.baseURL,
          model: visionModel,
        }),
      )
      say(`Vision pipeline enabled (model: ${visionModel}, baseURL: ${dashscope.baseURL})`)
    } else {
      say("Vision pipeline disabled (OPENCORVUS_VISION_MODEL not set)")
    }
  }

  const adapters = registerAdapters(runtime, env, {
    slack: (opts) => new SlackAdapter(opts),
    telegram: (opts) => new TelegramAdapter(opts),
    discord: (opts) => new DiscordAdapter(opts),
    feishu: (opts) => new FeishuAdapter({ ...opts, serve: input.serve }),
    whatsapp: (opts) => new WhatsappAdapter({ ...opts, serve: input.serve }),
    googlechat: (opts) => new GoogleChatAdapter({ ...opts, serve: input.serve }),
    msteams: (opts) => new MSTeamsAdapter({ ...opts, serve: input.serve }),
    line: (opts) => new LineAdapter({ ...opts, serve: input.serve }),
    matrix: (opts) =>
      new MatrixAdapter({
        ...opts,
        stateFile: matrixSyncStateFile(paths.data, env.OPENCORVUS_PROJECT_DIR?.trim(), opts.homeserver),
      }),
    mattermost: (opts) => new MattermostAdapter({ ...opts, serve: input.serve }),
    signal: (opts) => new SignalAdapter(opts),
    wecom: (opts) => new WeComAdapter({ ...opts, serve: input.serve }),
    dingtalk: (opts) => new DingTalkAdapter({ ...opts, serve: input.serve }),
  })
  for (const warning of adapters.warns) say(warning)

  return {
    runtime,
    adapterNames: adapters.names,
    diagnostics: adapters.diagnostics,
    warnings: adapters.warns,
    dashscope: { key: dashscope.key, baseURL: dashscope.baseURL },
  }
}
