import { ExpertSquadPackageManager } from "@/expert-squad/manager"
import { ExpertSquadPackageLocations } from "@/expert-squad/locations"
import { Instance } from "@/project/instance"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import { HttpEmptyQuery } from "../query-schema"
import z from "zod"
import { BAD_REQUEST_SCHEMA, AuthReadUnavailableResponse, errors, badRequestOrNamedErrorResponse, namedErrorResponse } from "../error"
import { PackageUpdateClient } from "@/package-update/client"
import {
  MulticaExpertSquadImport,
  MulticaImportPreviewSchema,
  MulticaSquadCatalogSchema,
} from "@/expert-squad/multica-import"
import {
  ExpertSquadConfigurationResponseSchema,
  ExpertSquadConfigurationStore,
  ExpertSquadConfigurationUpdateSchema,
} from "@/expert-squad/configuration"
import { ExpertSquadIDSchema } from "@/expert-squad/id"
import {
  ExpertSquadPackageError,
  MulticaPreviewInput,
  InstallPayloadResult,
  InstallPayloadInput,
  PackageMutationReceipt,
  UpdateResult,
  UpdateInput,
  MutationRecoveryResponse,
  MutationRecoveryQuery,
  UninstallResult,
  UninstallInput,
} from "./squad-route-contracts"
import {
  packageRoute,
  packageConfiguration,
  assertReplacementSkillMountsCompatible,
  replacePackageReferences,
} from "./squad-route-operations"

