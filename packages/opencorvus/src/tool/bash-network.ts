import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Sandbox, type BwrapProxyBridge, type SandboxNetworkProxy } from "@/sandbox"
import type { ToolExecutionDeadline } from "./execution-deadline"
export function createBashNetwork(
  sandboxPolicy: ReturnType<typeof Sandbox.resolvePolicy>,
  detectedSandboxBackend: ReturnType<typeof Sandbox.detectBackend> | undefined,
  executionCapsuleActive: boolean,
  childEnv: NodeJS.ProcessEnv,
  deadline: ToolExecutionDeadline,
) {
  let sandboxProxy: SandboxNetworkProxy | undefined
  let bwrapProxyBridge: BwrapProxyBridge | undefined
  const closeSandboxNetwork = async () => {
    const errors: unknown[] = []
    if (bwrapProxyBridge) {
      try {
        await bwrapProxyBridge.close()
      } catch (error) {
        errors.push(error)
      }
      bwrapProxyBridge = undefined
    }
    if (sandboxProxy) {
      try {
        await sandboxProxy.close()
      } catch (error) {
        errors.push(error)
      }
      sandboxProxy = undefined
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, "Failed to close sandbox network proxy resources")
  }
  const closeAfterFailure = async (cause: unknown) => {
    try {
      await closeSandboxNetwork()
    } catch (error) {
      throw new AggregateError([cause, error], `${String(cause)}. Sandbox cleanup failed: ${String(error)}`, { cause })
    }
  }

  const acquireResources = async () => {
    deadline.refresh().throwIfAborted()
    if (
      !sandboxPolicy.allowNetwork &&
      (sandboxPolicy.mode === "full-access" ||
        sandboxPolicy.allowedDomains.length > 0 ||
        !detectedSandboxBackend?.networkIsolation) &&
      !executionCapsuleActive
    ) {
      sandboxProxy = await Sandbox.startSandboxNetworkProxy({
        allowedDomains: sandboxPolicy.allowedDomains,
      })
      if (sandboxPolicy.mode !== "full-access" && detectedSandboxBackend?.backend === "bubblewrap") {
        try {
          bwrapProxyBridge = await Sandbox.startBwrapProxyBridge({
            targetPort: sandboxProxy.port,
          })
        } catch (error) {
          await closeAfterFailure(error)
          throw error
        }
      } else {
        Object.assign(childEnv, sandboxProxy.proxyEnv())
      }
    }
    return closeSandboxNetwork
  }
  async function disposeBackground(dispose: () => Promise<number>) {
    const [process] = await Promise.allSettled([Promise.resolve().then(dispose)])
    const [network] = await Promise.allSettled([closeSandboxNetwork()])
    if (process.status === "fulfilled" && network.status === "fulfilled") return process.value
    if (process.status === "fulfilled" && network.status === "rejected") {
      throw new AggregateError([network.reason], `Bash background network cleanup failed after exit ${process.value}`, {
        cause: network.reason,
      })
    }
    throw ProcessSupervisor.combineFailures(
      "Bash background disposal failed",
      [process, network].flatMap((result) => (result.status === "rejected" ? [result.reason] : [])),
    )
  }
  return {
    acquireResources,
    closeSandboxNetwork,
    closeAfterFailure,
    disposeBackground,
    get proxy() {
      return sandboxProxy
    },
    get bridge() {
      return bwrapProxyBridge
    },
  }
}
