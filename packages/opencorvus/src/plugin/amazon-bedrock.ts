// Built-in Amazon Bedrock authentication plugin (AWS Profile / SSO + Bedrock API key).
// Synchronized from anomalyco/opencode packages/core/src/plugin/provider/amazon-bedrock.ts.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const AWS_PROFILE_METHOD_ID = "aws-profile"

export function discoverAwsProfiles(env: Record<string, string | undefined> = process.env): string[] {
  const home = os.homedir()
  const files = [
    env.AWS_CONFIG_FILE ?? path.join(home, ".aws", "config"),
    env.AWS_SHARED_CREDENTIALS_FILE ?? path.join(home, ".aws", "credentials"),
  ]
  const found = new Set<string>()
  for (let index = 0; index < files.length; index++) {
    let content = ""
    try {
      content = fs.readFileSync(files[index]!, "utf8")
    } catch {
      continue
    }
    for (const match of content.matchAll(/^\s*\[([^\]\r\n]+)\]/gm)) {
      const section = match[1]!.trim()
      if (!section) continue
      if (index === 1 || section === "default") {
        found.add(section)
      } else if (section.startsWith("profile ")) {
        const name = section.slice(8).trim()
        if (name) found.add(name)
      }
    }
  }
  return Array.from(found).sort((a, b) => a.localeCompare(b))
}

export async function AmazonBedrockAuthPlugin(_input: PluginInput): Promise<Hooks> {
  const profiles = discoverAwsProfiles()
  const profilePrompt =
    profiles.length > 0
      ? {
          type: "select" as const,
          key: "profile",
          message: `Select AWS profile (${profiles.length} found in ~/.aws)`,
          selectValue: profiles[0]!,
          options: [
            ...profiles.map((profile) => ({ label: profile, value: profile })),
            { label: "Enter custom profile name…", value: "__custom__" },
          ],
        }
      : {
          type: "text" as const,
          key: "profile",
          message: "AWS profile name",
          placeholder: "default",
          validate: (value: string) => (value.trim() ? undefined : "AWS profile name is required"),
        }

  const profilePrompts = [
    profilePrompt,
    ...(profiles.length > 0
      ? [
          {
            type: "text" as const,
            key: "customProfile",
            message: "Enter AWS profile name",
            placeholder: "my-sso-profile",
            when: { key: "profile", op: "eq" as const, value: "__custom__" },
            validate: (value: string) => (value.trim() ? undefined : "AWS profile name is required"),
          },
        ]
      : []),
    {
      type: "text" as const,
      key: "region",
      message: "AWS region (optional)",
      placeholder: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1",
    },
  ]

  return {
    auth: {
      provider: "amazon-bedrock",
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth) return {}
        const region =
          ((auth.type === "external" || auth.type === "api") && auth.metadata?.region?.trim()) ||
          process.env.AWS_REGION ||
          process.env.AWS_DEFAULT_REGION ||
          "us-east-1"

        if (auth.type === "api") {
          return {
            region,
            apiKey: auth.key,
          }
        }
        if (auth.type === "external" && auth.methodID === AWS_PROFILE_METHOD_ID) {
          const profile = auth.metadata?.profile?.trim()
          const { fromNodeProviderChain } = await import("@aws-sdk/credential-providers")
          return {
            region,
            ...(profile ? { profile } : {}),
            credentialProvider: fromNodeProviderChain(profile ? { profile } : {}),
          }
        }
        return {}
      },
      methods: [
        {
          id: AWS_PROFILE_METHOD_ID,
          type: "external",
          label: "AWS profile (SSO or named profile)",
          preferred: true,
          prompts: profilePrompts,
          async authorize(inputs = {}) {
            const selected = inputs.profile === "__custom__" ? inputs.customProfile : inputs.profile
            const profile = selected?.trim()
            if (!profile) return { type: "failed" as const }
            const region = inputs.region?.trim()
            return {
              type: "success" as const,
              methodID: AWS_PROFILE_METHOD_ID,
              metadata: {
                profile,
                ...(region ? { region } : {}),
              },
            }
          },
        },
        {
          id: "bedrock-api-key",
          type: "api",
          label: "Bedrock API key",
          prompts: [
            {
              type: "text",
              key: "region",
              message: "AWS region (optional)",
              placeholder: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1",
            },
          ],
        },
      ],
    },
  }
}
