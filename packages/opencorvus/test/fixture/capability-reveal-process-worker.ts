import "../../src/application/composition"
import fs from "node:fs/promises"
import path from "node:path"
import { tool } from "ai"
import z from "zod"
import { capabilityRef } from "@opencorvus-ai/util/capability-ref"
import { Instance } from "@/project/instance"
import { createCapabilityCatalogSnapshot } from "@/capability/catalog"
import {
  CapabilitySearchInput,
  createCapabilityCatalogProjection,
  createCapabilityCatalogSource,
  createCapabilityCatalogViewEntry,
  createCapabilityDescriptor,
} from "@/capability/descriptor"
import { bindHarnessProjection, createHarnessGrantSet } from "@/capability/harness-projection"
import { capabilityRevealState } from "@/capability/reveal-receipt"
import { CapabilityRevealConflictError, createCapabilityRevealOwner } from "@/capability/reveal-owner"

type WorkerState = {
  occurrenceID: string
  sessionID: string
  messageID: string
  callID: string
  toolPartID: string
}

const [projectDirectory, statePath, workerID] = process.argv.slice(2)
if (!projectDirectory || !statePath || !workerID) {
  throw new Error("Capability reveal process worker requires project directory, state path, and worker ID.")
}

const state = JSON.parse(await fs.readFile(statePath, "utf8")) as WorkerState
const readyPath = `${statePath}.${workerID}.ready`
const releasePath = `${statePath}.release`
const SHA_A = "a".repeat(64)
const SHA_B = "b".repeat(64)
const searchRef = capabilityRef({
  kind: "tool",
  source: "platform",
  owner_ref: "tool-registry",
  local_ref: "capability_search",
})
const readRef = capabilityRef({
  kind: "tool",
  source: "platform",
  owner_ref: "tool-registry",
  local_ref: "read",
})

function liveCatalog() {
  const search = createCapabilityDescriptor({
    ref: searchRef,
    name: "Capability search",
    description: "Search and activate capabilities.",
    aliases: [],
    search_terms: ["discover"],
    behavior: { kind: "call_tool", tool_ref: searchRef },
  })
  const read = createCapabilityDescriptor({
    ref: readRef,
    name: "Read",
    description: "Read one exact file.",
    aliases: [],
    search_terms: ["file"],
    behavior: { kind: "call_tool", tool_ref: readRef },
  })
  const snapshot = createCapabilityCatalogSnapshot({
    context: { caller: "conversation", context_ref: "conversation:work", context_revision: SHA_A },
    sources: [
      createCapabilityCatalogSource({
        owner_ref: "tool-registry",
        owner_revision: SHA_A,
        descriptors: [search, read],
        sets: [],
      }),
    ],
    projections: [
      createCapabilityCatalogProjection({
        owner_ref: "tool-registry",
        projection_revision: SHA_B,
        entries: [search, read].map((descriptor) =>
          createCapabilityCatalogViewEntry({
            descriptor_ref: descriptor.ref,
            descriptor_digest: descriptor.metadata_digest,
            discoverable_by: ["conversation"],
            availability: "visible",
            next_owner: { kind: "call_tool", tool_id: descriptor.ref.local_ref },
          }),
        ),
      }),
    ],
  })
  return { snapshot, mcpToolParentBindings: [] as const }
}

await Instance.provide({
  directory: path.resolve(projectDirectory),
  fn: async () => {
    const catalog = liveCatalog()
    const harness = bindHarnessProjection(
      createHarnessGrantSet({
        context: { kind: "conversation", agent_id: "work" },
        owner_revision: SHA_A,
        grants: [searchRef, readRef].map((ref) => ({ ref, access: "discover_execute" as const })),
      }),
      { catalogRevision: catalog.snapshot.catalog_revision },
    )
    const owner = createCapabilityRevealOwner({
      occurrenceID: state.occurrenceID,
      initialState: capabilityRevealState([], {
        providerNames: ["capability_search"],
        definitionDigest: "e".repeat(64),
        payloadChars: 120,
        payloadTokens: 30,
      }, new Map()),
      async loadLiveCatalog() {
        return { catalog, harness }
      },
      async materialize(_requestedRef, executableRef) {
        await fs.writeFile(readyPath, workerID)
        const deadline = Date.now() + 20_000
        while (true) {
          try {
            await fs.access(releasePath)
            break
          } catch {
            if (Date.now() >= deadline) throw new Error("Capability reveal process barrier timed out.")
            await new Promise((resolve) => setTimeout(resolve, 20))
          }
        }
        return {
          providerName: executableRef.local_ref,
          executableRef,
          tool: tool({
            description: "Read one exact file.",
            inputSchema: z.object({ path: z.string() }).strict(),
            async execute() {
              return { output: "unused", title: "Read", metadata: {} }
            },
          }),
        }
      },
    })
    const params = CapabilitySearchInput.parse({ queries: ["read"], exact_refs: [readRef] })
    try {
      const result = await owner.execute(params, {
        callID: state.callID,
        messageID: state.messageID,
        sessionID: state.sessionID,
        toolPartID: state.toolPartID,
      })
      process.stdout.write(`CAPABILITY_REVEAL_RESULT=${JSON.stringify({ status: "fulfilled", metadata: result.metadata })}\n`)
    } catch (error) {
      if (!(error instanceof CapabilityRevealConflictError)) throw error
      process.stdout.write(
        `CAPABILITY_REVEAL_RESULT=${JSON.stringify({ status: "conflict", name: error.name, message: error.message })}\n`,
      )
    }
  },
})
