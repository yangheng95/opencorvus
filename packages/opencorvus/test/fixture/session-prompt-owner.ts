import { Instance } from "@/project/instance"
import { SessionPromptOwner } from "@/session/prompt/owner"

export function holdPromptOwner(sessionID: string) {
  const held = SessionPromptOwner.acquire({ sessionID, projectID: Instance.project.id, directory: Instance.directory })
  if (!held.acquired) throw new Error(`Session ${sessionID} has a peer owner`)
  return {
    generation: held.authority.generation,
    [Symbol.dispose]() {
      SessionPromptOwner.release(held.authority)
    },
  }
}
