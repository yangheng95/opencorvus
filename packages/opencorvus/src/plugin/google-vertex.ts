// Built-in Google Vertex AI authentication plugin (gcloud ADC / environment + Express API key).
// Synchronized from anomalyco/opencode packages/core/src/plugin/provider/google-vertex.ts.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const ADC_METHOD_ID = "google-adc"

function resolveGcloudConfigDir(env: Record<string, string | undefined> = process.env): string {
  const home = os.homedir()
  if (env.CLOUDSDK_CONFIG) {
    if (env.CLOUDSDK_CONFIG === "~") return home
    if (env.CLOUDSDK_CONFIG.startsWith("~/")) return path.join(home, env.CLOUDSDK_CONFIG.slice(2))
    return env.CLOUDSDK_CONFIG
  }
  if (process.platform === "win32" && env.APPDATA) {
    return path.join(env.APPDATA, "gcloud")
  }
  return path.join(home, ".config", "gcloud")
}

export function discoverGoogleCloudConfig(env: Record<string, string | undefined> = process.env): {
  projects: string[]
  locations: string[]
} {
  const gcloudDir = resolveGcloudConfigDir(env)
  const safeRead = (filepath: string) => {
    try {
      return fs.readFileSync(filepath, "utf8")
    } catch {
      return undefined
    }
  }
  const active = `config_${(safeRead(path.join(gcloudDir, "active_config")) ?? "").trim() || "default"}`
  let configNames: string[] = []
  try {
    configNames = fs
      .readdirSync(path.join(gcloudDir, "configurations"))
      .filter((name) => name.startsWith("config_"))
      .sort((a, b) => Number(b === active) - Number(a === active) || a.localeCompare(b))
  } catch {
    configNames = []
  }

  const contents = configNames.map((name) => safeRead(path.join(gcloudDir, "configurations", name)) ?? "")
  let adcProject: string | undefined
  const adcRaw = safeRead(path.join(gcloudDir, "application_default_credentials.json"))
  if (adcRaw) {
    try {
      const parsed = JSON.parse(adcRaw) as { quota_project_id?: unknown }
      if (typeof parsed.quota_project_id === "string" && parsed.quota_project_id.trim()) {
        adcProject = parsed.quota_project_id.trim()
      }
    } catch {
      adcProject = undefined
    }
  }

  const envProject =
    env.GOOGLE_VERTEX_PROJECT ?? env.GOOGLE_CLOUD_PROJECT ?? env.GCP_PROJECT ?? env.GCLOUD_PROJECT
  const projects = Array.from(
    new Set(
      [
        envProject,
        ...contents.map((content) => content.match(/^project\s*=\s*(\S+)/m)?.[1]),
        adcProject,
      ].filter((value): value is string => typeof value === "string" && value.trim().length > 0),
    ),
  )

  const envLocation = env.GOOGLE_VERTEX_LOCATION ?? env.GOOGLE_CLOUD_LOCATION ?? env.VERTEX_LOCATION
  const locations = Array.from(
    new Set(
      [
        envLocation ?? "global",
        "global",
        "us",
        "eu",
        "us-central1",
        ...contents.flatMap((content) =>
          Array.from(content.matchAll(/^region\s*=\s*(\S+)/gm), (match) => match[1]!),
        ),
      ].filter((value): value is string => typeof value === "string" && value.trim().length > 0),
    ),
  )

  return { projects, locations }
}

function createVertexAuthPlugin(providerID: "google-vertex" | "google-vertex-anthropic") {
  return async function VertexAuthPlugin(_input: PluginInput): Promise<Hooks> {
    const discovered = discoverGoogleCloudConfig()
    const projectPrompts =
      discovered.projects.length > 0
        ? [
            {
              type: "select" as const,
              key: "project",
              message: `Google Cloud project (${discovered.projects.length} found in gcloud config)`,
              selectValue: discovered.projects[0]!,
              options: [
                ...discovered.projects.map((project) => ({ label: project, value: project })),
                { label: "Enter custom project ID…", value: "__custom__" },
              ],
            },
            {
              type: "text" as const,
              key: "customProject",
              message: "Enter Google Cloud project ID",
              placeholder: "my-gcp-project",
              when: { key: "project", op: "eq" as const, value: "__custom__" },
              validate: (value: string) => (value.trim() ? undefined : "Project ID is required"),
            },
          ]
        : [
            {
              type: "text" as const,
              key: "project",
              message: "Google Cloud project ID",
              placeholder: "my-gcp-project",
              validate: (value: string) => (value.trim() ? undefined : "Project ID is required"),
            },
          ]

    const locationPrompts = [
      {
        type: "select" as const,
        key: "location",
        message: "Vertex AI location",
        selectValue: discovered.locations[0] ?? "global",
        options: [
          ...discovered.locations.map((loc) => ({
            label: loc,
            value: loc,
            ...(loc === "global" ? { hint: "Serves the most models" } : {}),
          })),
          { label: "Enter custom region…", value: "__custom__" },
        ],
      },
      {
        type: "text" as const,
        key: "customLocation",
        message: "Enter Vertex AI location",
        placeholder: "us-central1",
        when: { key: "location", op: "eq" as const, value: "__custom__" },
        validate: (value: string) => (value.trim() ? undefined : "Location is required"),
      },
    ]

    return {
      auth: {
        provider: providerID,
        async loader(getAuth) {
          const auth = await getAuth()
          if (!auth) return {}
          if (auth.type === "api" && providerID === "google-vertex") {
            return {
              apiKey: auth.key,
              ...(auth.metadata?.location ? { location: auth.metadata.location } : { location: "global" }),
            }
          }
          if (auth.type === "external" && auth.methodID === ADC_METHOD_ID) {
            const project = auth.metadata?.project?.trim()
            const location = auth.metadata?.location?.trim() || "global"
            const baseURL =
              providerID === "google-vertex-anthropic" && project && (location === "eu" || location === "us")
                ? `https://aiplatform.${location}.rep.googleapis.com/v1/projects/${project}/locations/${location}/publishers/anthropic/models`
                : undefined
            return {
              ...(project ? { project } : {}),
              location,
              ...(baseURL ? { baseURL } : {}),
            }
          }
          return {}
        },
        methods: [
          {
            id: ADC_METHOD_ID,
            type: "external",
            label: "Google Cloud credentials (gcloud auth or environment)",
            preferred: true,
            prompts: [...projectPrompts, ...locationPrompts],
            async authorize(inputs = {}) {
              const rawProject = inputs.project === "__custom__" ? inputs.customProject : inputs.project
              const rawLocation = inputs.location === "__custom__" ? inputs.customLocation : inputs.location
              const project = rawProject?.trim()
              const location = rawLocation?.trim() || "global"
              if (!project) return { type: "failed" as const }
              return {
                type: "success" as const,
                methodID: ADC_METHOD_ID,
                metadata: { project, location },
              }
            },
          },
          ...(providerID === "google-vertex"
            ? [
                {
                  id: "vertex-api-key",
                  type: "api" as const,
                  label: "Vertex Express API key",
                },
              ]
            : []),
        ],
      },
    }
  }
}

export const GoogleVertexAuthPlugin = createVertexAuthPlugin("google-vertex")
export const GoogleVertexAnthropicAuthPlugin = createVertexAuthPlugin("google-vertex-anthropic")
