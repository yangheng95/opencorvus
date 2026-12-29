import { awaitWithAbort } from "@/util/abort"
import { createOpenCorvusClient, type OpenCorvusClient } from "@opencorvus-ai/sdk"
import { stat } from "node:fs/promises"
import { t } from "../interactive/i18n"
import { CliInputError } from "../error"
import { attach, attachBaseUrl, attachDirectory } from "../cmd/attach"
import { inProcessRunClientOptions } from "../cmd/run-client"

export type Target = {
  directory: string
  remote: boolean
  host?: string
  sdk: OpenCorvusClient
  at(directory: string): Target
}

function bind(directory: string, host: string | undefined, create: (directory: string) => OpenCorvusClient) {
  const targets = new Map<string, Target>()
  function at(directory: string): Target {
    let target = targets.get(directory)
    if (!target) {
      target = { directory, host, remote: host !== undefined, sdk: create(directory), at }
      targets.set(directory, target)
    }
    return target
  }
  return at(directory)
}

export async function withTarget<T>(
  args: { attach?: string; url?: string; dir?: string },
  execute: (target: Target) => Promise<T>,
  context: "runtime" | "identity" = "runtime",
  options?: { persistRegistration?: boolean },
) {
  const directory = attachDirectory(args.dir)
  const url = args.attach ?? args.url
  if (url !== undefined) return execute(bind(directory, attachBaseUrl(url), (dir) => attach({ url, dir }).client))
  if (!(await stat(directory).catch(() => undefined))?.isDirectory())
    throw new CliInputError({ message: t("invalidDir", { path: directory }) })
  const { bootstrap } = await import("../bootstrap")
  const { createInProcessFetch } = await import("@/server/in-process-client")
  return bootstrap(
    directory,
    () =>
      execute(
        bind(directory, undefined, (dir) =>
          createOpenCorvusClient(inProcessRunClientOptions(dir, createInProcessFetch())),
        ),
      ),
    context,
    options,
  )
}

/** Cancellation belongs to the turn. Bound only the subsequent join of
 * the interruption, event drain and (for local targets) runtime handoff. */
export async function joinTarget<T>(
  target: Promise<T>,
  signal: AbortSignal,
  uncertain: () => unknown,
  graceMs = 15_000,
) {
  const settlement = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = () => {
    timer = setTimeout(() => settlement.abort(uncertain()), graceMs)
  }
  if (signal.aborted) cancel()
  else signal.addEventListener("abort", cancel, { once: true })
  try {
    return await awaitWithAbort(target, settlement.signal)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", cancel)
  }
}