export function squadUpdates() {
  return new Hono()
    .get(
      "/configuration",
      describeRoute({
        summary: "Get expert squad configuration",
        description:
          "Returns declared configuration fields and redacted configured state for one installed expert squad. Secret values are never returned.",
        operationId: "expertSquad.configuration.get",
        responses: {
          200: {
            description: "Expert squad configuration",
            content: { "application/json": { schema: resolver(ExpertSquadConfigurationResponseSchema) } },
          },
          400: badRequestOrNamedErrorResponse("Expert squad configuration rejected", "ExpertSquadPackageError"),
        },
      }),
      validator(
        "query",
        z
          .object({
            id: ExpertSquadIDSchema,
            installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
          })
          .strict(),
      ),
      async (c) => {
        const input = c.req.valid("query")
        return c.json(
          await packageRoute(async () => ExpertSquadConfigurationStore.inspect(await packageConfiguration(input))),
        )
      },
    )
    .put(
      "/configuration",
      describeRoute({
        summary: "Update expert squad configuration",
        description:
          "Atomically updates or clears declared user-global configuration fields for one installed expert squad. Secret values remain write-only.",
        operationId: "expertSquad.configuration.update",
        responses: {
          200: {
            description: "Updated expert squad configuration",
            content: { "application/json": { schema: resolver(ExpertSquadConfigurationResponseSchema) } },
          },
          400: badRequestOrNamedErrorResponse("Expert squad configuration update rejected", "ExpertSquadPackageError"),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", ExpertSquadConfigurationUpdateSchema),
      async (c) => {
        const input = c.req.valid("json")
        return c.json(
          await packageRoute(async () => {
            const target = await packageConfiguration({ ...input, allowUndeclared: true })
            return ExpertSquadConfigurationStore.update({
              ...target,
              updates: input.updates,
            })
          }),
        )
      },
    )
    .get(
      "/multica/squads",
      describeRoute({
        summary: "List Multica squads with expert-squad installation status",
        description:
          "Reads the official default local Multica configuration server-side and lists every workspace squad with complete members and authoritative exact-ID installation status from the global and current-project catalog, without exposing the personal access token to Overlay.",
        operationId: "expertSquad.multicaSquads",
        responses: {
          200: {
            description: "Multica squad catalog",
            content: {
              "application/json": {
                schema: resolver(MulticaSquadCatalogSchema),
              },
            },
          },
          400: badRequestOrNamedErrorResponse("Multica squad catalog rejected", "ExpertSquadPackageError"),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) =>
        c.json(
          await packageRoute(() => MulticaExpertSquadImport.catalog({ projectDirectory: Instance.project.worktree })),
        ),
    )
    .post(
      "/multica/preview",
      describeRoute({
        summary: "Preview a Multica squad import",
        description:
          "Fetches and validates the selected Multica squad graph and returns its canonical target identity, source digest, blockers, and non-portable evidence without writing project state.",
        operationId: "expertSquad.multicaPreview",
        responses: {
          200: {
            description: "Multica import preview",
            content: {
              "application/json": {
                schema: resolver(MulticaImportPreviewSchema),
              },
            },
          },
          400: badRequestOrNamedErrorResponse("Multica squad preview rejected", "ExpertSquadPackageError"),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", MulticaPreviewInput),
      async (c) => {
        const input = c.req.valid("json")
        return c.json(
          await packageRoute(() =>
            MulticaExpertSquadImport.preview({
              projectDirectory: Instance.project.worktree,
              squadID: input.squadID,
              mapping: input.mapping,
            }),
          ),
        )
      },
    )
    .post(
      "/install-payload",
      describeRoute({
        summary: "Install one bundled expert squad",
        description:
          "Installs the selected bundled expert-squad payload package into the explicitly selected project or user-global catalog without activating or overwriting it. If that scope already contains the package, operation is unchanged and before/after describe the existing bytes at targetRoot.",
        operationId: "expertSquad.installPayload",
        responses: {
          200: {
            description: "Expert squad package installation result",
            content: {
              "application/json": {
                schema: resolver(InstallPayloadResult),
              },
            },
          },
          400: badRequestOrNamedErrorResponse("Expert squad market install rejected", "ExpertSquadPackageError"),
          409: namedErrorResponse("Expert squad package changed", "ExpertSquadPackageMutationConflictError"),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", InstallPayloadInput),
      async (c) => {
        const input = c.req.valid("json")
        return c.json(
          await packageRoute(() =>
            ExpertSquadPackageManager.installPayloadPackage({
              projectDirectory: Instance.project.worktree,
              id: input.id,
              installationScope: input.installationScope,
            }),
          ),
        )
      },
    )
    .post(
      "/repair-bundled",
      describeRoute({
        summary: "Replace obsolete bundled Expert Squad installations",
        description:
          "Replaces older-schema bundled installations in project and global scope with the validated application payload. Preserves prior bytes by digest and returns exact receipts for the client reminder; current-schema and third-party installations retain their contents.",
        operationId: "expertSquad.repairBundled",
        responses: {
          200: {
            description: "Completed replacements and per-installation failures",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    repaired: z.array(PackageMutationReceipt),
                    failures: z.array(
                      z.object({
                        id: ExpertSquadIDSchema,
                        installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
                        message: z.string(),
                      }),
                    ),
                  }),
                ),
              },
            },
          },
          400: badRequestOrNamedErrorResponse("Expert squad bundled repair rejected", "ExpertSquadPackageError"),
        },
      }),
      validator("query", HttpEmptyQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        return c.json(
          await packageRoute(() =>
            ExpertSquadPackageManager.repairObsoleteBundledPackages({
              projectDirectory: Instance.project.worktree,
              beforeReplace: (loaded, target) =>
                assertReplacementSkillMountsCompatible({
                  id: loaded.id,
                  installationScope: target.installationScope,
                  projectDirectory: Instance.project.worktree,
                  manifest: loaded.manifest,
                }),
            }),
          ),
        )
      },
    )
    .post(
      "/update",
      describeRoute({
        summary: "Update an installed expert squad",
        description:
          "Atomically replaces one exact installed expert-squad package from the current application payload or configured update server without changing prompt_profile.active.",
        operationId: "expertSquad.update",
        responses: {
          200: {
            description: "Updated expert squad package",
            content: { "application/json": { schema: resolver(UpdateResult) } },
          },
          400: {
            description: "Expert squad update rejected",
            content: {
              "application/json": {
                schema: resolver(
                  z.union([
                    BAD_REQUEST_SCHEMA,
                    ExpertSquadPackageError.Schema,
                    PackageUpdateClient.NotConfiguredError.Schema,
                    PackageUpdateClient.FetchError.Schema,
                  ]),
                ),
              },
            },
          },
          409: namedErrorResponse(
            "Expert squad package changed or conflicts with mounted skills",
            "ExpertSquadPackageMutationConflictError",
            "ExpertSquadReplacementSkillMountConflictError",
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", UpdateInput),
      async (c) => {
        const input = c.req.valid("json")
        return c.json(
          await packageRoute(() =>
            ExpertSquadPackageManager.updatePackage({
              projectDirectory: Instance.project.worktree,
              id: input.id,
              installationScope: input.installationScope,
              source: input.source,
              expectedCurrentPackageDigest: input.expectedCurrentPackageDigest,
              beforeReplace: (loaded) =>
                assertReplacementSkillMountsCompatible({
                  id: loaded.id,
                  installationScope: input.installationScope,
                  projectDirectory: Instance.project.worktree,
                  manifest: loaded.manifest,
                }),
            }),
          ),
        )
      },
    )
    .get(
      "/mutation-recovery",
      describeRoute({
        summary: "Read preserved package mutation evidence",
        description:
          "Read ordered recovery summaries or a 4096-byte original evidence page. A preservation outcome records current evidence retention, not a historical mutation success.",
        operationId: "expertSquad.mutationRecovery",
        responses: {
          200: {
            description: "Preserved mutation evidence",
            content: { "application/json": { schema: resolver(MutationRecoveryResponse) } },
          },
          400: badRequestOrNamedErrorResponse(
            "Invalid mutation recovery query or byte offset",
            "ExpertSquadPackageError",
          ),
          ...errors(404),
        },
      }),
      validator("query", MutationRecoveryQuery),
      async (c) =>
        c.json(
          await packageRoute(() =>
            ExpertSquadPackageManager.inspectMutationRecovery({
              ...c.req.valid("query"),
              projectDirectory: Instance.project.worktree,
            }),
          ),
        ),
    )
    .post(
      "/uninstall",
      describeRoute({
        summary: "Uninstall an expert squad package",
        description:
          "Explicitly replaces exact global, registered-project, and root-session references with Base, then deletes one non-built-in package from its exact project or user-global installation scope.",
        operationId: "expertSquad.uninstall",
        responses: {
          200: {
            description: "Uninstalled expert squad package",
            content: { "application/json": { schema: resolver(UninstallResult) } },
          },
          400: badRequestOrNamedErrorResponse("Expert squad uninstall rejected", "ExpertSquadPackageError"),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", UninstallInput),
      async (c) => {
        const input = c.req.valid("json")
        return c.json(
          await packageRoute(async () => {
            const result = await ExpertSquadPackageManager.uninstallPackage({
              projectDirectory: Instance.project.worktree,
              projectID: Instance.project.id,
              id: input.id,
              installationScope: input.installationScope,
              beforeRemove: () =>
                replacePackageReferences({
                  id: input.id,
                  installationScope: input.installationScope,
                  replacementID: input.replacementID,
                  projectDirectory: Instance.project.worktree,
                }),
            })
            return {
              namespace: result.namespace,
              id: result.id,
              targetRoot: result.targetRoot,
              installationScope: result.installationScope,
              replacementID: input.replacementID,
              replacedReferences: result.beforeRemove,
            }
          }),
        )
      },
    )
}
