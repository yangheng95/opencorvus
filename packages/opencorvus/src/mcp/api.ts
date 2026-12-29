import "./assembly"
export {
  hostProcessAuthority,
  taskProcessAuthority,
  Resource,
  ToolsChanged,
  ResourcesChanged,
  PromptsChanged,
  BrowserOpenFailed,
  Failed,
  AuthorizationRequiredError,
  ConnectionConfigurationChangedError,
  ConnectionFailedError,
  type AppToolBinding,
  Status,
  type ScopedCapabilitySnapshot,
  CatalogBindingStaleError,
  type ScopedConnectionOwner,
  type CatalogMetadataBinding,
} from "./contracts"
export {
  appToolBinding,
  toolAuthorityBinding,
  exactToolAssertion,
  toolDefinitionDigest,
  copyAppToolBinding,
  bindAppToolResult,
  appToolResult,
  callToolWithTaskRecovery,
} from "./tool-binding"
export {
  withBoundAppClient,
  prompts,
  resources,
  resourcesForServers,
  readResource,
  withAppClient,
} from "./resources-prompts"
export { createScopedConnectionOwner } from "./scoped-connections"
export {
  inspectScopedCapabilitySnapshot,
  inspectScopedCapabilities,
  scopedTool,
  exactScopedTool,
  scopedToolInfo,
  callScopedTool,
} from "./scoped-tools"
export { materializeRemoteRequest, createRemoteTransport } from "./remote-transport"
export { add, connect, disconnect } from "./project-connections"
export {
  RemoveConfiguredInput,
  ConfigureRequest,
  ConfigureInput,
  configure,
  removeConfigured,
  McpConfigReconciliationScopeError,
  prepareProjectConfigReconciliation,
} from "./config-mutation"
export { assertCredentialIdentity } from "./config-admission"
export { projectStatus, status, observedCatalogSnapshot, discoveredTools, DiscoveredToolSummary } from "./project-catalog"
export { runtimeToolName } from "./catalog-bindings"
export { exactCatalogTool } from "./project-tools"
export { clients, connectionStats } from "./instance-state"
export { TestHooks } from "./test-hooks"
export {
  startAuth,
  debugAuthProbe,
  authenticate,
  removeAuth,
  supportsOAuth,
  hasStoredTokens,
  projectAuthEntries,
  type AuthStatus,
  getAuthStatus,
} from "./oauth"
export { finishAuthCallback } from "./oauth-finish"
