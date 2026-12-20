import { readdir } from "node:fs/promises"
import path from "node:path"
import { Flag } from "@/flag/flag"
import { claudeHome, codexHome, dshHome } from "@/util/external-homes"
import { Filesystem } from "@/util/filesystem"
import { parseSafeCordisYaml } from "@/util/safe-cordis-yaml"
import { parseSimpleToml, type TomlTable } from "@/util/simple-toml"
import { type RawExternalServerSpec, isRecord, readBoundedText, detectNativeEquivalent } from "./discovery-candidate"


function parseJsonServerMap(
  map: Record<string, unknown>,
  meta: {
    ecosystem: "claude" | "cursor"
    sourceScope: "global" | "project"
    sourceLabel: string
    sourcePath: string
  },
  out: RawExternalServerSpec[],
) {
  for (const [name, value] of Object.entries(map)) {
    if (!isRecord(value)) continue
    const command = typeof value.command === "string" ? value.command : undefined
    const args = Array.isArray(value.args)
      ? value.args.filter((item): item is string => typeof item === "string")
      : undefined
    const url =
      typeof value.url === "string"
        ? value.url
        : typeof value.httpUrl === "string"
          ? value.httpUrl
          : undefined
    if (!command && !url) continue
    const timeoutMs =
      typeof value.timeout === "number" && Number.isInteger(value.timeout) && value.timeout > 0
        ? value.timeout
        : undefined
    out.push({
      ...meta,
      name,
      command,
      args,
      cwd: typeof value.cwd === "string" ? value.cwd : undefined,
      url,
      transportHint: typeof value.type === "string" ? value.type : typeof value.transport === "string" ? value.transport : undefined,
      headers: isRecord(value.headers) ? value.headers : undefined,
      env: isRecord(value.env) ? value.env : isRecord(value.environment) ? value.environment : undefined,
      timeoutMs,
      disabled: value.disabled === true || value.enabled === false,
    })
  }
}

