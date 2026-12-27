import { AsyncLocalStorage } from "node:async_hooks"
import { createHash, randomUUID } from "node:crypto"
import { link, lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rename, rm } from "node:fs/promises"
import path from "node:path"
import lockfile from "proper-lockfile"
import z from "zod"

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

const JsonObject = z.record(z.string(), z.json())

export const DurablePublicationIntent = z
  .object({
    schemaVersion: z.literal(1),
    occurrenceID: z.string().min(1),
    kind: z.string().min(1),
    subject: z.string().min(1),
    payload: JsonObject,
    timeCreated: z.number().int().nonnegative(),
  })
  .strict()
export type DurablePublicationIntent = z.infer<typeof DurablePublicationIntent>

export const DurablePublicationPhase = z
  .object({
    schemaVersion: z.literal(1),
    occurrenceID: z.string().min(1),
    sequence: z.number().int().positive(),
    name: z.string().min(1),
    payload: JsonObject,
    timeCreated: z.number().int().nonnegative(),
  })
  .strict()
export type DurablePublicationPhase = z.infer<typeof DurablePublicationPhase>

function phaseFilename(phase: DurablePublicationPhase) {
  return `${String(phase.sequence).padStart(6, "0")}-${segment(phase.name, "publication phase")}.json`
}

export const DurablePublicationTerminal = z
  .object({
    schemaVersion: z.literal(1),
    occurrenceID: z.string().min(1),
    outcome: z.enum(["committed", "rolled_back"]),
    payload: JsonObject,
    timeCreated: z.number().int().nonnegative(),
  })
  .strict()
export type DurablePublicationTerminal = z.infer<typeof DurablePublicationTerminal>

export type DurablePublicationOccurrence = {
  directory: string
  intent: DurablePublicationIntent
  phases: DurablePublicationPhase[]
  terminal?: DurablePublicationTerminal
}

export class DurablePublicationOwnershipLostError extends Error {
  override readonly name = "DurablePublicationOwnershipLostError"

  constructor(cause?: unknown) {
    super("Durable publication subject lock was compromised", { cause })
  }
}

export type DurablePublicationSubjectOwner = Readonly<{ isCurrent(): boolean; assertCurrent(): void }>

type SubjectCallbackScope = {
  lease: string
  parent?: SubjectCallbackScope
  active: boolean
  tail?: Promise<void>
}

/** Exact deterministic digest for a file, directory or symbolic-link tree. */
export async function digestFilesystemTree(root: string): Promise<string> {
  const hash = createHash("sha256")
  const absoluteRoot = path.resolve(root)
  const chunkSize = 8 * 1024 * 1024
  let buffer: Buffer | undefined

  async function visit(absolute: string, relative: string): Promise<void> {
    const stat = await lstat(absolute, { bigint: true })
    if (stat.isDirectory()) {
      hash.update(`d\0${relative}\0${stat.mode & 0o777n}\0`)
      const entries = await readdir(absolute, { withFileTypes: true })
      entries.sort((left, right) => left.name.localeCompare(right.name))
      for (const entry of entries) {
        await visit(path.join(absolute, entry.name), relative ? `${relative}/${entry.name}` : entry.name)
      }
      return
    }
    if (stat.isFile()) {
      const file = await open(absolute, "r")
      try {
        const verify = (current: typeof stat) => {
          if (current.size !== stat.size) throw new Error(`File size changed while reading ${absolute}`)
          if (
            !current.isFile() ||
            current.dev !== stat.dev ||
            current.ino !== stat.ino ||
            current.mode !== stat.mode ||
            current.mtimeNs !== stat.mtimeNs ||
            current.ctimeNs !== stat.ctimeNs
          ) {
            throw new Error(`File changed while reading ${absolute}`)
          }
        }
        const opened = await file.stat({ bigint: true })
        verify(opened)
        hash.update(`f\0${relative}\0${opened.mode & 0o777n}\0${opened.size}\0`)
        // Probe one byte beyond the advertised size, even for a growing file.
        const capacity = Math.min(chunkSize, Number(opened.size) + 1)
        if (!buffer || buffer.length < capacity) buffer = Buffer.allocUnsafe(Math.max(65536, capacity))
        let total = 0n
        while (total <= opened.size) {
          const length = Math.min(buffer.length, Number(opened.size - total) + 1)
          const { bytesRead } = await file.read(buffer, 0, length, null)
          if (!bytesRead) break
          hash.update(buffer.subarray(0, bytesRead))
          total += BigInt(bytesRead)
        }
        if (total !== opened.size) throw new Error(`File size changed while reading ${absolute}`)
        verify(await file.stat({ bigint: true }))
        verify(await lstat(absolute, { bigint: true }))
      } finally {
        await file.close()
      }
      return
    }
    if (stat.isSymbolicLink()) {
      hash.update(`l\0${relative}\0${await readlink(absolute)}\0`)
      return
    }
    throw new Error(`Unsupported durable publication entry: ${absolute}`)
  }

  await visit(absoluteRoot, "")
  return hash.digest("hex")
}

