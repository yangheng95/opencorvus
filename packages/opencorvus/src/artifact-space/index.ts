import { ArtifactSpaceChanged } from "./events"
import {
  notifyRemovedForMessageInTransaction,
  notifySessionArchiveChangedInTransaction,
  removeSessionFilePartInTransaction,
  syncAssistantFilePartInTransaction,
  syncEngineArtifactInTransaction,
  syncTaskArtifactSnapshotInTransaction,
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
  syncTaskArtifactSnapshotInTransaction,
  syncMessageInTransaction,
  refreshSpaceOwner,
  removeSessionFilePartInTransaction,
  notifyRemovedForMessageInTransaction,
  notifySessionArchiveChangedInTransaction,
} as const
