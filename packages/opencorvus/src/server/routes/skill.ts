import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { HttpEmptyQuery } from "../query-schema"
import z from "zod"
import { ConfigCandidateValidationError } from "@/config/candidate-error"
import { Skill } from "@/skill/skill"
import { ImportError as SkillImportError } from "@/skill/manager-bundles"
import { SkillManager } from "@/skill/manager"
import { PackageUpdateClient } from "@/package-update/client"
import { SkillMount } from "@/skill/mounts"
import { ExpertSquadIDSchema } from "@/expert-squad/id"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { SkillMarket } from "@/skill/market"
import { assertActiveProjectSession } from "../active-project-session"
import {
  BAD_REQUEST_SCHEMA,
  SkillMarketInputErrorResponse,
  StoredConfigConflictResponse,
  badRequestOrNamedErrorResponse,
  errors,
  globalConfigMutationBadRequestResponse,
  globalConfigMutationConflictResponse,
  namedErrorResponse,
  projectConfigWriteBadRequestResponse,
  respondGlobalConfigMutationError,
} from "../error"

async function assertInputSessionInActiveProject(input: object): Promise<void> {
  if ("sessionID" in input && typeof input.sessionID === "string") {
    await assertActiveProjectSession(input.sessionID)
  }
}

const SkillInvalidErrorSchema = z
  .object({
    name: z.literal("SkillInvalidError"),
    data: z.object({
      path: z.string(),
      message: z.string().optional(),
      issues: z.array(z.record(z.string(), z.unknown())).optional(),
    }),
  })
  .meta({ ref: "SkillInvalidError" })

const SkillOwnershipErrorSchema = z
  .object({
    name: z.literal("SkillOwnershipError"),
    data: z.object({
      target: z.string(),
      message: z.string(),
    }),
  })
  .meta({ ref: "SkillOwnershipError" })

const SkillMountBadRequest = badRequestOrNamedErrorResponse(
  "Invalid skill mount query or unknown expert squad prompt profile",
  "PromptProfileNotFoundError",
  "SkillMountReferenceError",
)

const SkillMountMutationBadRequest = projectConfigWriteBadRequestResponse(
  "Invalid skill mount, unavailable skill selection, unknown prompt profile/reference, or project configuration disabled",
  SkillManager.SelectionError.Schema,
  ConfigCandidateValidationError.Schema,
  "PromptProfileNotFoundError",
  "SkillMountReferenceError",
)

const ProjectSkillInstallInput = SkillManager.InstallInput.superRefine((input, ctx) => {
  SkillManager.refineInstallSource(input, ctx)
})

