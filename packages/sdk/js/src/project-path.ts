import {
  isCanonicalProjectRelativePath,
  PROJECT_RELATIVE_PATH_CONTRACT,
} from "@opencorvus-ai/util/project-path"
import { z } from "zod"

export { isCanonicalProjectRelativePath, PROJECT_RELATIVE_PATH_CONTRACT }

export const ProjectRelativePathSchema = z
  .string()
  .min(1)
  .refine(isCanonicalProjectRelativePath, PROJECT_RELATIVE_PATH_CONTRACT)
