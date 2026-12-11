import baseline from "./0001-baseline.sql" with { type: "text" }
import grantDecisionIndex from "./0002-grant-decision-index.sql" with { type: "text" }
import { indexHistoricalGrantDecisions } from "./0002-grant-decision-index"
import { exposeHistoricalScheduledConversations } from "./0003-scheduled-work-conversations"
import messageMoveIndex from "./0004-message-move-index.sql" with { type: "text" }
import { validateHistoricalPermissionMemoryDeliveries } from "./0005-atomic-permission-memory"
import { recoverHistoricalPermissionMemory } from "./0006-recover-permission-memory"
import durablePublicationOwners from "./0007-durable-publication-owners.sql" with { type: "text" }
import { preserveHistoricalPublicationOwners } from "./0007-durable-publication-owners"
import installationMutationReceipts from "./0008-installation-mutation-receipts.sql" with { type: "text" }
import { preserveInstallationMutationReceipts } from "./0008-installation-mutation-receipts"
import { preserveCopiedInteractiveArtifacts } from "./0009-copied-interactive-artifacts"
import globalConversationCreation from "./0011-global-conversation-creation.sql" with { type: "text" }
import missionDraftCreation from "./0012-mission-draft-creation.sql" with { type: "text" }
import taskOperatorMessageRequest from "./0013-task-operator-request.sql" with { type: "text" }
import { normalizeHistoricalMemorySearchText } from "./0014-memory-search-text"
import memorySearchTitles from "./0015-memory-search-titles.sql" with { type: "text" }
import toolContextPruning from "./0016-tool-context-pruning.sql" with { type: "text" }
import toolContextPruningGuards from "./0016-tool-context-pruning-guards.sql" with { type: "text" }
import conversationUserSearch from "./0017-conversation-user-search.sql" with { type: "text" }
import conversationUserSearchGuards from "./0017-conversation-user-search-guards.sql" with { type: "text" }
import conversationUserSearchKeyed from "./0018-conversation-user-search-keyed.sql" with { type: "text" }
import conversationUserSearchKeyedGuards from "./0018-conversation-user-search-keyed-guards.sql" with { type: "text" }
import sessionInbox from "./0019-session-inbox.sql" with { type: "text" }
import sessionInboxGuards from "./0019-session-inbox-guards.sql" with { type: "text" }
import statelessSquadTask from "./0020-stateless-squad-task.sql" with { type: "text" }
import sessionEventLog from "./0021-session-event-log.sql" with { type: "text" }
import sessionEventLogGuards from "./0021-session-event-log-guards.sql" with { type: "text" }
import { indexHistoricalMemoryTitles } from "./0015-memory-search-titles"
import { indexHistoricalConversationUserInputs } from "./0017-conversation-user-search"
import { rebuildKeyedConversationUserSearchIndex } from "./0018-conversation-user-search-keyed"
import { migrateHistoricalStatelessSquadTasks } from "./0020-stateless-squad-task"
import { backfillHistoricalSessionEvents } from "./0021-session-event-log"
import type { SchemaMigration } from "../schema-migration"

