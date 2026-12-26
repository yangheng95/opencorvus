import type { OpenCorvusClient, PermissionRequest } from "@opencorvus-ai/sdk"

export async function durablePendingPermissionsForSession(input: {
  sdk: OpenCorvusClient
  sessionID: string
  directory?: string
  signal?: AbortSignal
}): Promise<PermissionRequest[]> {
  const { data } = await input.sdk.session.conversation(
    { sessionID: input.sessionID, directory: input.directory },
    { throwOnError: true, signal: input.signal },
  )
  return data.pendingPermissions.map(({ orderKey: _order, ...request }) => request)
}
