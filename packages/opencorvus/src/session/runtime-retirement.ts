import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { Instance } from "@/project/instance"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import type { ExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { joinAll } from "@/util/queue"

export type SessionRuntimeOwner = {
  readonly id: string
  readonly directory: string
}

/**
 * Single-source retirement for all live execution runtimes bound to one or more
 * sessions when archived or closed (background processes, persistent shells,
 * running child subagents, host MCP runtimes, isolated browser sessions, and
 * computer-use sessions).
 */
export async function retireSessionExecutionRuntimes(
  owners: readonly SessionRuntimeOwner[],
  options: {
    readonly reason: string
    readonly cancellation?: Partial<ExecutionCancellationOrigin>
    readonly signal?: AbortSignal
  },
): Promise<void> {
  if (owners.length === 0) return
  options.signal?.throwIfAborted()
  const uniqueOwners = [...new Map(owners.map((owner) => [owner.id, owner])).values()]
  await joinAll(
    [...Map.groupBy(uniqueOwners, (owner) => owner.directory)].map(([directory, sessions]) =>
      Instance.tryProvideActive({
        directory,
        signal: options.signal,
        fn: async () => {
          const [{ getBrowserUseService }, { getComputerUseService }] = await Promise.all([
            import("@/browser-use/service"),
            import("@/computer-use/service"),
          ])
          options.signal?.throwIfAborted()
          await joinAll(
            sessions.map(async ({ id }) => {
              await Promise.allSettled([
                BackgroundProcessRegistry.disposeSession(id, directory),
                PersistentShellRegistry.disposeSession(id, options.reason, directory),
                SubagentRuntime.cancelRunningManagedRunsForParent({
                  parentSessionID: id,
                  reason: options.reason,
                  cancellation: options.cancellation,
                }),
                HostSessionMcpRuntime.dispose(id),
                getBrowserUseService().disposeConversation(id),
                getComputerUseService().disposeConversation(id),
              ])
            }),
          )
        },
      }),
    ),
  )
}
