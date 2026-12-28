import { ExpertSquadPackageManager } from "@/expert-squad/manager"
import { Instance } from "@/project/instance"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { badRequestOrNamedErrorResponse, namedErrorResponse } from "../error"
import { ExpertSquadRegistry } from "@/expert-squad/registry"
import {
  PackageMutationReceipt,
  ReleasePayloadResult,
  ValidateFolderInput,
  ImportFolderInput,
  ImportFileInput,
  ImportExactFileInput,
  ExportResult,
  ExportInput,
} from "./squad-route-contracts"
import { packageRoute, assertEmptyJsonBody, assertReplacementSkillMountsCompatible } from "./squad-route-operations"

export function squadArchives() {
  return new Hono()
    .post(
      "/release-payload",
      describeRoute({
        summary: "Release bundled expert-squad packages",
        description:
          "Explicitly provisions bundled expert-squad payload packages into the current project's namespaced .opencorvus expert-squads catalog without overwriting existing packages.",
        operationId: "expertSquad.releasePayload",
        responses: {
          200: {
            description: "Bundled expert-squad package release result",
            content: {
              "application/json": {
                schema: resolver(ReleasePayloadResult),
              },
            },
          },
          400: badRequestOrNamedErrorResponse("Expert squad package release rejected", "ExpertSquadPackageError"),
          409: namedErrorResponse("Expert squad package changed", "ExpertSquadPackageMutationConflictError"),
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        await assertEmptyJsonBody(c.req, "Expert squad payload release")
        return c.json(
          await packageRoute(() =>
            ExpertSquadPackageManager.releasePayloadPackages({
              projectDirectory: Instance.project.worktree,
            }),
          ),
        )
      },
    )
    .post(
      "/validate-folder",
      describeRoute({
        summary: "Validate an expert squad source folder",
        description:
          "Validates a local expert-squad source folder through the runtime registry without installing, activating, or mutating a project package.",
        operationId: "expertSquad.validateFolder",
        responses: {
          200: {
            description: "Validated expert squad manifest",
            content: {
              "application/json": {
                schema: resolver(ExpertSquadRegistry.ManifestSchema),
              },
            },
          },
          400: badRequestOrNamedErrorResponse("Expert squad package validation rejected", "ExpertSquadPackageError"),
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", ValidateFolderInput),
      async (c) => {
        const input = c.req.valid("json")
        return c.json(
          await packageRoute(() =>
            ExpertSquadPackageManager.validateDirectory({
              projectDirectory: Instance.project.worktree,
              sourceDirectory: input.sourceDirectory,
            }),
          ),
        )
      },
    )
    .post(
      "/import-folder",
      describeRoute({
        summary: "Import an expert squad folder",
        description:
          "Validate and install a local expert-squad package folder into the explicitly selected project or user-global expert-squad catalog.",
        operationId: "expertSquad.importFolder",
        responses: {
          200: {
            description: "Imported expert squad package",
            content: {
              "application/json": {
                schema: resolver(PackageMutationReceipt),
              },
            },
          },
          400: badRequestOrNamedErrorResponse("Expert squad package import rejected", "ExpertSquadPackageError"),
          409: namedErrorResponse(
            "Expert squad package changed or existing skill mounts are incompatible with replacement",
            "ExpertSquadPackageMutationConflictError",
            "ExpertSquadReplacementSkillMountConflictError",
          ),
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", ImportFolderInput),
      async (c) => {
        const input = c.req.valid("json")
        return c.json(
          await packageRoute(() =>
            ExpertSquadPackageManager.importDirectory({
              projectDirectory: Instance.project.worktree,
              sourceDirectory: input.sourceDirectory,
              installationScope: input.installationScope,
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
    .post(
      "/import-file",
      describeRoute({
        summary: "Import an expert squad ZIP archive",
        description:
          "Validate and install a dropped expert-squad ZIP archive into the explicitly selected project or user-global expert-squad catalog.",
        operationId: "expertSquad.importFile",
        responses: {
          200: {
            description: "Imported expert squad package",
            content: {
              "application/json": {
                schema: resolver(PackageMutationReceipt),
              },
            },
          },
          400: badRequestOrNamedErrorResponse("Expert squad package import rejected", "ExpertSquadPackageError"),
          409: namedErrorResponse(
            "Expert squad package changed or existing skill mounts are incompatible with replacement",
            "ExpertSquadPackageMutationConflictError",
            "ExpertSquadReplacementSkillMountConflictError",
          ),
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", ImportFileInput),
      async (c) => {
        const input = c.req.valid("json")
        return c.json(
          await packageRoute(() =>
            ExpertSquadPackageManager.importArchive({
              projectDirectory: Instance.project.worktree,
              archiveBase64: input.archiveBase64,
              filename: input.filename,
              installationScope: input.installationScope,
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
    .post(
      "/import-exact-file",
      describeRoute({
        summary: "Import an exact hosted expert squad ZIP revision",
        description:
          "Validate and install one downloaded ZIP only when its exact namespace, id, version, and canonical package digest match the web-to-client handoff target.",
        operationId: "expertSquad.importExactFile",
        responses: {
          200: {
            description: "Imported exact expert squad package revision",
            content: { "application/json": { schema: resolver(PackageMutationReceipt) } },
          },
          400: badRequestOrNamedErrorResponse("Expert squad package import rejected", "ExpertSquadPackageError"),
          409: namedErrorResponse(
            "Expert squad package changed or existing skill mounts are incompatible with replacement",
            "ExpertSquadPackageMutationConflictError",
            "ExpertSquadReplacementSkillMountConflictError",
          ),
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", ImportExactFileInput),
      async (c) => {
        const input = c.req.valid("json")
        return c.json(
          await packageRoute(() =>
            ExpertSquadPackageManager.importArchive({
              projectDirectory: Instance.project.worktree,
              archiveBase64: input.archiveBase64,
              filename: input.filename,
              installationScope: input.installationScope,
              expectedCurrentPackageDigest: input.expectedCurrentPackageDigest,
              expectedNamespace: input.expectedNamespace,
              expectedID: input.expectedID,
              expectedVersion: input.expectedVersion,
              expectedPackageDigest: input.expectedPackageDigest,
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
    .post(
      "/export",
      describeRoute({
        summary: "Export an expert squad ZIP archive",
        description:
          "Validate and pack a canonical expert-squad package discovered from the global or current-project expert-squad catalog.",
        operationId: "expertSquad.export",
        responses: {
          200: {
            description: "Exported expert squad archive",
            content: {
              "application/json": {
                schema: resolver(ExportResult),
              },
            },
          },
          400: badRequestOrNamedErrorResponse("Expert squad package export rejected", "ExpertSquadPackageError"),
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", ExportInput),
      async (c) => {
        const input = c.req.valid("json")
        const exported = await packageRoute(() =>
          ExpertSquadPackageManager.exportArchive({
            projectDirectory: Instance.project.worktree,
            id: input.id,
            installationScope: input.installationScope,
          }),
        )
        return c.json({
          namespace: exported.namespace,
          id: exported.id,
          version: exported.version,
          packageDigest: exported.packageDigest,
          filename: exported.filename,
          archiveBase64: Buffer.from(exported.bytes).toString("base64"),
          archiveSha256: exported.archiveSha256,
          fileCount: exported.fileCount,
        })
      },
    )
}
