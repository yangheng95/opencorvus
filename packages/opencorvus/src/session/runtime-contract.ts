import { type RuntimeToolOwner } from "./runtime-tool-owner"
import { type SessionRuntimeContract, validateInstallation, snapshotRuntimeContract } from "./runtime-contract-installation"
export {
  type SessionRuntimeContractKind, type SessionRuntimeSystemProjection, isSessionRuntimeSystemProjection,
  type SessionRuntimeContractIdentity, type ProjectedWorkerRuntimeContract,
  type ProjectedSchedulerRuntimeContract, type SessionRuntimeContract, artifactPackageRevision,
  isProjectedWorkerRuntimeContract, isProjectedSchedulerRuntimeContract,
} from "./runtime-contract-installation"

const contracts = new Map<string, SessionRuntimeContract>()
const wakeWaiters = new Map<string, Set<() => void>>()
const releaseWaiters = new Map<string, Set<() => void>>()
type RuntimeContractUse = {
  active: Set<{ operation: string }>
  closing?: { drained: ReturnType<typeof Promise.withResolvers<void>>; attempt?: Promise<void> }
}

const runtimeContractOwners = new Map<string, RuntimeContractUse>()

function notifyReleasedIfIdle(sessionID: string) {
  if (contracts.has(sessionID) || runtimeContractOwners.has(sessionID)) return
  const waiters = releaseWaiters.get(sessionID)
  if (!waiters) return
  releaseWaiters.delete(sessionID)
  for (const resolve of waiters) resolve()
}

function contractUse(sessionID: string) {
  let use = runtimeContractOwners.get(sessionID)
  if (!use) {
    use = { active: new Set() }
    runtimeContractOwners.set(sessionID, use)
  }
  return use
}

// An installed contract identifies one wake, including after its Session
// returns to standby. Late waiters observe the very same completion.
type RuntimeWake = {
  phase: "staged" | "armed" | "consumed" | "settled"
  completion: ReturnType<typeof Promise.withResolvers<void>>
}
const runtimeWakes = new WeakMap<SessionRuntimeContract, RuntimeWake>()

function installedWake(sessionID: string) {
  const contract = contracts.get(sessionID)
  return contract && runtimeWakes.get(contract)
}

function sameRuntimeToolOwnerOccurrence(
  left: SessionRuntimeContract | undefined,
  right: SessionRuntimeContract,
): boolean {
  if (!left || left.identity.identityKind !== right.identity.identityKind) return false
  if (left.identity.sessionID !== right.identity.sessionID) return false
  if (left.identity.identityKind === "projected-worker" && right.identity.identityKind === "projected-worker") {
    return (
      left.identity.workerTurnDescriptorID === right.identity.workerTurnDescriptorID &&
      left.identity.workerTurnDescriptorHash === right.identity.workerTurnDescriptorHash
    )
  }
  if (left.identity.identityKind !== "projected-scheduler" || right.identity.identityKind !== "projected-scheduler") {
    return false
  }
  if (left.identity.taskIngressID || right.identity.taskIngressID) {
    return (
      left.identity.taskIngressID === right.identity.taskIngressID &&
      left.identity.taskIngressActivationID === right.identity.taskIngressActivationID &&
      left.identity.taskIngressPredecessorID === right.identity.taskIngressPredecessorID
    )
  }
  return Boolean(
    left.identity.inputMessageID &&
      right.identity.inputMessageID &&
      left.identity.inputMessageID === right.identity.inputMessageID,
  )
}

function notifyWake(sessionID: string): void {
  const waiters = wakeWaiters.get(sessionID)
  if (!waiters) return
  for (const wake of [...waiters]) wake()
}

export class SessionRuntimeContractBusyError extends Error {
  constructor(readonly sessionID: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "SessionRuntimeContractBusyError"
  }
}

