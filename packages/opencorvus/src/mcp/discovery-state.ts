import z from "zod"
import path from "node:path"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { withSharedJsonFactLock } from "@/util/process-lock"

const MAX_PERSISTED_DISMISSED_FINGERPRINTS = 512

interface StateFile {
  version: 1
  dismissed: Record<string, number>
}

const stateLocks = new Map<string, Promise<void>>()

function stateFilePath(): string {
  return path.join(Global.Path.data, "external-asset-discovery-state.json")
}

export class DiscoveryStateError extends Error {
  override readonly name = "DiscoveryStateError"
  constructor(readonly code: "discovery_state_invalid" | "discovery_state_read_failed", cause: unknown) {
    super("MCP discovery dismissal state could not be loaded", { cause })
  }
}

const stateSchema = z.object({
  version: z.literal(1),
  dismissed: z.record(z.string().trim().min(1), z.number().finite()),
}).strict()

export async function readStateFile(): Promise<StateFile> {
  try {
    return stateSchema.parse(await Filesystem.readJson<unknown>(stateFilePath()))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, dismissed: {} }
    throw new DiscoveryStateError(error instanceof SyntaxError || error instanceof z.ZodError
      ? "discovery_state_invalid" : "discovery_state_read_failed", error)
  }
}

export async function updateDismissedState(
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
      const next = mutate({ ...current.dismissed })
      const pruned = Object.fromEntries(
        Object.entries(next)
          .filter(([key, ts]) => key.trim().length > 0 && Number.isFinite(ts))
          .sort((a, b) => b[1] - a[1])
          .slice(0, MAX_PERSISTED_DISMISSED_FINGERPRINTS),
      )
      await Filesystem.writeAtomic(
        filepath,
        JSON.stringify({ version: 1, dismissed: pruned } satisfies StateFile, null, 2),
        0o600,
      )
      return pruned
    },
  })
}
