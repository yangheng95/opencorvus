import { ADAPTER_HINT, bootstrapChannelRuntime } from "./bootstrap"
import { applyBundledEnv } from "./bundled-env"
import { resolveRuntimeConfig } from "./runtime-config"

const bundled = await applyBundledEnv()
if (bundled.expired) {
  console.warn(
    `[ChannelRuntime] Bundled env expired at ${bundled.expireAt}. Configure your own packages/channel-runtime/.env to continue.`,
  )
} else if (bundled.enabled) {
  console.log(
    `[ChannelRuntime] Bundled env active until ${bundled.expireAt} (applied ${bundled.applied}, user overrides ${bundled.skipped}).`,
  )
} else if (bundled.reason === "invalid_bundle") {
  console.warn(`[ChannelRuntime] Refused invalid bundled env file: ${bundled.file}`)
  for (const invalid of bundled.invalidLines ?? []) {
    console.warn(`[ChannelRuntime]   line ${invalid.line}: ${invalid.reason}`)
  }
}

// Only a server launched by this process inherits its configuration.
if (!process.env.OPENCORVUS_CHANNEL_SERVER_URL?.trim()) {
  const { config, profile } = resolveRuntimeConfig(
    process.env.OPENCORVUS_CONFIG_CONTENT,
    process.env.OPENCORVUS_CHANNEL_PERMISSION_PROFILE,
  )
  if (profile !== "passthrough") process.env.OPENCORVUS_CONFIG_CONTENT = JSON.stringify(config)
  console.log(`[ChannelRuntime] Local server permission profile: ${profile}`)
}

// One composition root, shared with the in-process runtime OpenCorvus starts.
const { runtime, adapterNames } = await bootstrapChannelRuntime({
  env: process.env,
  onDiagnostic: (message) => console.log(`[ChannelRuntime] ${message}`),
})

if (adapterNames.length === 0) {
  console.error(`No chat channel configured. ${ADAPTER_HINT}`)
  process.exit(1)
}
console.log(`[ChannelRuntime] Registered chat channels: ${adapterNames.join(", ")}`)

let stopping = false
const shutdown = (signal: NodeJS.Signals) => {
  if (stopping) return
  stopping = true
  console.log(`[ChannelRuntime] Received ${signal}, stopping...`)
  runtime.stop().then(
    () => process.exit(0),
    (err) => {
      console.error("[ChannelRuntime] stop failed:", err)
      process.exitCode = 1
      stopping = false
    },
  )
}
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)

const receipt = await runtime.start().catch((error) => {
  if (!stopping) throw error
})
if (receipt && !stopping) {
  console.log(`Channel runtime is running: ${receipt.channels.join(", ")}`)

  // Auto-inject test prompt if TEST_PROMPT env var is set
  if (process.env.TEST_PROMPT) {
    const channel = process.env.SLACK_CHANNEL_ID?.trim()
    if (!channel) {
      console.warn("[Test] TEST_PROMPT is set but SLACK_CHANNEL_ID is missing; skipping injectPrompt")
    } else {
      console.log(`[Test] Injecting prompt into channel ${channel}`)
      runtime
        .injectPrompt("slack", channel, process.env.TEST_PROMPT)
        .catch((err) => console.error("[Test] injectPrompt failed:", err))
    }
  }
}