export namespace SessionRuntimeContractStore {
  export function set(
    sessionID: string,
    contract: SessionRuntimeContract,
    options: { armWake?: boolean } = {},
  ): SessionRuntimeContract {
    const use = runtimeContractOwners.get(sessionID)
    if (use) {
      const reason = use.closing ? "resource closure" : [...use.active].map((claim) => claim.operation).join(", ")
      throw new SessionRuntimeContractBusyError(sessionID, `SessionRuntimeContract cannot change during ${reason} for ${sessionID}`)
    }
    const packageRevision = validateInstallation(sessionID, contract)
    const current = contracts.get(sessionID)
    const currentWake = installedWake(sessionID)
    if (currentWake?.phase === "staged" || currentWake?.phase === "armed") {
      throw new SessionRuntimeContractBusyError(sessionID, `SessionRuntimeContract cannot replace staged or pending Orchestrator wake for ${sessionID}`)
    }
    if (currentWake?.phase === "consumed") {
      throw new SessionRuntimeContractBusyError(sessionID, `SessionRuntimeContract cannot replace unsettled Orchestrator Turn for ${sessionID}`)
    }
    const snapshot = snapshotRuntimeContract(contract, packageRevision)
    const currentResources = current?.resources
    if (currentResources?.mcp && currentResources.mcp !== snapshot.resources?.mcp) {
      throw new SessionRuntimeContractBusyError(
        sessionID,
        `SessionRuntimeContract cannot replace owned MCP resources for ${sessionID}; dispose the installed contract first`,
      )
    }
    if (
      current &&
      sameRuntimeToolOwnerOccurrence(current, snapshot) &&
      currentResources?.tools.owner_revision !== snapshot.resources.tools.owner_revision
    ) {
      throw new Error(
        `SessionRuntimeContract cannot change the exact Tool materializer owner within occurrence ${sessionID}`,
      )
    }
    contracts.set(sessionID, snapshot)
    if (snapshot.identity.contractKind === "orchestrator-wake" && snapshot.runOnce) {
      const completion = Promise.withResolvers<void>()
      // A failed delivery may precede the first waiter or be cleared before
      // the caller can attach. Keep the original rejection observable.
      void completion.promise.catch(() => undefined)
      runtimeWakes.set(snapshot, { phase: "staged", completion })
      if (options.armWake !== false) armPendingWake(sessionID, snapshot)
    }
    return snapshot
  }

  export function get(sessionID: string): SessionRuntimeContract | undefined {
    return contracts.get(sessionID)
  }

  export function isOccupied(sessionID: string): boolean {
    return contracts.has(sessionID) || runtimeContractOwners.has(sessionID)
  }

