import path from "node:path"
import z from "zod"
import { Global } from "../../global"
import { Filesystem } from "../../util/filesystem"
import { withSharedJsonFactLock } from "../../util/process-lock"
import { ActivationReceipt, Report, MAX_PERSISTED_DISMISSED_FINGERPRINTS } from "./contract"

const StateFileSchema = z
  .object({
    version: z.literal(1),
    dismissed: z.record(z.string(), z.number()),
  })
  .strict()

type StateFile = z.infer<typeof StateFileSchema>

const stateLocks = new Map<string, Promise<unknown>>()

export const inflightScans = new Map<string, Promise<Report>>()

function stateFilePath(): string {
  return path.join(Global.Path.data, "provider-discovery-state.json")
}

export async function readStateFile(): Promise<StateFile> {
  try {
    const raw = await Filesystem.readJson<unknown>(stateFilePath())
    return StateFileSchema.parse(raw)
  } catch (error) {
    if (Filesystem.isEnoent(error)) return { version: 1, dismissed: {} }
    throw error
  }
}

export async function mutateDismissedState(
  mutate: (current: Record<string, number>) => Record<string, number>,
): Promise<Record<string, number>> {
  const filepath = stateFilePath()
  return withSharedJsonFactLock({
    locks: stateLocks,
    filepath,
    empty: JSON.stringify({ version: 1, dismissed: {} }),
    mode: 0o600,
    run: async () => {
      const current = await readStateFile()
      const updated = mutate({ ...current.dismissed })
      const entries = Object.entries(updated)
        .filter(([key, ts]) => key.trim().length > 0 && Number.isFinite(ts))
        .sort((a, b) => b[1] - a[1])
        .slice(0, MAX_PERSISTED_DISMISSED_FINGERPRINTS)
      const pruned = Object.fromEntries(entries)
      await Filesystem.writeAtomic(
        filepath,
        JSON.stringify({ version: 1, dismissed: pruned } satisfies StateFile, null, 2),
        0o600,
      )
      return pruned
    },
  })
}

const activationPath = () => path.join(Global.Path.data, "provider-activations.json")
const Journal = z.strictObject({
  version: z.literal(1),
  operations: z.array(
    z.strictObject({
      receipt: ActivationReceipt,
      requiresCredential: z.boolean(),
      committedConfig: z.string().optional(),
      expected: z.strictObject({ credential: z.string().nullable(), config: z.string(), catalog: z.string() }),
    }),
  ),
})

async function readJournal() {
  try {
    return Journal.parse(await Filesystem.readJson(activationPath()))
  } catch (error) {
    if (Filesystem.isEnoent(error)) return Journal.parse({ version: 1, operations: [] })
    throw error
  }
}

export async function openActivations() {
  return (await readJournal()).operations.filter((op) => op.receipt.status !== "completed")
}

type Operation = z.infer<typeof Journal>["operations"][number]
type ActivationOwner = {
  previous: (providerID: string) => Operation | undefined
  persist: (operation: Operation) => Promise<void>
}

// Persist only generation witnesses. Credentials and provider options stay in their owning stores.
export function withActivationOwner<T>(run: (owner: ActivationOwner) => Promise<T>) {
  const filepath = activationPath()
  return withSharedJsonFactLock({
    locks: stateLocks,
    filepath,
    empty: JSON.stringify({ version: 1, operations: [] }),
    mode: 0o600,
    run: async () => {
      const journal = await readJournal()
      return run({
        previous: (id) => journal.operations.find((op) => op.receipt.providerID === id),
        async persist(operation) {
          // The latest operator-confirmed intent owns this provider. A fresh
          // confirmation of different material supersedes any unfinished one.
          journal.operations = journal.operations.filter((op) => op.receipt.providerID !== operation.receipt.providerID)
          journal.operations.push(operation)
          await Filesystem.writeAtomic(filepath, JSON.stringify(Journal.parse(journal)), 0o600)
        },
      })
    },
  })
}