function segment(value: string, label: string): string {
  if (!SEGMENT.test(value)) throw new Error(`${label} must be one filesystem-safe identity segment`)
  return value
}

export function stablePublicationValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stablePublicationValue).join(",")}]`
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stablePublicationValue(item)}`)
      .join(",")}}`
  }
  return JSON.stringify(value)
}

type DurablePublicationCut =
  | "subject-queued"
  | "occurrence-staging-created"
  | "occurrence-published"
  | "intent-temp-synced"
  | "intent-published"
  | "phase-temp-synced"
  | "phase-published"
  | "terminal-temp-synced"
  | "terminal-published"
  | "occurrence-directory-synced"
  | "phase-directory-synced"
  | "terminal-directory-synced"

let testCutHook: ((cut: DurablePublicationCut, kind: string) => void | Promise<void>) | undefined

/** Test-only admission observation and child-process crash injection. */
export function setDurablePublicationTestCutHook(
  hook?: (cut: DurablePublicationCut, kind: string) => void | Promise<void>,
): void {
  testCutHook = hook
}

async function cut(name: DurablePublicationCut, kind: string): Promise<void> {
  // The kind travels with the cut. Several subsystems share one store root, so
  // a hook that counted cuts by name alone would fire at whichever
  // publication reached that point first, not at the one under test.
  await testCutHook?.(name, kind)
}

async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, process.platform === "win32" ? "r+" : "r")
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function writeExclusive(
  file: string,
  value: unknown,
  fact: "intent" | "phase" | "terminal",
  kind: string,
  owner: DurablePublicationSubjectOwner,
): Promise<void> {
  const body = `${JSON.stringify(value, null, 2)}\n`
  const temporary = path.join(path.dirname(file), `.tmp-${path.basename(file)}-${randomUUID()}`)
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(temporary, "wx", 0o600)
    await handle.writeFile(body, "utf8")
    await handle.sync()
    await handle.close()
    handle = undefined
    await cut(`${fact}-temp-synced`, kind)
    owner.assertCurrent()
    let published = false
    try {
      await link(temporary, file)
      published = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      const existing = JSON.parse(await readFile(file, "utf8")) as unknown
      if (stablePublicationValue(existing) !== stablePublicationValue(value)) {
        throw new Error(`Durable publication fact already exists with different content: ${file}`, { cause: error })
      }
    }
    if (published) await cut(`${fact}-published`, kind)
  } finally {
    await handle?.close().catch(() => undefined)
    await rm(temporary, { force: true }).catch(() => undefined)
  }
  // The link may already be visible from a previous failed directory sync.
  await syncDirectory(path.dirname(file))
  if (fact !== "intent") await cut(`${fact}-directory-synced`, kind)
}

async function readOptional(file: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

/**
 * Immutable durable-publication fact store.
 *
 * This owner deliberately knows nothing about directories being published.
 * Callers validate path containment, content identity and recovery policy. The
 * store owns only one shared rule: an occurrence is an immutable intent,
 * append-only ordered phase facts and one non-replaceable terminal receipt.
 * Physical existence is never interpreted as completion by this layer.
 */
export class DurablePublicationStore {
  private static readonly heldSubjects = new AsyncLocalStorage<{
    owners: Map<string, SubjectCallbackScope>
    prepared?: Promise<void>
  } | undefined>()
  private static readonly activeSubjectLeases = new Map<string, string>()
  private static readonly subjectAdmissions = new Map<string, Promise<void>>()

  /** Independently scheduled actors acquire their own subject admissions. */
  static runOutsideSubjectOwners<T>(run: () => T): T {
    return DurablePublicationStore.heldSubjects.run(undefined, run)
  }

  constructor(readonly root: string) {
    if (!path.isAbsolute(root)) throw new Error(`Durable publication root must be absolute: ${root}`)
  }

  occurrenceDirectory(kind: string, occurrenceID: string): string {
    return path.join(this.root, segment(kind, "publication kind"), segment(occurrenceID, "publication occurrence"))
  }

  private static activeScope(scope: SubjectCallbackScope | undefined): SubjectCallbackScope | undefined {
    while (scope && !scope.active) scope = scope.parent
    return scope
  }

  private static async runSubjectCallback<T>(
    key: string,
    lease: string,
    parent: SubjectCallbackScope | undefined,
    run: (owner: DurablePublicationSubjectOwner) => Promise<T>,
  ): Promise<T> {
    const scope: SubjectCallbackScope = { lease, parent, active: true }
    const owners = new Map(DurablePublicationStore.heldSubjects.getStore()?.owners)
    owners.set(key, scope)
    const owner: DurablePublicationSubjectOwner = Object.freeze({
      isCurrent() {
        const current = DurablePublicationStore.activeScope(DurablePublicationStore.heldSubjects.getStore()?.owners.get(key))
        return current?.lease === lease && DurablePublicationStore.activeSubjectLeases.get(key) === lease
      },
      assertCurrent() {
        if (!this.isCurrent()) throw new DurablePublicationOwnershipLostError()
      },
    })
    // Only siblings contend. A child receives a fresh scope for its own
    // descendants, so a nested mutation never waits on its calling parent.
    const operation = (parent?.tail ?? Promise.resolve()).then(() =>
      DurablePublicationStore.heldSubjects.run({ owners }, async () => {
        try {
          owner.assertCurrent()
          const result = await run(owner)
          owner.assertCurrent()
          return result
        } finally {
          while (scope.tail) {
            const pending = scope.tail
            await pending
            if (scope.tail === pending) break
          }
          scope.active = false
        }
      }),
    )
    // A failed child reports to its caller and releases the next sibling.
    if (parent) parent.tail = operation.then(() => undefined, () => undefined)
    return operation
  }

  withSubjectLock<T>(
    kind: string,
    subject: string,
    run: (owner: DurablePublicationSubjectOwner) => Promise<T>,
  ): Promise<T> {
    return this.admitSubject(kind, subject, run)
  }

  private withOccurrenceLock<T>(
    kind: string,
    occurrenceID: string,
    run: (owner: DurablePublicationSubjectOwner, subject: string) => Promise<T>,
  ) {
    const subject = this.readIntent(kind, occurrenceID).then(({ intent }) => intent.subject)
    return this.admitSubject(kind, subject, run)
  }

  private async prepareSubject(kind: string, source: string | Promise<string>) {
    const subject = await source
    segment(kind, "publication kind")
    if (!subject) throw new Error("Durable publication subject must not be empty")
    const lockDirectory = path.join(this.root, ".locks")
    await mkdir(lockDirectory, { recursive: true })
    const physicalLockDirectory = await realpath(lockDirectory)
    const rootKey =
      process.platform === "win32"
        ? path
            .resolve(physicalLockDirectory)
            .replace(/^\\\\\?\\/, "")
            .toLowerCase()
        : path.resolve(physicalLockDirectory)
    const subjectKey = createHash("sha256").update(`${kind}\0${subject}`).digest("hex")
    const leaseKey = `${rootKey}\0${subjectKey}`
    return { lockDirectory, subjectKey, leaseKey, subject }
  }

  private async admitSubject<T>(
    kind: string,
    source: string | Promise<string>,
    callback: (owner: DurablePublicationSubjectOwner, subject: string) => Promise<T>,
  ): Promise<T> {
    // Register before the first await. Concurrent intent reads and realpath
    // calls may finish in reverse order. Only order their admission here,
    // never wait for another subject's file lease or callback.
    const context = DurablePublicationStore.heldSubjects.getStore()
    const precedingLookup = context?.prepared
    const lookup = this.prepareSubject(kind, source).finally(() => precedingLookup)
    if (context) context.prepared = lookup.then(() => undefined, () => undefined)
    const { lockDirectory, subjectKey, leaseKey, subject } = await lookup
    const run = (owner: DurablePublicationSubjectOwner) => callback(owner, subject)
    const inherited = DurablePublicationStore.activeScope(context?.owners.get(leaseKey))
    if (inherited) {
      if (DurablePublicationStore.activeSubjectLeases.get(leaseKey) !== inherited.lease) {
        throw new DurablePublicationOwnershipLostError()
      }
      return DurablePublicationStore.runSubjectCallback(leaseKey, inherited.lease, inherited, run)
    }
    // Order local root contenders before they attempt the shared file lease.
    // An inherited live lease has already taken the reentrant path above.
    const preceding = DurablePublicationStore.subjectAdmissions.get(leaseKey)
    const admission = Promise.withResolvers<void>()
    DurablePublicationStore.subjectAdmissions.set(leaseKey, admission.promise)
    try {
      if (testCutHook) await cut("subject-queued", kind)
      await preceding
      const target = path.join(lockDirectory, subjectKey)
      const provision = await open(target, "a", 0o600)
      await provision.close()
      const lease = randomUUID()
      let compromised: DurablePublicationOwnershipLostError | undefined
      const release = await lockfile.lock(target, {
        realpath: false,
        retries: { forever: true, factor: 1.2, minTimeout: 25, maxTimeout: 250, randomize: true },
        onCompromised(error) {
          compromised ??= new DurablePublicationOwnershipLostError(error)
          if (DurablePublicationStore.activeSubjectLeases.get(leaseKey) === lease) {
            DurablePublicationStore.activeSubjectLeases.delete(leaseKey)
            admission.resolve()
          }
        },
      })
      try {
        if (compromised) throw compromised
        DurablePublicationStore.activeSubjectLeases.set(leaseKey, lease)
        const result = await DurablePublicationStore.runSubjectCallback(leaseKey, lease, undefined, run)
        if (compromised) throw compromised
        return result
      } catch (error) {
        throw compromised ?? error
      } finally {
        if (DurablePublicationStore.activeSubjectLeases.get(leaseKey) === lease) {
          DurablePublicationStore.activeSubjectLeases.delete(leaseKey)
        }
        await release().catch((error) => {
          if (!compromised) throw error
        })
      }
    } finally {
      // An early preparation failure still settles behind its predecessor.
      await preceding
      admission.resolve()
      if (DurablePublicationStore.subjectAdmissions.get(leaseKey) === admission.promise) {
        DurablePublicationStore.subjectAdmissions.delete(leaseKey)
      }
    }
  }

  async create(input: Omit<DurablePublicationIntent, "schemaVersion">): Promise<DurablePublicationOccurrence> {
    const intent = DurablePublicationIntent.parse({ schemaVersion: 1, ...input })
    return this.withSubjectLock(intent.kind, intent.subject, async (owner) => {
      const directory = this.occurrenceDirectory(intent.kind, intent.occurrenceID)
      const kindDirectory = path.dirname(directory)
      const stagingRoot = path.join(this.root, ".staging", intent.kind)
      await mkdir(kindDirectory, { recursive: true })
      await mkdir(stagingRoot, { recursive: true })
      const staging = await mkdtemp(path.join(stagingRoot, `${intent.occurrenceID}-`))
      try {
        await cut("occurrence-staging-created", intent.kind)
        await writeExclusive(path.join(staging, "intent.json"), intent, "intent", intent.kind, owner)
        await syncDirectory(staging)
        let published = false
        try {
          owner.assertCurrent()
          await rename(staging, directory)
          published = true
        } catch (error) {
          // Renaming onto an existing directory reports EEXIST or ENOTEMPTY on
          // POSIX and EPERM on Windows; all three mean the occurrence is
          // already published, which is the replay this branch settles.
          const code = (error as NodeJS.ErrnoException).code
          if (code !== "EEXIST" && code !== "ENOTEMPTY" && code !== "EPERM") throw error
          const existing = await this.readOwned(intent.kind, intent.occurrenceID, intent.subject)
          if (stablePublicationValue(existing.intent) !== stablePublicationValue(intent)) {
            throw new Error(`Durable publication occurrence already exists with different intent: ${directory}`)
          }
        }
        if (published) await cut("occurrence-published", intent.kind)
        await syncDirectory(kindDirectory)
        await cut("occurrence-directory-synced", intent.kind)
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined)
      }
      return this.readOwned(intent.kind, intent.occurrenceID, intent.subject)
    })
  }

  async appendPhase(
    kind: string,
    input: Omit<DurablePublicationPhase, "schemaVersion">,
  ): Promise<DurablePublicationOccurrence> {
    return this.withOccurrenceLock(kind, input.occurrenceID, async (owner, subject) => {
      const occurrence = await this.readOwned(kind, input.occurrenceID, subject)
      if (occurrence.terminal) {
        throw new Error(`Durable publication ${input.occurrenceID} is already ${occurrence.terminal.outcome}`)
      }
      const phase = DurablePublicationPhase.parse({ schemaVersion: 1, ...input })
      const phases = path.join(occurrence.directory, "phases")
      const previous = occurrence.phases.at(-1)
      if (previous && phase.sequence <= previous.sequence) {
        const replay = occurrence.phases.find((item) => item.sequence === phase.sequence)
        if (replay && stablePublicationValue(replay) === stablePublicationValue(phase)) {
          await syncDirectory(phases)
          await cut("phase-directory-synced", kind)
          return occurrence
        }
        throw new Error(
          `Durable publication ${phase.occurrenceID} phase sequence ${phase.sequence} does not advance ${previous.sequence}`,
        )
      }
      await mkdir(phases, { recursive: true })
      await syncDirectory(occurrence.directory)
      const filename = phaseFilename(phase)
      await writeExclusive(path.join(phases, filename), phase, "phase", kind, owner)
      return this.readOwned(kind, phase.occurrenceID, subject)
    })
  }

  async settle(
    kind: string,
    input: Omit<DurablePublicationTerminal, "schemaVersion">,
  ): Promise<DurablePublicationOccurrence> {
    return this.withOccurrenceLock(kind, input.occurrenceID, async (owner, subject) => {
      const occurrence = await this.readOwned(kind, input.occurrenceID, subject)
      const terminal = DurablePublicationTerminal.parse({ schemaVersion: 1, ...input })
      await writeExclusive(path.join(occurrence.directory, "terminal.json"), terminal, "terminal", kind, owner)
      return this.readOwned(kind, terminal.occurrenceID, subject)
    })
  }

  private async readIntent(kind: string, occurrenceID: string) {
    const directory = this.occurrenceDirectory(kind, occurrenceID)
    const rawIntent = await readOptional(path.join(directory, "intent.json"))
    if (!rawIntent) throw new Error(`Durable publication intent is missing: ${directory}`)
    const intent = DurablePublicationIntent.parse(rawIntent)
    if (intent.kind !== kind || intent.occurrenceID !== occurrenceID) {
      throw new Error(`Durable publication path/content identity mismatch: ${directory}`)
    }
    return { directory, intent }
  }

  async read(kind: string, occurrenceID: string): Promise<DurablePublicationOccurrence> {
    // The first intent only selects the lease. A replacement may already
    // have won it, so reload the entire occurrence under that same owner.
    return this.withOccurrenceLock(kind, occurrenceID, async (_owner, subject) => {
      // Pin the immutable intent inode so identical replacement contents
      // cannot hide a generation swap.
      const file = path.join(this.occurrenceDirectory(kind, occurrenceID), "intent.json")
      const pinned = await open(file, "r")
      try {
        const snapshot = await this.readOwned(kind, occurrenceID, subject)
        const generation = await pinned.stat({ bigint: true })
        const current = await lstat(file, { bigint: true })
        if (generation.dev !== current.dev || generation.ino !== current.ino) {
          throw new Error("Durable publication generation changed during read")
        }
        return snapshot
      } finally {
        await pinned.close()
      }
    })
  }

  private async readOwned(kind: string, occurrenceID: string, subject: string): Promise<DurablePublicationOccurrence> {
    const { directory, intent } = await this.readIntent(kind, occurrenceID)
    if (intent.subject !== subject) throw new Error("Durable publication subject changed during read")
    const phaseDirectory = path.join(directory, "phases")
    const names = await readdir(phaseDirectory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return []
      throw error
    })
    const phases: DurablePublicationPhase[] = []
    for (const name of names.filter((name) => !name.startsWith(".tmp-"))) {
      if (!name.endsWith(".json")) throw new Error(`Unexpected durable publication phase entry: ${name}`)
      const phase = DurablePublicationPhase.parse(JSON.parse(await readFile(path.join(phaseDirectory, name), "utf8")))
      if (phase.occurrenceID !== occurrenceID || phaseFilename(phase) !== name) {
        throw new Error(`Durable publication phase identity mismatch: ${path.join(phaseDirectory, name)}`)
      }
      phases.push(phase)
    }
    phases.sort((a, b) => a.sequence - b.sequence)
    for (const [index, phase] of phases.entries()) {
      if (phases[index - 1]?.sequence === phase.sequence) {
        throw new Error(`Durable publication has duplicate phase sequence ${phase.sequence}: ${directory}`)
      }
    }
    const rawTerminal = await readOptional(path.join(directory, "terminal.json"))
    const terminal = rawTerminal === undefined ? undefined : DurablePublicationTerminal.parse(rawTerminal)
    if (terminal && terminal.occurrenceID !== occurrenceID) {
      throw new Error(`Durable publication terminal identity mismatch: ${directory}`)
    }
    return { directory, intent, phases, terminal }
  }

  async list(
    kind: string,
    matchesIntent?: (intent: DurablePublicationIntent) => boolean,
  ): Promise<DurablePublicationOccurrence[]> {
    const kindDirectory = path.join(this.root, segment(kind, "publication kind"))
    const entries = await readdir(kindDirectory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return []
      throw error
    })
    const occurrences: DurablePublicationOccurrence[] = []
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        throw new Error(`Unexpected durable publication occurrence entry: ${path.join(kindDirectory, entry.name)}`)
      }
      if (matchesIntent && !matchesIntent((await this.readIntent(kind, entry.name)).intent)) continue
      occurrences.push(await this.read(kind, entry.name))
    }
    return occurrences
  }

  async listOpen(kind: string): Promise<DurablePublicationOccurrence[]> {
    return (await this.list(kind)).filter((occurrence) => occurrence.terminal === undefined)
  }

  async removeSettled(kind: string, occurrenceID: string): Promise<void> {
    // Removal mutates the occurrence directory like create/appendPhase/settle,
    // so it takes the same subject lock: without it a peer could delete an
    // occurrence between another writer's read and its write.
    await this.withOccurrenceLock(kind, occurrenceID, async (_owner, subject) => {
      const occurrence = await this.readOwned(kind, occurrenceID, subject)
      if (!occurrence.terminal) throw new Error(`Cannot remove unsettled durable publication ${occurrenceID}`)
      await rm(occurrence.directory, { recursive: true, force: false })
    })
  }
}