  export function whenReleased(sessionID: string): Promise<void> {
    if (!isOccupied(sessionID)) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let waiters = releaseWaiters.get(sessionID)
      if (!waiters) {
        waiters = new Set()
        releaseWaiters.set(sessionID, waiters)
      }
      waiters.add(resolve)
    })
  }

  /** A prior close can fail after its connection has stopped accepting work.
   * The next execution joins or retries that cleanup before using the Session. */
  export async function prepareForUse(sessionID: string) {
    const use = runtimeContractOwners.get(sessionID)
    if (use?.closing) {
      if (use.active.size) {
        throw new SessionRuntimeContractBusyError(sessionID, `SessionRuntimeContract is closing for ${sessionID}`)
      }
      try {
        await dispose(sessionID)
      } catch (cause) {
        throw new SessionRuntimeContractBusyError(sessionID, `SessionRuntimeContract cleanup failed for ${sessionID}`, { cause })
      }
    }
    return get(sessionID)
  }

  /** Reserve the Session while a new scheduler resolves its Turn, before it can install a contract. */
  export async function claimOrchestratorPreparation(sessionID: string): Promise<Disposable> {
    await prepareForUse(sessionID)
    if (contracts.has(sessionID) || runtimeContractOwners.has(sessionID)) {
      throw new SessionRuntimeContractBusyError(sessionID, `Orchestrator already owns Session ${sessionID}`)
    }
    return claimOperation(sessionID, undefined, "Orchestrator preparation")
  }

  /** Close only the installation captured by the caller. Keep it reserved
   * until existing uses drain and the connection owner actually closes. */
  export function dispose(sessionID: string, expected = contracts.get(sessionID)): Promise<void> {
    if (!expected || contracts.get(sessionID) !== expected) return Promise.resolve()
    const use = contractUse(sessionID)
    use.closing ??= { drained: Promise.withResolvers<void>() }
    const closing = use.closing
    if (!use.active.size) closing.drained.resolve()
    closing.attempt ??= closing.drained.promise.then(async () => {
      try {
        await expected.resources.mcp.close()
      } catch (error) {
        // The connection owner is already closed to new work, but its
        // outstanding cleanup is retryable by the same installation.
        closing.attempt = undefined
        failConsumedWake(sessionID, error)
        throw error
      }
      const wake = runtimeWakes.get(expected)
      if (wake && wake.phase !== "settled") {
        failConsumedWake(sessionID, new Error(
          `SessionRuntimeContract cleared before pending Orchestrator wake settled for ${sessionID}`,
        ))
      }
      contracts.delete(sessionID)
      runtimeContractOwners.delete(sessionID)
      notifyReleasedIfIdle(sessionID)
    })
    return closing.attempt
  }

  export function claimOperation(
    sessionID: string,
    expectedContract: SessionRuntimeContract | undefined,
    operation: string,
  ): Disposable {
    const normalized = operation.trim()
    if (!normalized) throw new Error("Session runtime contract ownership requires an operation")
    if (contracts.get(sessionID) !== expectedContract) {
      throw new Error(`SessionRuntimeContract changed before ${normalized} for ${sessionID}`)
    }
    const use = contractUse(sessionID)
    if (use.closing) {
      throw new SessionRuntimeContractBusyError(sessionID, `SessionRuntimeContract is closing for ${sessionID}`)
    }
    const claim = { operation: normalized }
    use.active.add(claim)
    return {
      [Symbol.dispose]() {
        if (!use.active.delete(claim) || use.active.size) return
        if (use.closing) use.closing.drained.resolve()
        else {
          runtimeContractOwners.delete(sessionID)
          notifyReleasedIfIdle(sessionID)
        }
      },
    }
  }

  export function claimMessageWrite(
    sessionID: string,
    expectedContract: SessionRuntimeContract | undefined,
  ): Disposable {
    return claimOperation(sessionID, expectedContract, "message commit")
  }

  export function setAndClaimMessageWrite(
    sessionID: string,
    contract: SessionRuntimeContract,
  ): { contract: SessionRuntimeContract; claim: Disposable } {
    const installed = set(sessionID, contract)
    return {
      contract: installed,
      claim: claimMessageWrite(sessionID, installed),
    }
  }

  export function subscribeWake(sessionID: string, wake: () => void): () => void {
    let waiters = wakeWaiters.get(sessionID)
    if (!waiters) {
      waiters = new Set()
      wakeWaiters.set(sessionID, waiters)
    }
    waiters.add(wake)
    return () => {
      const current = wakeWaiters.get(sessionID)
      if (!current) return
      current.delete(wake)
      if (current.size === 0) wakeWaiters.delete(sessionID)
    }
  }

  export function hasPendingWake(sessionID: string): boolean {
    return installedWake(sessionID)?.phase === "armed"
  }

  export function consumeWake(sessionID: string, expected = get(sessionID)): void {
    if (!expected || expected !== get(sessionID)) return
    const wake = runtimeWakes.get(expected)
    if (wake?.phase === "armed") wake.phase = "consumed"
  }

  export function settleConsumedWake(sessionID: string, expected = get(sessionID)): void {
    if (!expected || expected !== get(sessionID)) return
    const wake = runtimeWakes.get(expected)
    if (wake?.phase !== "consumed") return
    wake.phase = "settled"
    wake.completion.resolve()
  }

  export function failConsumedWake(sessionID: string, error: unknown, expected = get(sessionID)): void {
    if (!expected || expected !== get(sessionID)) return
    const wake = runtimeWakes.get(expected)
    if (!wake || wake.phase === "settled") return
    wake.phase = "settled"
    wake.completion.reject(error instanceof Error ? error : new Error(String(error)))
  }

  /** The reply reader already proved this exact input. Replay has no local step. */
  export function replayWake(sessionID: string, expected: SessionRuntimeContract | undefined, inputID: string) {
    if (!expected || expected.identity.contractKind !== "orchestrator-wake" ||
        expected.identity.inputMessageID !== inputID || runtimeWakes.get(expected)?.phase !== "armed") return
    consumeWake(sessionID, expected)
    settleConsumedWake(sessionID, expected)
  }

  /** A retiring owner cannot leave an unconsumed wake to its own disposer.
   * Consumed turns still join the actual standby/finish transition. */
  export function finishWake(
    sessionID: string,
    expected: SessionRuntimeContract,
    disposition: { kind: "returned" } | { kind: "terminated"; cause: unknown },
  ) {
    const wake = runtimeWakes.get(expected)
    if (disposition.kind === "terminated") {
      failConsumedWake(sessionID, disposition.cause, expected)
    } else if (wake?.phase === "armed" || wake?.phase === "staged") {
      failConsumedWake(sessionID, new Error("Orchestrator returned before wake consumption for " + sessionID), expected)
    }
    return waitForWakeConsumed(sessionID, expected)
  }

  /** Reused participant messages bypass the first-delivery visibility callback.
   * A concurrent standby owner may already be consuming this same activation. */
  export function admitVisibleWake(sessionID: string, expected: SessionRuntimeContract, inputID: string) {
    if (get(sessionID) !== expected || expected.identity.contractKind !== "orchestrator-wake" ||
        expected.identity.inputMessageID !== inputID) {
      throw new Error("Visible input does not own the installed Orchestrator wake for " + sessionID)
    }
    if (runtimeWakes.get(expected)?.phase === "staged") armPendingWake(sessionID, expected)
  }

  export function armPendingWake(sessionID: string, expected: SessionRuntimeContract): void {
    const wake = runtimeWakes.get(expected)
    if (contracts.get(sessionID) !== expected || !wake || wake.phase === "consumed" || wake.phase === "settled") {
      throw new Error(`SessionRuntimeContract pending wake identity changed before notification for ${sessionID}`)
    }
    if (wake.phase === "armed") return
    wake.phase = "armed"
    notifyWake(sessionID)
  }

  export function waitForWakeConsumed(sessionID: string, expected: SessionRuntimeContract): Promise<void> {
    const wake = runtimeWakes.get(expected)
    if (!wake || expected.identity.sessionID !== sessionID) {
      return Promise.reject(new Error(`SessionRuntimeContract changed before Orchestrator wake settled for ${sessionID}`))
    }
    return wake.completion.promise
  }
}

export function sessionRuntimeToolOwner(contract: SessionRuntimeContract | undefined): RuntimeToolOwner | undefined {
  return contract?.resources.tools
}
