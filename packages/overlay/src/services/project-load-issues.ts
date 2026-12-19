import type { ProjectLoadIssue } from "../store/app"
import { formatErrorSummary } from "../utils/error-details"

type ResourceIssue = { resource: string; message: string }
type LoadResults = {
  tasks?: PromiseSettledResult<unknown>
  meta?: PromiseSettledResult<unknown>
  config?: PromiseSettledResult<readonly ResourceIssue[]>
  extensions?: PromiseSettledResult<{ issues: readonly ResourceIssue[] }>
}

export function collectProjectLoadIssues(results: LoadResults): ProjectLoadIssue[] {
  const issues: ProjectLoadIssue[] = []
  const resources = Object.keys(results) as (keyof LoadResults)[]
  for (const resource of resources) {
    const result = results[resource]
    if (result?.status === "rejected") issues.push({ resource, message: formatErrorSummary(result.reason) })
  }
  for (const resource of resources) {
    let nested: readonly ResourceIssue[] = []
    if (resource === "config" && results.config?.status === "fulfilled") nested = results.config.value
    if (resource === "extensions" && results.extensions?.status === "fulfilled") nested = results.extensions.value.issues
    for (const issue of nested) issues.push({ resource, message: `${issue.resource}: ${issue.message}` })
  }
  return issues
}
