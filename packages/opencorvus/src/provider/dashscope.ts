import path from "path"
import { Global } from "../global"
import { Filesystem } from "../util/filesystem"
import { sha256Text } from "../util/canonical-digest"
import { withSharedJsonFactLock } from "../util/process-lock"
import z from "zod"

const State = z
  .object({
    schema_version: z.literal(2),
    credential_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    first: z.number().finite(),
  })
  .strict()

type Environment = Record<string, string | undefined>
const stateLocks = new Map<string, Promise<unknown>>()

function ttlMs(env: Environment) {
  const raw = Number(env.OPENCORVUS_EMBEDDED_DASHSCOPE_TTL_HOURS ?? "24")
  if (!Number.isFinite(raw) || raw <= 0) return 24 * 60 * 60 * 1000
  return raw * 60 * 60 * 1000
}

export async function dashscopeKey(
  env: Environment,
  embedded: Environment = process.env,
  onExpiry?: (deadline: number) => void,
) {
  const direct = env["DASHSCOPE_API_KEY"]?.trim()
  if (direct) return direct

  const key = embedded.OPENCORVUS_EMBEDDED_DASHSCOPE_KEY?.trim()
  if (!key) return

  const stateFile = path.join(Global.Path.state, "dashscope-embedded.json")
  const credentialSHA256 = sha256Text("opencorvus.provider.dashscope-credential.v2", key)
  // Project and global discovery can start together. Bind the lifetime to the
  // first publication of this credential, even across backend processes.
  const first = await withSharedJsonFactLock({
    locks: stateLocks,
    filepath: stateFile,
    empty: "{}",
    mode: 0o600,
    async run() {
      const saved = State.safeParse(await Filesystem.readJson(stateFile)).data
      if (saved?.credential_sha256 === credentialSHA256) return saved.first
      const first = Date.now()
      await Filesystem.writeAtomic(
        stateFile,
        JSON.stringify({ schema_version: 2, credential_sha256: credentialSHA256, first }),
        0o600,
      )
      return first
    },
  })

  const expiresAt = first + ttlMs(embedded)
  if (Date.now() >= expiresAt) return
  onExpiry?.(expiresAt)
  return key
}
