#!/usr/bin/env bun
/**
 * Control leases are a repository-wide shared mechanism with one invariant:
 * **a lease ends with the receipt that settles it.**
 *
 * A lease that outlives its owner is not a local bug. It makes the target
 * unclaimable for the whole lease duration, so a receipt that says "retry in
 * two seconds" is silently deferred to the lease length, an interrupted
 * attempt cannot be recovered by the next process, and an immediately
 * following update or delete is refused by an owner that no longer exists.
 *
 * Four independent review rounds each found an owner the previous round had
 * missed, because nothing enumerated them. This is that enumeration. Every
 * file that takes a control lease — through the shared primitive or by writing
 * the lease table itself — is declared with how many places take one and what
 * ends them. A new acquire fails the check, a new acquire inside an already
 * declared file fails the check, and a declaration whose acquires are gone
 * fails too, so the list cannot rot into false confidence.
 */

import { Glob } from "bun"
import path from "node:path"

/**
 * Packages that can reach the lease table or the acquire primitive. The other
 * workspace packages (util, sdk, channel-config, transport-protocol, overlay,
 * web) have no dependency edge to either, so scanning them would only slow the
 * gate; a new edge shows up here as an undeclared owner the moment it acquires.
 */
const PACKAGE_ROOTS: Array<{ prefix: string; root: string }> = [
  { prefix: "", root: path.resolve(import.meta.dir, "../../src") },
  { prefix: "channel-runtime:", root: path.resolve(import.meta.dir, "../../../channel-runtime/src") },
  { prefix: "plugin:", root: path.resolve(import.meta.dir, "../../../plugin/src") },
]

type Declaration = {
  /** Lease target namespaces this file acquires. */
  targets: string[]
  /** How many places in this file take a lease. A new one must be declared. */
  sites: number
  /** What ends the leases this file takes, or why nothing does. */
  release: string
}

const DECLARED_OWNERS: Record<string, Declaration> = {
  "bus/bus-durable-runtime.ts": {
    targets: ["bus_delivery"],
    sites: 1,
    release:
      "dispatchDurableTargets releases with the succeeded receipt, with the failed/ignored receipt, and when it finds the delivery already terminal.",
  },
  "channel/ingress.ts": {
    targets: ["effect"],
    sites: 1,
    release:
      "Initial accepted admission acquires the effect namespace and transfers settlement to channel/ingress/settlement.ts (settleOutcome / endOriginalLeaseOnError), releasing the exact lease ID and owner in the outcome transaction.",
  },
  "channel/ingress/effect-recovery.ts": {
    targets: ["effect"],
    sites: 1,
    release:
      "Fact-proven recovery acquires the same effect namespace after observing actual physical death or recorded release and transfers settlement to channel/ingress/settlement.ts.",
  },
  "channel/ingress/settlement.ts": {
    targets: ["effect"],
    sites: 1,
    release:
      "settleOutcome writes the immutable outcome and releases its current exact lease in one transaction; endOriginalLeaseOnError releases only the unchanged original lease ID and owner (acquiring and immediately releasing a current lease in that transaction if expired).",
  },
  "engine/build-observation-cleanup.ts": {
    targets: ["build_cleanup"],
    sites: 2,
    release:
      "settleBuildObservationCleanup releases with both the complete and the failed receipt. The terminal `retained` receipt releases in engine/persist.ts, fenced on the caller's own activation.",
  },
  "engine/dispatch-lineage.ts": {
    targets: ["dispatch_admission"],
    sites: 1,
    release:
      "The descriptor-backed Session authority transaction consumes the exact admission fence; every pre-commit error or cancellation hands it back, while a crash leaves only the bounded lease for same-occurrence takeover.",
  },
  "engine/process-liveness.ts": {
    targets: ["runtime_process"],
    sites: 1,
    release:
      "A permanent physical process identity receipt shares the existing storage primitive. OS process-instance observation decides death; Project reference disposal never expires process identity, and no heartbeat renews it.",
  },
  "engine/task-root-fact-store.ts": {
    targets: ["task_root_ingress"],
    sites: 1,
    release:
      "The shared primitive owns physical acquire and renewal. Exact assistant/effect receipts consume an activation and authorize the next semantic activation to supersede that lease; the ingress's final projection is absorbing. Task-root delivery validates its executor before acquire and hands back its exact lease on execution failure. Recovery observes the original physical owner before interruption or successor admission and revalidates the exact lease and latest grant before an early release; natural expiry retains its time.",
  },
  "mission/execution-closure.ts": {
    targets: ["lifecycle"],
    sites: 1,
    release:
      "The closure fact releases in its own transaction; a close that ends without one hands ownership back in finally.",
  },
  "mission/process-recovery.ts": {
    targets: ["lifecycle"],
    sites: 1,
    release:
      "The reducer releases after it has preserved a live Prompt owner, returned the exact real Message/reply disposition, or admitted that Message for physical resume; every error path releases in finally.",
  },
  "mission/retention.ts": {
    targets: ["lifecycle"],
    sites: 1,
    release:
      "The unique session.deleted boundary and exact delete intent release together after canonical Session/Task cleanup; every pre-boundary error hands the lease back, while owner death leaves the immutable intent for bounded-lease takeover.",
  },
  "permission/authority-effects.ts": {
    targets: ["effect"],
    sites: 1,
    release: "Fresh effect admission settles through completeExecution, appendEffectOutcome or explicit abandonEffectLease handback.",
  },
  "permission/authority-execution.ts": {
    targets: ["effect"],
    sites: 1,
    release:
      "Fresh admission and exact MCP continuation acquire the same effect namespace. completeExecution and appendEffectOutcome release with their terminal receipt; abandonEffectLease explicitly hands ownership back when a durable task stays open. Physical-death recovery releases a still-valid original lease with outcome_unknown in one transaction; an already expired dead lease retains its original expiry.",
  },
  "protocol/delivery.ts": {
    targets: ["protocol_delivery"],
    sites: 1,
    release:
      "rescheduleSchedulerDelivery releases with its retry receipt. The terminal settlement deliberately does not: projectProtocolDeliveryInTransaction lets terminal status win over the lease, and due selection filters terminal rows out.",
  },
  "rsi/operation-store.ts": {
    targets: ["automation","lifecycle"],
    sites: 1,
    release: "withRsiLease renews daemon, operation, recover and publish grants and releases in finally. Publication releases inside its committing transaction.",
  },
  "scheduler/automation/claim.ts": {
    targets: ["automation"],
    sites: 2,
    release:
      "All scheduled and manual Fires share the single claim path whose recurring, one-shot, activity and failure settlements each release with their receipts inside the same transaction. A busy recurring Session creates no Fire or receipt: its short admission-delay lease deliberately ends by expiry, preserving the original due occurrence for the next revalidated poll.",
  },
  "scheduler/event-claims.ts": {
    targets: ["event_fire"],
    sites: 1,
    release:
      "In scheduler/event-service.ts, settleSuccess, settleDisposition and scheduleRetry release with their receipts. deferFire deliberately rides the current owner's lease as the recovery schedule.",
  },
  "session/loop.ts": {
    targets: ["session_control"],
    sites: 1,
    release:
      "SessionControl.settle releases with the terminal event or an existing settlement. Renewal failure hands ownership back. SessionPromptOwner.releaseDeadInTransaction retires leases of the exact dead Prompt generation.",
  },
  "session/deletion-authority.ts": {
    targets: ["session_deletion"],
    sites: 1,
    release:
      "The exact physical-deletion transaction releases every Session fence with its terminal Protocol facts and row removal. Explicit rollback releases the same fence set; owner death leaves the durable fence for process-liveness-proved takeover.",
  },
  "session/shell-exec.ts": {
    targets: ["session_shell"],
    sites: 1,
    release:
      "The shell owner renews its exact execution lease while the command is open and releases it after physical settlement plus durable Tool/assistant settlement; a hard crash leaves a bounded lease for replay recovery.",
  },
  "task-api/index.ts": {
    targets: ["lifecycle"],
    sites: 1,
    release:
      "The domain validates the cancelling lifecycle boundary, then the shared primitive acquires, renews and asserts it; close() ends the exact activation.",
  },
}