export async function collectClaudeSpecs(
  home: string,
  projectDir: string | undefined,
  specs: RawExternalServerSpec[],
  issues: Array<{ sourcePath: string; message: string }>,
) {
  const claudeJsonPath = path.join(home, ".claude.json")
  try {
    const text = await readBoundedText(claudeJsonPath)
    if (text) {
      const parsed = JSON.parse(text) as unknown
      if (isRecord(parsed)) {
        if (isRecord(parsed.mcpServers)) {
          parseJsonServerMap(
            parsed.mcpServers,
            {
              ecosystem: "claude",
              sourceScope: "global",
              sourceLabel: "Claude Code (~/.claude.json)",
              sourcePath: claudeJsonPath,
            },
            specs,
          )
        }
        if (projectDir && isRecord(parsed.projects)) {
          const targetProjectKey = Filesystem.normalizeForCompare(path.resolve(projectDir))
          for (const [projPath, projConfig] of Object.entries(parsed.projects)) {
            if (!isRecord(projConfig) || !isRecord(projConfig.mcpServers)) continue
            if (Filesystem.normalizeForCompare(path.resolve(projPath)) !== targetProjectKey) continue
            parseJsonServerMap(
              projConfig.mcpServers,
              {
                ecosystem: "claude",
                sourceScope: "project",
                sourceLabel: "Claude Code (project ~/.claude.json)",
                sourcePath: claudeJsonPath,
              },
              specs,
            )
          }
        }
      }
    }
  } catch (error) {
    issues.push({
      sourcePath: claudeJsonPath,
      message: error instanceof Error ? error.message : String(error),
    })
  }

  const claudeSettingsPath = path.join(claudeHome(home), "settings.json")
  try {
    const text = await readBoundedText(claudeSettingsPath)
    if (text) {
      const parsed = JSON.parse(text) as unknown
      if (isRecord(parsed) && isRecord(parsed.mcpServers)) {
        parseJsonServerMap(
          parsed.mcpServers,
          {
            ecosystem: "claude",
            sourceScope: "global",
            sourceLabel: "Claude Code (~/.claude/settings.json)",
            sourcePath: claudeSettingsPath,
          },
          specs,
        )
      }
    }
  } catch (error) {
    issues.push({
      sourcePath: claudeSettingsPath,
      message: error instanceof Error ? error.message : String(error),
    })
  }

  if (projectDir && !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) {
    const projectMcpJson = path.join(projectDir, ".mcp.json")
    try {
      const text = await readBoundedText(projectMcpJson)
      if (text) {
        const parsed = JSON.parse(text) as unknown
        if (isRecord(parsed)) {
          const serverMap = isRecord(parsed.mcpServers) ? parsed.mcpServers : parsed
          parseJsonServerMap(
            serverMap,
            {
              ecosystem: "claude",
              sourceScope: "project",
              sourceLabel: "Workspace (.mcp.json)",
              sourcePath: projectMcpJson,
            },
            specs,
          )
        }
      }
    } catch (error) {
      issues.push({
        sourcePath: projectMcpJson,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

function parseCodexTomlTable(
  parsed: TomlTable,
  meta: { sourceScope: "global" | "project"; sourceLabel: string; sourcePath: string },
  out: RawExternalServerSpec[],
) {
  const servers = parsed.mcp_servers
  if (!isRecord(servers)) return
  for (const [name, entry] of Object.entries(servers)) {
    if (!isRecord(entry)) continue
    const command = typeof entry.command === "string" ? entry.command : undefined
    const args = Array.isArray(entry.args)
      ? entry.args.filter((item): item is string => typeof item === "string")
      : undefined
    const url = typeof entry.url === "string" ? entry.url : undefined
    if (!command && !url) continue
    const envHttpHeaders: Record<string, string> = {}
    if (isRecord(entry.env_http_headers)) {
      for (const [k, v] of Object.entries(entry.env_http_headers)) {
        if (typeof v === "string" && v.trim()) envHttpHeaders[k] = v.trim()
      }
    }
    const timeoutSec =
      typeof entry.tool_timeout_sec === "number"
        ? entry.tool_timeout_sec
        : typeof entry.startup_timeout_sec === "number"
          ? entry.startup_timeout_sec
          : undefined
    const timeoutMs =
      timeoutSec !== undefined && Number.isFinite(timeoutSec) && timeoutSec > 0
        ? Math.round(timeoutSec * 1000)
        : undefined
    out.push({
      ecosystem: "codex",
      ...meta,
      name,
      command,
      args,
      cwd: typeof entry.cwd === "string" ? entry.cwd : undefined,
      url,
      headers: isRecord(entry.http_headers) ? entry.http_headers : undefined,
      env: isRecord(entry.env) ? entry.env : undefined,
      bearerTokenEnvVar: typeof entry.bearer_token_env_var === "string" ? entry.bearer_token_env_var.trim() : undefined,
      ...(Object.keys(envHttpHeaders).length > 0 ? { envHttpHeaders } : {}),
      timeoutMs,
      disabled: entry.enabled === false,
    })
  }
}

export async function collectCodexSpecs(
  env: NodeJS.ProcessEnv,
  home: string,
  projectDir: string | undefined,
  specs: RawExternalServerSpec[],
  issues: Array<{ sourcePath: string; message: string }>,
) {
  const globalToml = path.join(codexHome(env, home), "config.toml")
  try {
    const text = await readBoundedText(globalToml)
    if (text) {
      parseCodexTomlTable(
        parseSimpleToml(text),
        {
          sourceScope: "global",
          sourceLabel: "OpenAI Codex (config.toml)",
          sourcePath: globalToml,
        },
        specs,
      )
    }
  } catch (error) {
    issues.push({
      sourcePath: globalToml,
      message: error instanceof Error ? error.message : String(error),
    })
  }

  if (projectDir && !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) {
    const projectToml = path.join(projectDir, ".codex", "config.toml")
    try {
      const text = await readBoundedText(projectToml)
      if (text) {
        parseCodexTomlTable(
          parseSimpleToml(text),
          {
            sourceScope: "project",
            sourceLabel: "OpenAI Codex (.codex/config.toml)",
            sourcePath: projectToml,
          },
          specs,
        )
      }
    } catch (error) {
      issues.push({
        sourcePath: projectToml,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

function collectDshPatchEntries(
  node: unknown,
  meta: { sourceScope: "global" | "project"; sourceLabel: string; sourcePath: string },
  out: RawExternalServerSpec[],
) {
  if (!node) return
  if (Array.isArray(node)) {
    for (const item of node) collectDshPatchEntries(item, meta, out)
    return
  }
  if (!isRecord(node)) return

  if (Array.isArray(node.plugins)) {
    collectDshPatchEntries(node.plugins, meta, out)
  }

  const pkgName = typeof node.name === "string" ? node.name.trim() : ""
  if (!pkgName) return

  if (pkgName === "@deepseek-ai/dsh-mcp-client") {
    const cfg = isRecord(node.config) ? node.config : {}
    const serverName =
      typeof cfg.serverName === "string" && cfg.serverName.trim()
        ? cfg.serverName.trim()
        : typeof node.id === "string" && node.id.trim()
          ? node.id.trim().replace(/^mcp[-_]/i, "")
          : "dsh-mcp"
    const command = typeof cfg.command === "string" ? cfg.command : undefined
    const args = Array.isArray(cfg.args)
      ? cfg.args.filter((item): item is string => typeof item === "string")
      : undefined
    const url = typeof cfg.url === "string" ? cfg.url : undefined
    const mergedEnv: Record<string, unknown> = {
      ...(isRecord(cfg.env) ? cfg.env : {}),
      ...(isRecord(node.env) ? node.env : {}),
    }
    out.push({
      ecosystem: "dsh",
      ...meta,
      name: serverName,
      command,
      args,
      cwd: typeof cfg.cwd === "string" ? cfg.cwd : undefined,
      url,
      transportHint: typeof cfg.transport === "string" ? cfg.transport : undefined,
      headers: isRecord(cfg.headers) ? cfg.headers : undefined,
      env: Object.keys(mergedEnv).length > 0 ? mergedEnv : undefined,
      disabled: node.enabled === false || cfg.enabled === false,
      pluginPackageName: pkgName,
    })
    return
  }

  // Check if this DSH plugin matches a built-in native capability equivalent
  if (detectNativeEquivalent(pkgName, [pkgName])) {
    out.push({
      ecosystem: "dsh",
      ...meta,
      name: pkgName,
      pluginPackageName: pkgName,
    })
  }
}

export async function collectDshSpecs(
  env: NodeJS.ProcessEnv,
  home: string,
  projectDir: string | undefined,
  specs: RawExternalServerSpec[],
  issues: Array<{ sourcePath: string; message: string }>,
) {
  const root = dshHome(env, home)
  const globalPatchCandidates: Array<{ file: string; label: string }> = [
    { file: path.join(root, "cordis.patch.yml"), label: "DeepSeek Harness (cordis.patch.yml)" },
    { file: path.join(root, "cordis.patch.yaml"), label: "DeepSeek Harness (cordis.patch.yaml)" },
  ]
  const profilesDir = path.join(root, "profiles")
  if (await Filesystem.isDir(profilesDir)) {
    const entries = await readdir(profilesDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue
      globalPatchCandidates.push(
        {
          file: path.join(profilesDir, entry.name, "cordis.patch.yml"),
          label: `DeepSeek Harness (profile: ${entry.name})`,
        },
        {
          file: path.join(profilesDir, entry.name, "cordis.patch.yaml"),
          label: `DeepSeek Harness (profile: ${entry.name})`,
        },
      )
    }
  }

  for (const candidate of globalPatchCandidates) {
    try {
      const text = await readBoundedText(candidate.file)
      if (!text) continue
      collectDshPatchEntries(
        parseSafeCordisYaml(text),
        {
          sourceScope: "global",
          sourceLabel: candidate.label,
          sourcePath: candidate.file,
        },
        specs,
      )
    } catch (error) {
      issues.push({
        sourcePath: candidate.file,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  if (projectDir && !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) {
    for (const rel of [
      path.join(".dsh", "cordis.patch.yml"),
      path.join(".dsh", "cordis.patch.yaml"),
    ]) {
      const projectPatch = path.join(projectDir, rel)
      try {
        const text = await readBoundedText(projectPatch)
        if (!text) continue
        collectDshPatchEntries(
          parseSafeCordisYaml(text),
          {
            sourceScope: "project",
            sourceLabel: "DeepSeek Harness (.dsh/cordis.patch.yml)",
            sourcePath: projectPatch,
          },
          specs,
        )
      } catch (error) {
        issues.push({
          sourcePath: projectPatch,
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
}

export async function collectCursorSpecs(
  home: string,
  projectDir: string | undefined,
  specs: RawExternalServerSpec[],
  issues: Array<{ sourcePath: string; message: string }>,
) {
  const globalCursor = path.join(home, ".cursor", "mcp.json")
  try {
    const text = await readBoundedText(globalCursor)
    if (text) {
      const parsed = JSON.parse(text) as unknown
      if (isRecord(parsed) && isRecord(parsed.mcpServers)) {
        parseJsonServerMap(
          parsed.mcpServers,
          {
            ecosystem: "cursor",
            sourceScope: "global",
            sourceLabel: "Cursor (~/.cursor/mcp.json)",
            sourcePath: globalCursor,
          },
          specs,
        )
      }
    }
  } catch (error) {
    issues.push({
      sourcePath: globalCursor,
      message: error instanceof Error ? error.message : String(error),
    })
  }

  if (projectDir && !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) {
    const projectCursor = path.join(projectDir, ".cursor", "mcp.json")
    try {
      const text = await readBoundedText(projectCursor)
      if (text) {
        const parsed = JSON.parse(text) as unknown
        if (isRecord(parsed) && isRecord(parsed.mcpServers)) {
          parseJsonServerMap(
            parsed.mcpServers,
            {
              ecosystem: "cursor",
              sourceScope: "project",
              sourceLabel: "Cursor (.cursor/mcp.json)",
              sourcePath: projectCursor,
            },
            specs,
          )
        }
      }
    } catch (error) {
      issues.push({
        sourcePath: projectCursor,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
}