export function SkillRoutes() {
  return new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List skills",
        description: "Get a list of all available skills in the OpenCorvus system.",
        operationId: "app.skills",
        responses: {
          200: {
            description: "List of skills",
            content: {
              "application/json": {
                schema: resolver(Skill.Info.array()),
              },
            },
          },
          ...errors(400),
          409: StoredConfigConflictResponse,
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        return c.json(await Skill.all())
      },
    )
    .get(
      "/mounts",
      describeRoute({
        summary: "List agent skill mounts",
        description: "Get the skill pool, known agents, effective per-agent mounts, and unmounted warnings.",
        operationId: "skill.mounts",
        responses: {
          200: {
            description: "Agent skill mount matrix",
            content: {
              "application/json": {
                schema: resolver(SkillMount.Matrix),
              },
            },
          },
          400: SkillMountBadRequest,
          ...errors(404),
        },
      }),
      validator("query", SkillMount.MatrixQuery),
      async (c) => {
        const input = c.req.valid("query")
        await assertInputSessionInActiveProject(input)
        return c.json(await SkillMount.matrix(input))
      },
    )
    .get(
      "/issues",
      describeRoute({
        summary: "List Skill catalog issues",
        description:
          "Returns source-scoped Skill discovery and validation issues without hiding healthy catalog entries.",
        operationId: "skill.issues",
        responses: {
          200: {
            description: "Skill catalog issues",
            content: {
              "application/json": {
                schema: resolver(Skill.Warning.array()),
              },
            },
          },
          ...errors(400),
          409: StoredConfigConflictResponse,
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        return c.json(await Skill.warnings())
      },
    )
    .patch(
      "/mount",
      describeRoute({
        summary: "Set a qualified skill mount override",
        description:
          "Set or delete one project/session operator override qualified by expert squad, projected Skill owner, and default skill ref.",
        operationId: "skill.setMountOverride",
        responses: {
          200: {
            description: "Updated agent skill mount matrix",
            content: {
              "application/json": {
                schema: resolver(SkillMount.Matrix),
              },
            },
          },
          400: SkillMountMutationBadRequest,
          ...errors(404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", SkillMount.SetOverrideInput),
      async (c) => {
        const input = c.req.valid("json")
        await assertInputSessionInActiveProject(input)
        return c.json(await SkillMount.setOverride(input))
      },
    )
    .post(
      "/mount/batch",
      describeRoute({
        summary: "Batch mount or unmount a default Skill across compatible Expert Squad agents",
        description:
          "Apply or clear a project-scoped default Skill mount override across all compatible skill-mountable agents of the target or currently active Expert Squad.",
        operationId: "skill.batchMountOverride",
        responses: {
          200: {
            description: "Updated agent skill mount matrix",
            content: {
              "application/json": {
                schema: resolver(SkillMount.Matrix),
              },
            },
          },
          400: SkillMountMutationBadRequest,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", SkillMount.BatchMountInput),
      async (c) => {
        const input = c.req.valid("json")
        try {
          return c.json(await SkillMount.mountDefaultSkillToSquad(input))
        } catch (error) {
          if (SkillManager.SelectionError.isInstance(error)) {
            return c.json(error.toObject(), 400)
          }
          throw error
        }
      },
    )
    .get(
      "/installed",
      describeRoute({
        summary: "List installed skills",
        description: "Get installed skills with source classification and effective permission policy.",
        operationId: "skill.installed",
        responses: {
          200: {
            description: "Installed skills",
            content: {
              "application/json": {
                schema: resolver(SkillManager.Installed.array()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        return c.json(await SkillManager.installed())
      },
    )
    .get(
      "/market",
      describeRoute({
        summary: "List skill markets",
        description: "Get the single current Skill Market provider used by OpenCorvus.",
        operationId: "skill.market",
        responses: {
          200: {
            description: "Skill market entries",
            content: {
              "application/json": {
                schema: resolver(SkillManager.MarketProvider.array()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        return c.json(await SkillManager.market())
      },
    )
    .get(
      "/market/search",
      describeRoute({
        summary: "Search the Skill Market",
        description: "Search the current Skill Market and project live installation status for exact candidates.",
        operationId: "skill.market.search",
        responses: {
          200: {
            description: "Skill Market candidates",
            content: { "application/json": { schema: resolver(SkillManager.MarketEntry.array()) } },
          },
          ...errors(400, 502),
        },
      }),
      validator("query", SkillManager.MarketSearchInput),
      async (c) => c.json(await SkillManager.searchMarket(c.req.valid("query"))),
    )
    .get(
      "/market/detail",
      describeRoute({
        summary: "Inspect a Skill Market candidate",
        description: "Download and validate the exact candidate bundle without installing it.",
        operationId: "skill.market.detail",
        responses: {
          200: {
            description: "Validated Skill Market candidate detail",
            content: { "application/json": { schema: resolver(SkillManager.MarketDetail) } },
          },
          ...errors(400, 502),
          400: SkillMarketInputErrorResponse,
        },
      }),
      validator("query", SkillManager.MarketInspectInput),
      async (c) => c.json(await SkillManager.inspectMarket(c.req.valid("query"))),
    )
    .post(
      "/market/install",
      describeRoute({
        summary: "Install an inspected Skill Market candidate",
        description: "Install exactly one candidate only when its current content matches the inspected digest.",
        operationId: "skill.market.install",
        responses: {
          200: {
            description: "Installed Skill Market candidate",
            content: { "application/json": { schema: resolver(SkillManager.MarketInstallResult) } },
          },
          ...errors(400, 502),
          400: SkillMarketInputErrorResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", SkillManager.MarketInstallInput),
      async (c) => c.json(await SkillManager.installMarket(c.req.valid("json"))),
    )
    .get(
      "/directories",
      describeRoute({
        summary: "Get skill directories",
        description: "Get global config, managed skill install, and remote cache directories.",
        operationId: "skill.directories",
        responses: {
          200: {
            description: "Skill directories",
            content: {
              "application/json": {
                schema: resolver(SkillManager.Directories),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        return c.json(SkillManager.directories())
      },
    )
    .post(
      "/install",
      describeRoute({
        summary: "Install or import a skill source",
        description:
          "Install a skill source from a local path, remote URL, or git repository into the global skill config.",
        operationId: "skill.install",
        responses: {
          200: {
            description: "Installed skill source",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    source: z.string(),
                    path: z.string().optional(),
                    kind: SkillManager.InstallInput.shape.kind,
                  }),
                ),
              },
            },
          },
          400: globalConfigMutationBadRequestResponse(
            "Invalid Skill source or global configuration validation failed",
            SkillManager.LocalSourceError.Schema,
            SkillInvalidErrorSchema,
          ),
          409: globalConfigMutationConflictResponse(
            "Stored global configuration is invalid or committed with pending reconciliation",
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", ProjectSkillInstallInput),
      async (c) => {
        const input = c.req.valid("json")
        await Instance.ensureRegistered()
        try {
          return c.json(await SkillManager.install(input))
        } catch (error) {
          const handled = respondGlobalConfigMutationError(c, error)
          if (handled) return handled
          throw error
        }
      },
    )
    .post(
      "/import-file",
      describeRoute({
        summary: "Import a dropped skill source",
        description:
          "Write a dropped SKILL.md file, skill directory, or zip archive into the current project's .opencorvus skill directory.",
        operationId: "skill.importFile",
        responses: {
          200: {
            description: "Imported project skill file",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    name: z.string(),
                    source: z.string(),
                    kind: z.literal("path"),
                    names: z.string().array().optional(),
                    sources: z.string().array().optional(),
                  }),
                ),
              },
            },
          },
          400: projectConfigWriteBadRequestResponse(
            "Invalid dropped Skill source/archive, global configuration validation failed, or project configuration disabled",
            ConfigCandidateValidationError.Schema,
            SkillImportError.Schema,
            SkillInvalidErrorSchema,
          ),
          409: globalConfigMutationConflictResponse(
            "Skill installation target ownership conflict or stored/reconciling global configuration conflict",
            SkillOwnershipErrorSchema,
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", SkillManager.ImportFileInput),
      async (c) => {
        const input = c.req.valid("json")
        await Instance.ensureRegistered()
        try {
          return c.json(await SkillManager.importFile(input))
        } catch (error) {
          const handled = respondGlobalConfigMutationError(c, error)
          if (handled) return handled
          throw error
        }
      },
    )
    .post(
      "/remove",
      describeRoute({
        summary: "Remove a skill source",
        description: "Remove a configured skill source from global config and delete managed installs when applicable.",
        operationId: "skill.remove",
        responses: {
          400: globalConfigMutationBadRequestResponse(
            "Invalid Skill Market input, unavailable source, or global configuration validation failed",
            SkillMarket.SourceUnavailableError.Schema,
          ),
          409: globalConfigMutationConflictResponse(
            "Skill installation target ownership conflict or stored/reconciling global configuration conflict",
            SkillOwnershipErrorSchema,
          ),
          200: {
            description: "Removed skill source",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", SkillManager.RemoveInput),
      async (c) => {
        try {
          return c.json(await SkillManager.remove(c.req.valid("json")))
        } catch (error) {
          const handled = respondGlobalConfigMutationError(c, error)
          if (handled) return handled
          throw error
        }
      },
    )
    .post(
      "/update",
      describeRoute({
        summary: "Update an installed skill",
        description:
          "Refresh a built-in Skill from the current application payload or atomically replace one writable external Skill from the configured update server.",
        operationId: "skill.update",
        responses: {
          200: {
            description: "Updated Skill",
            content: { "application/json": { schema: resolver(SkillManager.UpdateResult) } },
          },
          400: {
            description: "Skill cannot be updated or package update source is unavailable",
            content: {
              "application/json": {
                schema: resolver(
                  z.union([
                    BAD_REQUEST_SCHEMA,
                    SkillManager.SelectionError.Schema,
                    PackageUpdateClient.NotConfiguredError.Schema,
                    PackageUpdateClient.FetchError.Schema,
                  ]),
                ),
              },
            },
          },
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", SkillManager.UpdateInput),
      async (c) => {
        try {
          return c.json(await SkillManager.update(c.req.valid("json")))
        } catch (error) {
          if (
            SkillManager.SelectionError.isInstance(error) ||
            error instanceof PackageUpdateClient.NotConfiguredError ||
            error instanceof PackageUpdateClient.FetchError
          ) {
            return c.json(error.toObject(), 400)
          }
          throw error
        }
      },
    )
    .post(
      "/policy",
      describeRoute({
        summary: "Set skill permission policy",
        description: "Set the global allow or deny capability policy for a named skill.",
        operationId: "skill.policy",
        responses: {
          200: {
            description: "Updated skill policy",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          400: globalConfigMutationBadRequestResponse(
            "Invalid skill policy request or global configuration validation failed",
          ),
          409: globalConfigMutationConflictResponse(
            "Stored global configuration is invalid or committed with pending reconciliation",
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", SkillManager.PolicyInput),
      async (c) => {
        try {
          return c.json(await SkillManager.setPolicy(c.req.valid("json")))
        } catch (error) {
          const handled = respondGlobalConfigMutationError(c, error)
          if (handled) return handled
          throw error
        }
      },
    )
}