/**
 * A lease is taken either through the shared primitive or by writing the lease
 * table directly. Both shapes count: the second is how several owners stayed
 * invisible to the first version of this gate.
 */
const ACQUIRE_SHAPES = [
  /\bacquireControlLease(?:InTransaction)?\s*\(/g,
  /\.insert\(\s*EngineControlActivationLeaseTable\s*\)/g,
]

/** Importing the primitive under another name would hide the call shape. */
const ALIASED_IMPORT = /import\s*\{[^}]*\bacquireControlLease(?:InTransaction)?\s+as\s+(\w+)/g

const found = new Map<string, number>()
const aliased: string[] = []

for (const { prefix, root } of PACKAGE_ROOTS) {
  for await (const relative of new Glob("**/*.{ts,tsx,mts,cts}").scan({ cwd: root })) {
    const file = prefix + relative.replaceAll("\\", "/")
    // The primitive itself is where acquiring is defined, not an owner of a lease.
    if (file === "engine/control-lease.ts") continue
    const text = await Bun.file(path.join(root, relative)).text()
    if (ALIASED_IMPORT.test(text)) aliased.push(file)
    ALIASED_IMPORT.lastIndex = 0
    let count = 0
    for (const shape of ACQUIRE_SHAPES) {
      count += [...text.matchAll(shape)].length
      shape.lastIndex = 0
    }
    if (count > 0) found.set(file, (found.get(file) ?? 0) + count)
  }
}

const declared = new Set(Object.keys(DECLARED_OWNERS))
const problems: string[] = []

for (const [file, count] of [...found].sort(([left], [right]) => left.localeCompare(right))) {
  const declaration = DECLARED_OWNERS[file]
  if (!declaration) {
    problems.push(`  undeclared control-lease owner: ${file} (${count} acquire site${count === 1 ? "" : "s"})`)
    continue
  }
  if (declaration.sites !== count) {
    problems.push(
      `  ${file} declares ${declaration.sites} acquire site${declaration.sites === 1 ? "" : "s"} but has ${count}`,
    )
  }
}
for (const file of [...declared].filter((file) => !found.has(file)).sort()) {
  problems.push(`  declared owner no longer takes a control lease: ${file}`)
}
for (const file of aliased.sort()) {
  problems.push(`  ${file} imports the acquire primitive under an alias, which hides it from this check`)
}

if (problems.length > 0) {
  console.error(
    [
      "control lease owner check failed",
      ...problems,
      "  A control lease must end with the receipt that settles it. Declare the owner in DECLARED_OWNERS with its " +
        "acquire-site count and the release its settlement performs, or state why it deliberately keeps the lease.",
    ].join("\n"),
  )
  process.exit(1)
}

const sites = [...found.values()].reduce((total, count) => total + count, 0)
console.log(`control lease owner check passed (${found.size} owners, ${sites} acquire sites, all declared)`)
