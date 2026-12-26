import { ArtifactSpaceChanged } from "./events"
import {
  notifyRemovedForMessageInTransaction,
  notifySessionArchiveChangedInTransaction,
  removeSessionFilePartInTransaction,
  syncAssistantFilePartInTransaction,
  syncEngineArtifactInTransaction,
  syncMessageInTransaction,
  refreshSpaceOwner,
  syncInteractiveArtifactInTransaction,
  syncToolOutcomeAttachmentsInTransaction,
} from "./indexer"
import { getArtifactSpaceEntry, listArtifactSpace, setArtifactSpacePin } from "./query"

export const ArtifactSpace = {
  Event: {
    Changed: ArtifactSpaceChanged,
  },
  list: listArtifactSpace,
  get: getArtifactSpaceEntry,
  setPin: setArtifactSpacePin,
  syncInteractiveArtifactInTransaction,
  syncToolOutcomeAttachmentsInTransaction,
  syncAssistantFilePartInTransaction,
  syncEngineArtifactInTransaction,
  syncMessageInTransaction,
  refreshSpaceOwner,
  removeSessionFilePartInTransaction,
  notifyRemovedForMessageInTransaction,
  notifySessionArchiveChangedInTransaction,
} as const

export type { ArtifactSpaceListQuery } from "./query"
export type { ToolAttachmentInput } from "./indexer"
