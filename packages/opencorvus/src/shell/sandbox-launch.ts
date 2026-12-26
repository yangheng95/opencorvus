import path from "node:path"
import { Global } from "@/global"
import { Sandbox } from "@/sandbox"
import { Filesystem } from "@/util/filesystem"
import { createBashNetwork } from "@/tool/bash-network"
import type { ToolExecutionDeadline } from "@/tool/execution-deadline"
import {
  detectPersistentShellFlavor,
  POWERSHELL_UTF8,
  WINDOWS_POSIX_UTF8,
} from "@/shell/persistent-shell"

/** Prepare one launch. The process owner keeps the network lease through physical exit. */
export async function prepareSandboxLaunch(input: {
  policy: ReturnType<typeof Sandbox.resolvePolicy>
  shell: string
  command: string
  cwd: string
  childEnv: NodeJS.ProcessEnv
  task: boolean
  deadline: ToolExecutionDeadline
  parsedWriteRedirectTargets: readonly string[]
  sandboxEscalated?: boolean
  persistent?: boolean
  tty?: boolean
}) {
  const { policy: baseSandboxPolicy, shell, command, cwd, childEnv, task, deadline,
    parsedWriteRedirectTargets, sandboxEscalated, persistent, tty } = input
  const executionCapsuleActive =
    task && Boolean(process.env.OPENCORVUS_EXECUTION_CAPSULE_DESCRIPTOR?.trim())
  const sandboxPolicy = sandboxEscalated
    ? Sandbox.SandboxPolicySchema.parse({
        ...baseSandboxPolicy,
        mode: "full-access",
        allowNetwork: true,
      })
    : baseSandboxPolicy
  const sandboxFingerprint = Sandbox.policyFingerprint(sandboxPolicy, { executionCapsuleActive })
  const detectedSandboxBackend =
    sandboxPolicy.mode === "full-access" || executionCapsuleActive ? undefined : Sandbox.detectBackend()
  const network = createBashNetwork(
    sandboxPolicy,
    detectedSandboxBackend,
    executionCapsuleActive,
    childEnv,
    deadline,
  )
  const { acquireResources, closeAfterFailure } = network
  // The PTY backend cannot apply either Windows token profile. Reject before opening a proxy.
  if (tty && detectedSandboxBackend?.backend === "windows-restricted-token") {
    throw new Sandbox.SandboxUnavailableError(
      sandboxPolicy.mode,
      detectedSandboxBackend,
      "Windows restricted-token commands require supervised pipes. Use a foreground, background or persistent shell.",
    )
  }
  const degradedShellOnHost =
    sandboxPolicy.mode !== "full-access" &&
    !executionCapsuleActive &&
    Sandbox.describeEnforcement(sandboxPolicy, detectedSandboxBackend).degradedShellOnHost
  if (degradedShellOnHost && parsedWriteRedirectTargets.length > 0) {
    for (const rawTarget of parsedWriteRedirectTargets) {
      if (!rawTarget || /[`$]/.test(rawTarget)) continue
      const expandedTarget = Filesystem.windowsPath(Filesystem.expandHomePrefix(rawTarget, Global.Path.home))
      const resolvedTarget = path.isAbsolute(expandedTarget)
        ? path.resolve(expandedTarget)
        : path.resolve(cwd, expandedTarget)
      Sandbox.assertFileWriteAllowed(sandboxPolicy, resolvedTarget)
    }
  }
  deadline.refresh().throwIfAborted()

  if (!persistent) await acquireResources()
  const shellFlavor = detectPersistentShellFlavor(shell)
  const runnableCommand =
    !persistent && shellFlavor === "powershell"
      ? `${POWERSHELL_UTF8}\n${command}`
      : !persistent && process.platform === "win32" && shellFlavor === "posix"
        ? `${WINDOWS_POSIX_UTF8}\n${command}`
        : command
  let sandboxWrapped: ReturnType<typeof Sandbox.wrapShellCommand> | undefined
  if (!persistent && sandboxPolicy.mode !== "full-access") {
    try {
      sandboxWrapped = Sandbox.wrapShellCommand({
        shell,
        command: runnableCommand,
        policy: sandboxPolicy,
        backend: detectedSandboxBackend,
        executionCapsuleActive,
        proxyPort: network.proxy?.port,
        proxyBridge: network.bridge
          ? {
              hostSocketPath: network.bridge.socketPath,
              containerSocketPath: network.bridge.containerSocketPath,
            }
          : undefined,
      })
    } catch (error) {
      await closeAfterFailure(error)
      throw error
    }
  }
  const effectiveCommand =
    sandboxWrapped &&
    sandboxWrapped.sandboxed &&
    sandboxWrapped.backend !== "execution-capsule" &&
    sandboxWrapped.backend !== "windows-restricted-token"
      ? Sandbox.toPosixShellCommand(sandboxWrapped)
      : runnableCommand
  if (deadline.refresh().aborted) {
    await closeAfterFailure(deadline.signal.reason)
    throw deadline.signal.reason
  }
  return { sandboxPolicy, sandboxFingerprint, executionCapsuleActive, detectedSandboxBackend,
    network, effectiveCommand, sandboxWrapped }
}