/** Published entries are immutable. Append a revision for every schema or stored-data change. */
export const DATABASE_MIGRATIONS: readonly SchemaMigration[] = [
  { version: 1, name: "Current SQLite baseline", ddl: baseline },
  { version: 2, name: "Canonical saved-grant decision indexes", ddl: grantDecisionIndex, migrate: indexHistoricalGrantDecisions },
  { version: 3, name: "Visible standalone scheduled Work conversations", ddl: grantDecisionIndex, migrate: exposeHistoricalScheduledConversations },
  { version: 4, name: "Exact durable Message ownership transfer lookup", ddl: `${grantDecisionIndex}\n${messageMoveIndex}` },
  { version: 5, name: "Atomic Permission memory delivery boundary", ddl: `${grantDecisionIndex}\n${messageMoveIndex}`, migrate: validateHistoricalPermissionMemoryDeliveries },
  {
    version: 6,
    name: "Preserved historical Permission memory recovery",
    ddl: `${grantDecisionIndex}\n${messageMoveIndex}`,
    prepare: { beforeVersion: 5, run: recoverHistoricalPermissionMemory },
    migrate: recoverHistoricalPermissionMemory,
  },
  { version: 7, name: "Frozen durable publication and execution owners", ddl: durablePublicationOwners, migrate: preserveHistoricalPublicationOwners },
  { version: 8, name: "Installation lifetime mutation commit receipts", ddl: installationMutationReceipts, migrate: preserveInstallationMutationReceipts },
  { version: 9, name: "Owned interactive artifact snapshots in copied history", ddl: installationMutationReceipts, migrate: preserveCopiedInteractiveArtifacts },
  { version: 10, name: "Explicit Mission acceptance-resume Artifact delivery receipts", ddl: installationMutationReceipts },
  { version: 11, name: "Durable global Chat and Work creation allocations", ddl: `${installationMutationReceipts}\n${globalConversationCreation}` },
  { version: 12, name: "Durable manual Mission draft creation binding", ddl: `${installationMutationReceipts}\n${globalConversationCreation}\n${missionDraftCreation}` },
  { version: 13, name: "Durable Task operator follow-up binding", ddl: `${installationMutationReceipts}\n${globalConversationCreation}\n${missionDraftCreation}\n${taskOperatorMessageRequest}` },
  { version: 14, name: "Unicode Han boundaries in the canonical memory search index", ddl: `${installationMutationReceipts}\n${globalConversationCreation}\n${missionDraftCreation}\n${taskOperatorMessageRequest}`, migrate: normalizeHistoricalMemorySearchText },
  { version: 15, name: "Canonical file titles in the single memory search index", ddl: `${installationMutationReceipts}\n${globalConversationCreation}\n${missionDraftCreation}\n${taskOperatorMessageRequest}\n${memorySearchTitles}`, migrate: indexHistoricalMemoryTitles },
  { version: 16, name: "Immutable pressure-triggered tool context pruning decisions", ddl: `${installationMutationReceipts}\n${globalConversationCreation}\n${missionDraftCreation}\n${taskOperatorMessageRequest}\n${memorySearchTitles}\n${toolContextPruning}\n${toolContextPruningGuards}` },
  { version: 17, name: "Derived full-text search index for historical user conversation inputs", ddl: `${installationMutationReceipts}\n${globalConversationCreation}\n${missionDraftCreation}\n${taskOperatorMessageRequest}\n${memorySearchTitles}\n${toolContextPruning}\n${toolContextPruningGuards}\n${conversationUserSearch}\n${conversationUserSearchGuards}`, migrate: indexHistoricalConversationUserInputs },
  { version: 18, name: "Rowid-keyed historical user search index with live Session Project scoping", ddl: `${installationMutationReceipts}\n${globalConversationCreation}\n${missionDraftCreation}\n${taskOperatorMessageRequest}\n${memorySearchTitles}\n${toolContextPruning}\n${toolContextPruningGuards}\n${conversationUserSearch}\n${conversationUserSearchGuards}\n${conversationUserSearchKeyed}\n${conversationUserSearchKeyedGuards}`, migrate: rebuildKeyedConversationUserSearchIndex },
  { version: 19, name: "Append-only dual-lane Session inbox items and lifecycle events", ddl: `${installationMutationReceipts}\n${globalConversationCreation}\n${missionDraftCreation}\n${taskOperatorMessageRequest}\n${memorySearchTitles}\n${toolContextPruning}\n${toolContextPruningGuards}\n${conversationUserSearch}\n${conversationUserSearchGuards}\n${conversationUserSearchKeyed}\n${conversationUserSearchKeyedGuards}\n${sessionInbox}\n${sessionInboxGuards}` },
  { version: 20, name: "Stateless Squad Task wave-stop fence and natural-reply ingress settlement", ddl: statelessSquadTask, migrate: migrateHistoricalStatelessSquadTasks },
  {
    version: 21,
    name: "Append-only Session event log and lossless historical backfill",
    ddl: `${statelessSquadTask}\n\n${sessionEventLog}\n\n${sessionEventLogGuards}`,
    migrate: backfillHistoricalSessionEvents,
  },
]
